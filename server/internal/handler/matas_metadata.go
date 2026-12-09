package handler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// matasSetIssueMetadataKey writes one metadata key and returns the whole issue, which is what
// the Matas handlers work on. Since v0.14.0 SetIssueMetadataKey returns only the id, workspace,
// metadata and revision, and no row when the value is unchanged; both cases read the issue back.
func matasSetIssueMetadataKey(ctx context.Context, q *db.Queries, arg db.SetIssueMetadataKeyParams) (db.Issue, error) {
	// The web client validates metadata as string, number or bool, and one object or array makes
	// it drop the whole issue list the issue is in (MATA-481). Structured data goes in as a string.
	if err := validateIssueMetadataValue(arg.Value); err != nil {
		return db.Issue{}, fmt.Errorf("metadata %q: %w", arg.Key, err)
	}
	if _, err := q.SetIssueMetadataKey(ctx, arg); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return db.Issue{}, err
	}
	return q.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{ID: arg.ID, WorkspaceID: arg.WorkspaceID})
}

// matasMetadataHooked reports whether setting key runs the Matas hooks in matasMetadataHooks.
func matasMetadataHooked(key string) bool {
	return key == "pf_capex" || key == "pf_intake" || key == "dia_synced_spec"
}

// matasMetadataHooks runs the Matas hooks of a metadata write on the whole issue, read back after
// the write. before is the metadata before the write. It returns the issue's metadata after the
// hooks, whether a hook wrote to the issue, and false if the issue could not be read.
func (h *Handler) matasMetadataHooks(r *http.Request, issue db.Issue, key string, before map[string]any) (db.SetIssueMetadataKeyRow, bool, bool) {
	attrs := append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID))
	full, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{ID: issue.ID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			slog.Warn("issue not read for the Matas metadata hooks", append(attrs, "error", err)...)
		}
		return db.SetIssueMetadataKeyRow{}, false, false
	}
	revision := full.Revision
	// A Matas project gets its project number when its intake first has a Capex. The key is
	// already written; a failed assignment is retried the next time pf_capex is set.
	if key == "pf_capex" || key == "pf_intake" {
		if numbered, _, err := h.matasAssignProjectNumber(r.Context(), full); err != nil {
			slog.Warn("project number not assigned", append(attrs, "error", err)...)
		} else {
			full = numbered
		}
	}
	// A new diamond, applied by diamond-sync for the first time, gets a synergy check (MATA-347).
	full = h.matasSynergyOnNewDiamond(r, full, key, before)
	return db.SetIssueMetadataKeyRow{ID: full.ID, WorkspaceID: full.WorkspaceID, Metadata: full.Metadata, Revision: full.Revision}, full.Revision != revision, true
}
