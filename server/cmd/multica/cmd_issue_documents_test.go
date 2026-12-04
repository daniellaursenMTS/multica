package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

const issueDocumentsTestID = "11111111-1111-4111-8111-111111111111"

func TestRunIssueGetJSONHydratesMarkdownDocuments(t *testing.T) {
	attachments := []map[string]any{
		{
			"id": "upper", "filename": "agent-context.MD", "content_type": "application/octet-stream",
			"download_url": "https://untrusted.invalid/agent-context.MD",
		},
		{"id": "long", "filename": "requirements.markdown", "content_type": "application/octet-stream"},
		{"id": "upper", "filename": "duplicate.md", "content_type": "text/plain"},
		{"id": "plain", "filename": "notes.txt", "content_type": "text/plain"},
		{"id": "empty", "filename": "empty.md", "content_type": "application/octet-stream"},
	}
	contents := map[string]string{
		"upper": "# Agentnotat\nMATA_MD_SENTINEL_7F3C9\nDansk: æøå",
		"long":  "**bevar** `Markdown`\n",
		"empty": "",
	}
	requests := map[string]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/issues/"+issueDocumentsTestID:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":          issueDocumentsTestID,
				"identifier":  "MUL-366",
				"title":       "Keep every issue field",
				"description": "Bevar denne beskrivelse !file[agent-context.MD](/download)",
				"attachments": attachments,
			})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/attachments/"):
			if got := r.Header.Get("Authorization"); got != "Bearer mat_test-token" {
				t.Errorf("Authorization = %q, want CLI token", got)
			}
			if got := r.Header.Get("X-Workspace-ID"); got != "ws-1" {
				t.Errorf("X-Workspace-ID = %q, want ws-1", got)
			}
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/attachments/"), "/content")
			requests[id]++
			body, ok := contents[id]
			if !ok {
				http.NotFound(w, r)
				return
			}
			_, _ = w.Write([]byte(body))
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	setIssueDocumentsTestEnv(t, srv.URL)

	out, err := captureStdout(t, func() error {
		return runIssueGet(newIssueGetTestCmd("json", false), []string{issueDocumentsTestID})
	})
	if err != nil {
		t.Fatalf("runIssueGet: %v", err)
	}
	var issue map[string]any
	if err := json.Unmarshal([]byte(out), &issue); err != nil {
		t.Fatalf("output is not valid JSON: %v\n%s", err, out)
	}
	if got := issue["description"]; got != "Bevar denne beskrivelse !file[agent-context.MD](/download)" {
		t.Fatalf("description changed: %#v", got)
	}
	if got := issue["title"]; got != "Keep every issue field" {
		t.Fatalf("title changed: %#v", got)
	}
	if got := len(issue["attachments"].([]any)); got != len(attachments) {
		t.Fatalf("attachments length = %d, want %d", got, len(attachments))
	}

	documents := issueDocumentsFromOutput(t, issue)
	if len(documents) != 3 {
		t.Fatalf("documents = %#v, want three unique Markdown attachments", documents)
	}
	for i, want := range []struct{ id, filename, content string }{
		{"upper", "agent-context.MD", contents["upper"]},
		{"long", "requirements.markdown", contents["long"]},
		{"empty", "empty.md", ""},
	} {
		if got := documents[i]["attachment_id"]; got != want.id {
			t.Errorf("documents[%d].attachment_id = %#v, want %q", i, got, want.id)
		}
		if got := documents[i]["filename"]; got != want.filename {
			t.Errorf("documents[%d].filename = %#v, want %q", i, got, want.filename)
		}
		if got, ok := documents[i]["content"]; !ok || got != want.content {
			t.Errorf("documents[%d].content = %#v (present %v), want %q", i, got, ok, want.content)
		}
	}
	if got := issue["documents_complete"]; got != true {
		t.Fatalf("documents_complete = %#v, want true", got)
	}
	if !reflect.DeepEqual(requests, map[string]int{"upper": 1, "long": 1, "empty": 1}) {
		t.Fatalf("content requests = %#v, want Markdown only with duplicate removed", requests)
	}
}

