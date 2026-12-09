package handler

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// The server's own code must write issue metadata through setIssueMetadataScalar, which refuses
// objects and arrays (MATA-481). A direct Queries.SetIssueMetadataKey call in a handler file
// would bypass it, so this scan fails the build for the next one, wherever it is added.
func TestServerMetadataWritesGoThroughScalarGuard(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "issue_metadata.go" {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(src), ".SetIssueMetadataKey(") {
			t.Errorf("%s calls SetIssueMetadataKey directly; use setIssueMetadataScalar", f)
		}
	}
}

func TestSetIssueMetadataScalarRefusesStructures(t *testing.T) {
	for _, v := range []string{`{"a":1}`, `[1]`, `null`, ``} {
		if _, err := setIssueMetadataScalar(nil, nil, db.SetIssueMetadataKeyParams{Key: "k", Value: []byte(v)}); err == nil {
			t.Errorf("%q was accepted", v)
		}
	}
}
