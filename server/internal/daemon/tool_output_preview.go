package daemon

import (
	"regexp"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/internal/util"
)

// toolOutputPreviewBudget keeps the existing byte budget for tool_result
// previews. It does not limit the full output consumed by the agent.
const toolOutputPreviewBudget = 8192

// toolOutputPreview returns the longest complete-rune prefix within the budget,
// and whether anything was dropped to fit it. Normalize malformed UTF-8 and
// NULs with the existing persistence sanitizer first, so normalization cannot
// expand a byte-bounded preview past the budget.
//
// truncated describes the SOURCE record only: it says the remainder was never
// uploaded and cannot be recovered by scrolling or expanding. Whatever a client
// does to fit the preview on screen is a separate, reversible concern.
//
// Inline binary payloads are dropped first and count as truncation: a picture
// an agent opened (Claude's Read on a PNG puts it in the tool_result as base64)
// must not land in the run log, not even as the first 8 KiB (MATA-452).
func toolOutputPreview(raw string) (preview string, truncated bool) {
	output := util.SanitizeTextForPostgres(raw)
	output, omitted := omitInlineBinary(output)
	if len(output) <= toolOutputPreviewBudget {
		return output, omitted
	}

	end := toolOutputPreviewBudget
	// output is valid UTF-8, so at most three continuation bytes are skipped.
	for !utf8.RuneStart(output[end]) {
		end--
	}
	return output[:end], true
}

// inlineBinary matches the two shapes binary arrives in inside tool output: a
// JSON "data" or "blob" field holding base64 (Anthropic image blocks, MCP
// image and blob resources) and a data: URI. The 64-character floor keeps short
// ordinary values such as ids.
var inlineBinary = regexp.MustCompile(`("(?:data|blob)"\s*:\s*")[A-Za-z0-9+/]{64,}={0,2}"|data:[\w.+-]+/[\w.+-]+;base64,[A-Za-z0-9+/]{64,}={0,2}`)

const inlineBinaryPlaceholder = "[binary omitted]"

func omitInlineBinary(s string) (string, bool) {
	omitted := false
	out := inlineBinary.ReplaceAllStringFunc(s, func(m string) string {
		omitted = true
		if sub := inlineBinary.FindStringSubmatch(m); sub[1] != "" {
			return sub[1] + inlineBinaryPlaceholder + `"`
		}
		return inlineBinaryPlaceholder
	})
	return out, omitted
}
