package handler

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// Synergy check when a project gets its diamond (MATA-347): the «librarian» that says so when
// others already work on something like it. The first time diamond-sync marks a diamond as
// applied (dia_synced_spec on an intake that had none), the server runs the synergy check on the
// project's name and description against every other project. With findings it posts them as a
// comment on the intake and gives each of the diamond's owners who is a member one inbox item;
// with none it says nothing. Either way syn_checked records that the check ran, so it runs once.
//
// The comment can be read by every member, so content comes only from projects shared in full
// with Matas Intelligence; any other project is named by its number and whom to ask, as in withheld.

const (
	matasSynergyCheckedKey = "syn_checked"
	matasSynergyNewLimit   = 5
	matasSynergyTextMax    = 160
)

// matasSynergyReserved is true for the key only the server writes.
func matasSynergyReserved(key string) bool {
	return key == matasSynergyCheckedKey
}

// matasSynergyOnNewDiamond runs the check if setting key on issue (before: its metadata before
// the write) is diamond-sync applying a new diamond. It returns the issue as stored afterwards.
// Best effort: the diamond is already applied, so a failure is logged, never returned.
func (h *Handler) matasSynergyOnNewDiamond(r *http.Request, issue db.Issue, key string, before map[string]any) db.Issue {
	if key != "dia_synced_spec" || before["dia_synced_spec"] != nil || before[matasSynergyCheckedKey] != nil || !issue.ProjectID.Valid {
		return issue
	}
	m := map[string]json.RawMessage{}
	_ = json.Unmarshal(issue.Metadata, &m)
	if string(m["pf_intake"]) != "true" {
		return issue
	}
	if spec, ok := matasSpecOf(m); !ok || spec.Archived {
		return issue
	}
	attrs := append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID))
	project, err := h.matasProject(r, issue.WorkspaceID, uuidToString(issue.ProjectID))
	if err != nil {
		slog.Warn("synergy check: project not read", append(attrs, "error", err)...)
		return issue
	}
	scope, err := h.matasScope(r, issue.WorkspaceID, nil, true, func(m map[string]json.RawMessage) bool { return matasSharedMode(m) == "full" })
	if err != nil {
		slog.Warn("synergy check: projects not read", append(attrs, "error", err)...)
		return issue
	}
	scope = slices.DeleteFunc(scope, func(p matasMemoryProject) bool { return p.ID == uuidToString(issue.ProjectID) })
	idea := strings.TrimSpace(project.Title + ". " + project.Description.String)
	if runes := []rune(idea); len(runes) > 4000 {
		idea = string(runes[:4000])
	}
	result, err := h.matasSynergy(r, issue.WorkspaceID, scope, nil, idea, "", "", matasSynergyNewLimit)
	if err != nil {
		slog.Warn("synergy check failed", append(attrs, "error", err)...)
		return issue
	}

	found := 0
	for _, part := range []string{"related_projects", "done_before", "in_progress", "decided", "withheld"} {
		found += matasLen(result[part])
	}
	marker := map[string]any{"at": time.Now().UTC().Format(time.RFC3339), "found": found, "confidence": result["confidence"]}
	if found > 0 {
		number := metaString(m, matasNumberKey)
		content := matasSynergyComment(matasNumbered(number, project.Title), result)
		comment, err := h.matasSystemComment(r, issue, content)
		if err != nil {
			slog.Warn("synergy check: comment not posted", append(attrs, "error", err)...)
			return issue
		}
		marker["comment_id"] = comment
		marker["notified"] = h.matasSynergyNotify(r, issue, m, project.Title, found, result["confidence"], comment)
	}
	// Stored as a string holding the JSON, like dia_synced_spec: the web client only accepts
	// text, number or bool as a metadata value, and one object empties every issue list it is in.
	markerJSON, _ := json.Marshal(marker)
	value, _ := json.Marshal(string(markerJSON))
	updated, err := matasSetIssueMetadataKey(r.Context(), h.Queries, db.SetIssueMetadataKeyParams{
		ID: issue.ID, WorkspaceID: issue.WorkspaceID, Key: matasSynergyCheckedKey, Value: value,
	})
	if err != nil {
		slog.Warn("synergy check: marker not written", append(attrs, "error", err)...)
		return issue
	}
	return updated
}