func TestRunIssueGetDocumentFetchScope(t *testing.T) {
	t.Run("JSON without Markdown emits an empty complete projection", func(t *testing.T) {
		contentRequests := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/api/issues/" + issueDocumentsTestID:
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id": issueDocumentsTestID,
					"attachments": []map[string]any{
						{"id": "text", "filename": "notes.txt", "content_type": "text/plain"},
						{"id": "image", "filename": "diagram.png", "content_type": "image/png"},
					},
				})
			default:
				contentRequests++
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		setIssueDocumentsTestEnv(t, srv.URL)

		out, err := captureStdout(t, func() error {
			return runIssueGet(newIssueGetTestCmd("json", false), []string{issueDocumentsTestID})
		})
		if err != nil {
			t.Fatalf("runIssueGet: %v", err)
		}
		var issue map[string]any
		if err := json.Unmarshal([]byte(out), &issue); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if documents := issueDocumentsFromOutput(t, issue); len(documents) != 0 {
			t.Fatalf("documents = %#v, want empty", documents)
		}
		if issue["documents_complete"] != true {
			t.Fatalf("documents_complete = %#v, want true", issue["documents_complete"])
		}
		if contentRequests != 0 {
			t.Fatalf("non-Markdown attachments triggered %d content requests", contentRequests)
		}
	})

	t.Run("table output never fetches content", func(t *testing.T) {
		contentRequests := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/issues/"+issueDocumentsTestID {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id": issueDocumentsTestID, "identifier": "MUL-366", "title": "Table",
					"status": "todo", "priority": "none", "description": "unchanged",
					"attachments": []map[string]any{{"id": "md", "filename": "context.md"}},
				})
				return
			}
			if strings.Contains(r.URL.Path, "/content") {
				contentRequests++
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()
		setIssueDocumentsTestEnv(t, srv.URL)

		if _, err := captureStdout(t, func() error {
			return runIssueGet(newIssueGetTestCmd("table", false), []string{issueDocumentsTestID})
		}); err != nil {
			t.Fatalf("runIssueGet: %v", err)
		}
		if contentRequests != 0 {
			t.Fatalf("table output triggered %d content requests", contentRequests)
		}
	})
}

func TestRunIssueGetDocumentTextLimit(t *testing.T) {
	tests := []struct {
		name             string
		contents         map[string]string
		filenames        []string
		wantComplete     bool
		wantCodes        []string
		wantContentBytes []int
	}{
		{
			name:             "exact aggregate limit including a later empty file",
			contents:         map[string]string{"a": strings.Repeat("a", int(issueDocumentTextLimit)), "b": ""},
			filenames:        []string{"exact.md", "empty.md"},
			wantComplete:     true,
			wantCodes:        []string{"", ""},
			wantContentBytes: []int{int(issueDocumentTextLimit), 0},
		},
		{
			name:             "single document exceeds limit",
			contents:         map[string]string{"a": strings.Repeat("a", int(issueDocumentTextLimit)+1)},
			filenames:        []string{"large.md"},
			wantComplete:     false,
			wantCodes:        []string{"context_limit_exceeded"},
			wantContentBytes: []int{-1},
		},
		{
			name: "multiple documents exceed aggregate limit",
			contents: map[string]string{
				"a": strings.Repeat("a", 40000),
				"b": strings.Repeat("b", 30000),
			},
			filenames:        []string{"first.md", "second.markdown"},
			wantComplete:     false,
			wantCodes:        []string{"", "context_limit_exceeded"},
			wantContentBytes: []int{40000, -1},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			attachments := make([]map[string]any, 0, len(tc.filenames))
			for i, filename := range tc.filenames {
				attachments = append(attachments, map[string]any{
					"id": string(rune('a' + i)), "filename": filename, "content_type": "application/octet-stream",
				})
			}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/issues/"+issueDocumentsTestID {
					_ = json.NewEncoder(w).Encode(map[string]any{"id": issueDocumentsTestID, "attachments": attachments})
					return
				}
				id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/attachments/"), "/content")
				body, ok := tc.contents[id]
				if !ok {
					http.NotFound(w, r)
					return
				}
				_, _ = w.Write([]byte(body))
			}))
			defer srv.Close()
			stderr := captureStderr(t)
			issue := map[string]any{"id": issueDocumentsTestID, "attachments": attachments}
			hydrateIssueMarkdownDocuments(
				context.Background(),
				cli.NewAPIClient(srv.URL, "ws-1", "mat_test-token"),
				issue,
			)
			_ = stderr.read()
			encoded, err := json.Marshal(issue)
			if err != nil {
				t.Fatalf("marshal hydrated issue: %v", err)
			}
			if err := json.Unmarshal(encoded, &issue); err != nil {
				t.Fatalf("hydrated issue is not valid JSON: %v", err)
			}
			if got := issue["documents_complete"]; got != tc.wantComplete {
				t.Fatalf("documents_complete = %#v, want %v", got, tc.wantComplete)
			}
			documents := issueDocumentsFromOutput(t, issue)
			if len(documents) != len(tc.wantCodes) {
				t.Fatalf("documents = %d, want %d", len(documents), len(tc.wantCodes))
			}
			for i, wantCode := range tc.wantCodes {
				if got := issueDocumentErrorCode(t, documents[i]); got != wantCode {
					t.Errorf("documents[%d] error code = %q, want %q", i, got, wantCode)
				}
				if wantBytes := tc.wantContentBytes[i]; wantBytes >= 0 {
					content, ok := documents[i]["content"].(string)
					if !ok || len(content) != wantBytes {
						t.Errorf("documents[%d] content bytes = %d (present %v), want %d", i, len(content), ok, wantBytes)
					}
				} else if _, ok := documents[i]["content"]; ok {
					t.Errorf("documents[%d] has content despite error", i)
				}
			}
		})
	}
}

