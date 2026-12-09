package handler

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// The server's own code must write issue metadata through matasSetIssueMetadataKey,
// which refuses objects and arrays (MATA-481). A direct SetIssueMetadataKey call would bypass
// it, so this scan fails for the next one, in the handlers or in the service.
func TestServerMetadataWritesGoThroughScalarGuard(t *testing.T) {
	for _, dir := range []string{".", "../service"} {
		files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
		for _, f := range files {
			name := filepath.Base(f)
			if strings.HasSuffix(name, "_test.go") || (dir == "." && (f == "issue_metadata.go" || f == "matas_metadata.go")) || name == "metadata_scalar.go" {
				continue
			}
			src, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(src), ".SetIssueMetadataKey(") {
				t.Errorf("%s calls SetIssueMetadataKey directly; use matasSetIssueMetadataKey (service: setScalarMetadataKey)", f)
			}
		}
	}
}

func TestMatasSetIssueMetadataKeyRefusesStructures(t *testing.T) {
	for _, v := range []string{`{"a":1}`, `[1]`, `null`, ``} {
		if _, err := matasSetIssueMetadataKey(nil, nil, db.SetIssueMetadataKeyParams{Key: "k", Value: []byte(v)}); err == nil {
			t.Errorf("%q was accepted", v)
		}
	}
}