func matasLen(v any) int {
	switch x := v.(type) {
	case []any:
		return len(x)
	case []matasSynergyItem:
		return len(x)
	}
	return 0
}

// matasSystemComment posts content on issue as a system comment, as the sub-issue completion
// notice does: no author, and the listeners neither notify subscribers nor parse mentions.
func (h *Handler) matasSystemComment(r *http.Request, issue db.Issue, content string) (string, error) {
	created, err := h.Queries.CreateComment(r.Context(), db.CreateCommentParams{
		ID:          dbid.NewV7(),
		IssueID:     issue.ID,
		WorkspaceID: issue.WorkspaceID,
		AuthorType:  "system",
		AuthorID:    pgtype.UUID{Valid: true},
		Content:     content,
		Type:        "system",
		ParentID:    pgtype.UUID{Valid: false},
	})
	if err != nil {
		return "", err
	}
	comment := created.Comment()
	h.publish(protocol.EventCommentCreated, uuidToString(issue.WorkspaceID), "system", "", map[string]any{
		"comment":             commentToResponse(comment, nil, nil),
		"issue_title":         issue.Title,
		"issue_assignee_type": textToPtr(issue.AssigneeType),
		"issue_assignee_id":   uuidToPtr(issue.AssigneeID),
		"issue_status":        issue.Status,
		"issue_revision":      created.IssueRevision,
	})
	return uuidToString(comment.ID), nil
}

// matasSynergyNotify gives each of the diamond's owners (its roles and project lead, by the
// e-mails in dia_spec and ctx_editors) who is a member of the workspace one inbox item pointing
// at the comment. It returns how many were notified.
func (h *Handler) matasSynergyNotify(r *http.Request, issue db.Issue, m map[string]json.RawMessage, title string, found int, confidence any, commentID string) int {
	emails := []string{}
	for e := range matasContextEditorEmails(m) {
		emails = append(emails, e)
	}
	if len(emails) == 0 {
		return 0
	}
	rows, err := h.DB.Query(r.Context(), `SELECT DISTINCT u.id FROM "user" u JOIN member mb ON mb.user_id = u.id
		WHERE mb.workspace_id = $1 AND lower(u.email) = ANY($2::text[])`, issue.WorkspaceID, emails)
	if err != nil {
		slog.Warn("synergy check: owners not read", "error", err, "issue_id", uuidToString(issue.ID))
		return 0
	}
	owners, err := pgx.CollectRows(rows, pgx.RowTo[pgtype.UUID])
	if err != nil {
		slog.Warn("synergy check: owners not read", "error", err, "issue_id", uuidToString(issue.ID))
		return 0
	}
	details, _ := json.Marshal(map[string]string{"comment_id": commentID})
	body := fmt.Sprintf("Synergitjek: %d fund, der ligner projektet (sikkerhed %s). Se kommentaren.", found, matasConfidenceDA(confidence))
	notified := 0
	for _, owner := range owners {
		item, err := h.Queries.CreateInboxItem(r.Context(), db.CreateInboxItemParams{
			ID:            dbid.NewV7(),
			WorkspaceID:   issue.WorkspaceID,
			RecipientType: "member",
			RecipientID:   owner,
			Type:          "new_comment",
			Severity:      "info",
			IssueID:       issue.ID,
			Title:         "Synergitjek: " + title,
			Body:          util.StrToText(body),
			ActorType:     util.StrToText("system"),
			Details:       details,
		})
		if err != nil {
			slog.Warn("synergy check: inbox item not written", "error", err, "issue_id", uuidToString(issue.ID))
			continue
		}
		resp := inboxToResponse(item)
		resp.IssueStatus = &issue.Status
		h.publish(protocol.EventInboxNew, uuidToString(issue.WorkspaceID), "system", "", map[string]any{"item": resp})
		notified++
	}
	return notified
}