func TestRunIssueGetDocumentFailuresRemainStructuredJSON(t *testing.T) {
	attachments := []map[string]any{}
	for _, id := range []string{"forbidden", "missing", "too-large", "unsupported", "read", "invalid"} {
		attachments = append(attachments, map[string]any{"id": id, "filename": id + ".md"})
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/issues/"+issueDocumentsTestID {
			_ = json.NewEncoder(w).Encode(map[string]any{"id": issueDocumentsTestID, "attachments": attachments})
			return
		}
		id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/attachments/"), "/content")
		switch id {
		case "forbidden":
			http.Error(w, "denied", http.StatusForbidden)
		case "missing":
			http.Error(w, "gone", http.StatusNotFound)
		case "too-large":
			http.Error(w, "preview limit", http.StatusRequestEntityTooLarge)
		case "unsupported":
			http.Error(w, "wrong type", http.StatusUnsupportedMediaType)
		case "read":
			w.Header().Set("Content-Length", "10")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("abc"))
		case "invalid":
			_, _ = w.Write([]byte{0xff, 0xfe})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	setIssueDocumentsTestEnv(t, srv.URL)
	stderr := captureStderr(t)

	out, err := captureStdout(t, func() error {
		return runIssueGet(newIssueGetTestCmd("json", false), []string{issueDocumentsTestID})
	})
	warnings := stderr.read()
	if err != nil {
		t.Fatalf("runIssueGet: %v", err)
	}
	var issue map[string]any
	if err := json.Unmarshal([]byte(out), &issue); err != nil {
		t.Fatalf("output is not valid JSON: %v\n%s", err, out)
	}
	if issue["documents_complete"] != false {
		t.Fatalf("documents_complete = %#v, want false", issue["documents_complete"])
	}
	documents := issueDocumentsFromOutput(t, issue)
	wantCodes := []string{"forbidden", "not_found", "attachment_too_large", "unsupported_media_type", "read_error", "invalid_utf8"}
	for i, want := range wantCodes {
		if got := issueDocumentErrorCode(t, documents[i]); got != want {
			t.Errorf("documents[%d] error code = %q, want %q", i, got, want)
		}
		if _, ok := documents[i]["content"]; ok {
			t.Errorf("documents[%d] error must not look like successful empty content", i)
		}
	}
	for _, filename := range []string{"forbidden.md", "missing.md", "too-large.md", "unsupported.md", "read.md", "invalid.md"} {
		if !strings.Contains(warnings, filename) {
			t.Errorf("stderr warnings do not name %q: %s", filename, warnings)
		}
	}
}

func issueDocumentsFromOutput(t *testing.T, issue map[string]any) []map[string]any {
	t.Helper()
	raw, ok := issue["documents"].([]any)
	if !ok {
		t.Fatalf("documents = %#v, want JSON array", issue["documents"])
	}
	documents := make([]map[string]any, len(raw))
	for i, value := range raw {
		document, ok := value.(map[string]any)
		if !ok {
			t.Fatalf("documents[%d] = %#v, want object", i, value)
		}
		documents[i] = document
	}
	return documents
}

func setIssueDocumentsTestEnv(t *testing.T, serverURL string) {
	t.Helper()
	setCLITestServerEnv(t, serverURL)
	t.Setenv("MULTICA_TOKEN", "mat_test-token")
}

func issueDocumentErrorCode(t *testing.T, document map[string]any) string {
	t.Helper()
	raw, ok := document["error"]
	if !ok {
		return ""
	}
	documentError, ok := raw.(map[string]any)
	if !ok {
		t.Fatalf("document error = %#v, want object", raw)
	}
	code, ok := documentError["code"].(string)
	if !ok {
		t.Fatalf("document error code = %#v, want string", documentError["code"])
	}
	if reason, ok := documentError["reason"].(string); !ok || strings.TrimSpace(reason) == "" {
		t.Fatalf("document error reason = %#v, want non-empty string", documentError["reason"])
	}
	return code
}
