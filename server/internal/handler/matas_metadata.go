package handler

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// matasSetIssueMetadataKey writes one metadata key and returns the whole issue, which is what
// the Matas handlers work on. Since v0.14.0 SetIssueMetadataKey returns only the id, workspace,
// metadata and revision, and no row when the value is unchanged; both cases read the issue back.
func matasSetIssueMetadataKey(ctx context.Context, q *db.Queries, arg db.SetIssueMetadataKeyParams) (db.Issue, error) {
	if _, err := q.SetIssueMetadataKey(ctx, arg); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return db.Issue{}, err
	}
	return q.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{ID: arg.ID, WorkspaceID: arg.WorkspaceID})
}
