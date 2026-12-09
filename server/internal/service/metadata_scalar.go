package service

import (
	"context"
	"encoding/json"
	"fmt"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// setScalarMetadataKey is how the service writes one issue metadata key. The web client validates
// metadata as string, number or bool, and one object or array makes it drop the whole issue list
// the issue is in (MATA-481), so anything else is refused before it is written.
func setScalarMetadataKey(ctx context.Context, q *db.Queries, p db.SetIssueMetadataKeyParams) (db.SetIssueMetadataKeyRow, error) {
	var v any
	if err := json.Unmarshal(p.Value, &v); err != nil {
		return db.SetIssueMetadataKeyRow{}, fmt.Errorf("metadata %q must be valid JSON: %w", p.Key, err)
	}
	switch v.(type) {
	case string, bool, float64:
		return q.SetIssueMetadataKey(ctx, p)
	}
	return db.SetIssueMetadataKeyRow{}, fmt.Errorf("metadata %q must be a string, number or bool", p.Key)
}
