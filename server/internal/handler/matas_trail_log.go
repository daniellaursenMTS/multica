package handler

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/util"
)

// The trail log (MATA-340): one row per answer from the three tools that carry a trail, so that
// afterwards we can see what an agent or a client built an action on. Ids only, never post text.
// A project that is not shared is logged with its id and a count; the note, which can name
// content, is left out. The log is append-only apart from the retention sweep.

const (
	matasTrailLogRetentionEnv     = "MATAS_TRAIL_LOG_RETENTION_DAYS"
	matasTrailLogRetentionDefault = 365
	matasTrailLogMaxRows          = 500
)

var matasTrailTools = map[string]bool{"multica_search_memory": true, "multica_decision_log": true, "multica_synergy_check": true}

// matasTrailLogRetention is how long rows are kept, in days; 0 or less keeps them for ever.
func matasTrailLogRetention() int {
	if v := os.Getenv(matasTrailLogRetentionEnv); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return matasTrailLogRetentionDefault
}

var matasTrailLogSwept atomic.Int64

type matasTrailLogUsed struct {
	ID      string `json:"id"`
	Project string `json:"project,omitempty"`
}

type matasTrailLogDiscarded struct {
	ID       string `json:"id,omitempty"`
	Project  string `json:"project,omitempty"`
	Reason   string `json:"reason"`
	Matching int    `json:"matching,omitempty"`
}

func matasRefID(ref map[string]any) string {
	id, _ := ref["id"].(string)
	return id
}

// logMCPTrail stores the trail of a tool answer. A failure is logged and never reaches the caller.
func (h *Handler) logMCPTrail(r *http.Request, tool string, args json.RawMessage, result any) {
	if !matasTrailTools[tool] {
		return
	}
	defer func() {
		if p := recover(); p != nil {
			slog.Warn("trail log panicked", "tool", tool, "panic", p)
		}
	}()
	var trail *matasTrail
	if m, ok := result.(map[string]any); ok {
		trail, _ = m["trail"].(*matasTrail)
	}
	if trail == nil {
		return
	}
	ws, member, err := h.matasWorkspace(r)
	if err != nil {
		return
	}
	callerType, callerID := h.resolveActor(r, util.UUIDToString(member), util.UUIDToString(ws))
	caller, err := util.ParseUUID(callerID)
	if err != nil {
		return
	}
	platform, version, _ := middleware.ClientMetadataFromContext(r.Context())
	client := platform
	if version != "" {
		client += "/" + version
	}
	projects := []string{}
	seen := map[string]bool{}
	addProject := func(id string) {
		if id != "" && !seen[id] {
			seen[id] = true
			projects = append(projects, id)
		}
	}
	used := []matasTrailLogUsed{}
	for _, u := range trail.Used {
		used = append(used, matasTrailLogUsed{ID: u.ID, Project: matasRefID(u.Project)})
		addProject(matasRefID(u.Project))
	}
	discarded := []matasTrailLogDiscarded{}
	for _, d := range trail.Discarded {
		e := matasTrailLogDiscarded{ID: d.ID, Project: matasRefID(d.Project), Reason: d.Reason, Matching: d.Matching}
		if d.Reason == matasDiscardNotShared {
			e.ID = ""
		}
		discarded = append(discarded, e)
		addProject(e.Project)
	}
	for _, s := range trail.Reviewed.Sources {
		addProject(matasRefID(s.Project))
	}
	if len(args) == 0 {
		args = json.RawMessage(`{}`)
	}
	usedJSON, _ := json.Marshal(used)
	discardedJSON, _ := json.Marshal(discarded)
	if _, err := h.DB.Exec(r.Context(), `INSERT INTO mcp_trail_log (workspace_id, caller_type, caller_id, client, tool, arguments, project_ids, used, discarded, confidence, missing)
		VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8, $9, $10, $11)`,
		ws, callerType, caller, client, tool, args, projects, usedJSON, discardedJSON, trail.Confidence, len(trail.Missing)); err != nil {
		slog.Warn("trail log insert failed", "tool", tool, "error", err)
		return
	}
	h.sweepMCPTrailLog(r)
}

// sweepMCPTrailLog deletes rows older than the retention, at most once an hour per process.
func (h *Handler) sweepMCPTrailLog(r *http.Request) {
	days := matasTrailLogRetention()
	now := time.Now().Unix()
	last := matasTrailLogSwept.Load()
	if days <= 0 || now-last < 3600 || !matasTrailLogSwept.CompareAndSwap(last, now) {
		return
	}
	if _, err := h.DB.Exec(r.Context(), `DELETE FROM mcp_trail_log WHERE created_at < now() - make_interval(days => $1)`, days); err != nil {
		slog.Warn("trail log sweep failed", "error", err)
	}
}

// ListMCPTrailLog serves the trail log to owners and admins of the workspace, newest first,
// filtered on project and period (project_id, since and until as days YYYY-MM-DD).
func (h *Handler) ListMCPTrailLog(w http.ResponseWriter, r *http.Request) {
	ws, member, err := h.matasWorkspace(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !roleAllowed(h.matasRole(r, ws, member), "owner", "admin") {
		writeError(w, http.StatusForbidden, "only workspace admins can read the trail log")
		return
	}
	q := r.URL.Query()
	var project any
	if ref := q.Get("project_id"); ref != "" {
		p, err := h.matasProject(r, ws, ref)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		project = p.ID
	}
	for _, d := range []string{q.Get("since"), q.Get("until")} {
		if d != "" && !matasDateRE.MatchString(d) {
			writeError(w, http.StatusBadRequest, "since and until must be days as YYYY-MM-DD")
			return
		}
	}
	limit := 100
	if v := q.Get("limit"); v != "" {
		if limit, err = strconv.Atoi(v); err != nil || limit < 1 || limit > matasTrailLogMaxRows {
			writeError(w, http.StatusBadRequest, "limit must be 1–"+strconv.Itoa(matasTrailLogMaxRows))
			return
		}
	}
	rows, err := h.DB.Query(r.Context(), `SELECT id, created_at, caller_type, caller_id, client, tool, arguments, project_ids, used, discarded, confidence, missing
		FROM mcp_trail_log WHERE workspace_id = $1
		AND ($2::uuid IS NULL OR project_ids @> ARRAY[$2::uuid])
		AND ($3 = '' OR created_at >= $3::date) AND ($4 = '' OR created_at < $4::date + 1)
		ORDER BY created_at DESC, id DESC LIMIT $5`, ws, project, q.Get("since"), q.Get("until"), limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the trail log")
		return
	}
	defer rows.Close()
	entries := []map[string]any{}
	for rows.Next() {
		var (
			id                                  int64
			created                             time.Time
			callerType, client, tool, confident string
			caller                              pgtype.UUID
			args, used, discarded               json.RawMessage
			projects                            []pgtype.UUID
			missing                             int
		)
		if err := rows.Scan(&id, &created, &callerType, &caller, &client, &tool, &args, &projects, &used, &discarded, &confident, &missing); err != nil {
			writeError(w, http.StatusInternalServerError, "could not read the trail log")
			return
		}
		ids := make([]string, len(projects))
		for i, p := range projects {
			ids[i] = util.UUIDToString(p)
		}
		entries = append(entries, map[string]any{"id": id, "at": created, "caller_type": callerType, "caller_id": util.UUIDToString(caller), "client": client,
			"tool": tool, "arguments": args, "project_ids": ids, "used": used, "discarded": discarded, "confidence": confident, "missing": missing})
	}
	if rows.Err() != nil {
		writeError(w, http.StatusInternalServerError, "could not read the trail log")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries, "total": len(entries)})
}
