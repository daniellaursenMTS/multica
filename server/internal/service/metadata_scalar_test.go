package service

import (
	"testing"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestSetScalarMetadataKeyRefusesStructures(t *testing.T) {
	for _, v := range []string{`{"a":1}`, `[1]`, `null`, ``} {
		if _, err := setScalarMetadataKey(nil, nil, db.SetIssueMetadataKeyParams{Key: "k", Value: []byte(v)}); err == nil {
			t.Errorf("%q was accepted", v)
		}
	}
}