var (
	matasStatusDA = map[string]string{"done": "færdig", "cancelled": "annulleret", "in_progress": "i gang", "in_review": "til review",
		"blocked": "blokeret", "todo": "todo", "backlog": "backlog"}
	matasTypeDA = map[string]string{"decision": "beslutning", "constraint": "begrænsning", "preference": "præference", "risk": "risiko",
		"question": "åbent spørgsmål", "event": "hændelse", "fact": "fakta"}
)

func matasConfidenceDA(c any) string {
	switch c {
	case "high":
		return "høj"
	case "medium":
		return "middel"
	}
	return "lav"
}

func matasOr(m map[string]string, k string) string {
	if v, ok := m[k]; ok {
		return v
	}
	return k
}

// matasAskDA is matasMemoryAsk for a Danish reader.
func matasAskDA(ask any) string {
	s, _ := ask.(string)
	if strings.HasPrefix(s, "the project's owners") {
		return "projektets ejere (ingen er navngivet i diamanten)"
	}
	return s
}

// matasProjectRefDA names a project in the comment: «[number] name» when it may be read, else
// only its number, or its name when it has none (names are in every member's project list).
func matasProjectRefDA(ref any, readable bool) string {
	p, _ := ref.(map[string]any)
	number, _ := p["number"].(string)
	title, _ := p["title"].(string)
	if readable {
		return matasNumbered(number, title)
	}
	if number != "" {
		return number
	}
	return title
}

func matasShort(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > matasSynergyTextMax {
		return string(r[:matasSynergyTextMax-1]) + "…"
	}
	return s
}

// matasSynergyComment is the comment for the project's owners: what is like it, with ids and
// sources, what is not shared (number and whom to ask) and how sure the check is.
func matasSynergyComment(project string, result map[string]any) string {
	var b strings.Builder
	fmt.Fprintf(&b, "**Synergitjek af det nye projekt «%s»**\n\n", project)
	b.WriteString("Da diamanten blev oprettet, blev projektets navn og beskrivelse holdt op mod de andre projekter i Multica. " +
		"Der er noget, der ligner. Tal med ejerne, før I bygger det samme igen.\n")
	if rel, _ := result["related_projects"].([]any); len(rel) > 0 {
		b.WriteString("\n**Lignende projekter**\n")
		for _, x := range rel {
			r := x.(map[string]any)
			matched, _ := r["matched"].([]string)
			fmt.Fprintf(&b, "- %s: navn, beskrivelse eller kontekst matcher %s. Spørg %s\n", matasProjectRefDA(r["project"], true), matasQuoted(matched), matasAskDA(r["ask"]))
		}
	}
	for _, part := range [][2]string{{"done_before", "Lavet før"}, {"in_progress", "I gang"}, {"decided", "Besluttet"}} {
		items, _ := result[part[0]].([]matasSynergyItem)
		if len(items) == 0 {
			continue
		}
		fmt.Fprintf(&b, "\n**%s**\n", part[1])
		for _, it := range items {
			what := matasOr(matasStatusDA, it.Status)
			if it.Kind == "memory" {
				what = matasOr(matasTypeDA, it.Type)
			}
			line := fmt.Sprintf("- %s (%s, %s, %s): %s · matcher %s", it.ID, matasProjectRefDA(it.Project, true), what, it.Date, matasShort(it.Text), matasQuoted(it.Matched))
			if it.Source != "" {
				line += " · kilde: " + it.Source
			}
			b.WriteString(line + "\n")
		}
	}
	if withheld, _ := result["withheld"].([]any); len(withheld) > 0 {
		b.WriteString("\n**Ikke delt med Matas Intelligence** (kun nummer og hvem man spørger)\n")
		for _, x := range withheld {
			w := x.(map[string]any)
			fmt.Fprintf(&b, "- %s: %v fund. Spørg %s\n", matasProjectRefDA(w["project"], false), w["matching"], matasAskDA(w["ask"]))
		}
	}
	fmt.Fprintf(&b, "\nSikkerhed: %s. Tjekket ser kun efter fælles ord i projekters navn, beskrivelse og kontekst, opgaver og projekthukommelsen. "+
		"Indhold kommer kun fra projekter, der er delt helt med Matas Intelligence.\n", matasConfidenceDA(result["confidence"]))
	return b.String()
}
