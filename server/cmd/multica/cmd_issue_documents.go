package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/internal/cli"
)

const issueDocumentTextLimit int64 = 64 << 10

type issueDocument struct {
	AttachmentID string              `json:"attachment_id"`
	Filename     string              `json:"filename"`
	Content      *string             `json:"content,omitempty"`
	Error        *issueDocumentError `json:"error,omitempty"`
}

type issueDocumentError struct {
	Code   string `json:"code"`
	Reason string `json:"reason"`
	Status int    `json:"status,omitempty"`
}

// hydrateIssueMarkdownDocuments adds the agent-facing document projection to
// an issue detail response. Keeping this beside the issue command makes the
// 64 KiB CLI output policy explicit without changing the issue API or the
// attachment preview endpoint's independent 2 MiB policy.
func hydrateIssueMarkdownDocuments(ctx context.Context, client *cli.APIClient, issue map[string]any) {
	documents := make([]issueDocument, 0)
	complete := true
	var used int64
	seen := make(map[string]struct{})

	for _, raw := range issueAttachmentValues(issue["attachments"]) {
		attachment, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		filename := strVal(attachment, "filename")
		if !isMarkdownFilename(filename) {
			continue
		}
		attachmentID := strVal(attachment, "id")
		if attachmentID != "" {
			if _, duplicate := seen[attachmentID]; duplicate {
				continue
			}
			seen[attachmentID] = struct{}{}
		}

		document := issueDocument{AttachmentID: attachmentID, Filename: filename}
		if attachmentID == "" {
			document.Error = &issueDocumentError{
				Code:   "invalid_attachment",
				Reason: "attachment metadata has no id",
			}
			complete = false
			warnIssueDocumentFailure(document)
			documents = append(documents, document)
			continue
		}

		remaining := issueDocumentTextLimit - used
		contentPath := "/api/attachments/" + url.PathEscape(attachmentID) + "/content"
		body, err := client.GetBytesLimited(ctx, contentPath, remaining)
		if err != nil {
			document.Error = issueDocumentFetchError(err, remaining)
			complete = false
			warnIssueDocumentFailure(document)
			documents = append(documents, document)
			continue
		}
		if !utf8.Valid(body) {
			document.Error = &issueDocumentError{
				Code:   "invalid_utf8",
				Reason: "document content is not valid UTF-8",
			}
			complete = false
			warnIssueDocumentFailure(document)
			documents = append(documents, document)
			continue
		}

		content := string(body)
		document.Content = &content
		used += int64(len(body))
		documents = append(documents, document)
	}

	issue["documents"] = documents
	issue["documents_complete"] = complete
}

func issueAttachmentValues(value any) []any {
	switch attachments := value.(type) {
	case []any:
		return attachments
	case []map[string]any:
		values := make([]any, len(attachments))
		for i := range attachments {
			values[i] = attachments[i]
		}
		return values
	default:
		return nil
	}
}

func isMarkdownFilename(filename string) bool {
	extension := strings.ToLower(path.Ext(filename))
	return extension == ".md" || extension == ".markdown"
}

func issueDocumentFetchError(err error, remaining int64) *issueDocumentError {
	var tooLarge *cli.ResponseTooLargeError
	if errors.As(err, &tooLarge) {
		return &issueDocumentError{
			Code: "context_limit_exceeded",
			Reason: fmt.Sprintf(
				"document content exceeds the remaining %d bytes of the %d-byte issue document limit",
				remaining,
				issueDocumentTextLimit,
			),
		}
	}

	var httpErr *cli.HTTPError
	if errors.As(err, &httpErr) {
		code := "http_error"
		switch httpErr.StatusCode {
		case http.StatusForbidden:
			code = "forbidden"
		case http.StatusNotFound:
			code = "not_found"
		case http.StatusRequestEntityTooLarge:
			code = "attachment_too_large"
		case http.StatusUnsupportedMediaType:
			code = "unsupported_media_type"
		}
		reason := fmt.Sprintf("content endpoint returned HTTP %d", httpErr.StatusCode)
		if body := strings.TrimSpace(httpErr.Body); body != "" {
			reason += ": " + body
		}
		return &issueDocumentError{Code: code, Reason: reason, Status: httpErr.StatusCode}
	}

	return &issueDocumentError{
		Code:   "read_error",
		Reason: "failed to read document content: " + err.Error(),
	}
}

func warnIssueDocumentFailure(document issueDocument) {
	if document.Error == nil {
		return
	}
	fmt.Fprintf(
		os.Stderr,
		"warning: Markdown document %q (%s) is unavailable: %s\n",
		document.Filename,
		document.AttachmentID,
		document.Error.Reason,
	)
}
