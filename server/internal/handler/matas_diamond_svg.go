package handler

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// The diamond as a drawing in Claude (MATA-289): the same SVG the Diamant tab shows in Multica,
// built by the diamond sync into the views folder as <slug>.svg. The server reads it for a project
// the caller may already see in multica_project_context and hands it to the view in the result's
// _meta, which the host passes to the view but not to the model: the text JSON and
// structuredContent stay exactly as they were. A missing folder, index entry or file gives no
// drawing and no error; the view then shows the list alone.

const (
	matasDiamondViewsEnv     = "DIAMOND_VIEWS_DIR"
	matasDiamondViewsDefault = "/data/diamond-views"
	matasDiamondMetaKey      = "matas/diamondSvg"
	matasDiamondMaxBytes     = 2 << 20
)

var matasSlugRE = regexp.MustCompile(`^[a-z0-9-]+$`)

// matasDiamondSlug looks a project number up in index.json. The path never comes from the input.
func matasDiamondSlug(dir, number string) string {
	if number == "" {
		return ""
	}
	raw, err := os.ReadFile(filepath.Join(dir, "index.json"))
	if err != nil {
		return ""
	}
	var index struct {
		Projects []struct {
			Number string `json:"number"`
			Slug   string `json:"slug"`
		} `json:"projects"`
	}
	if json.Unmarshal(raw, &index) != nil {
		return ""
	}
	for _, p := range index.Projects {
		if p.Number == number && matasSlugRE.MatchString(p.Slug) {
			return p.Slug
		}
	}
	return ""
}

// matasDiamondSVG returns the drawing for a project number, or "" when there is none.
func matasDiamondSVG(number string) string {
	dir := os.Getenv(matasDiamondViewsEnv)
	if dir == "" {
		dir = matasDiamondViewsDefault
	}
	slug := matasDiamondSlug(dir, number)
	if slug == "" {
		return ""
	}
	f, err := os.Open(filepath.Join(dir, slug+".svg"))
	if err != nil {
		return ""
	}
	defer f.Close()
	buf, err := io.ReadAll(io.LimitReader(f, matasDiamondMaxBytes+1))
	if err != nil || len(buf) == 0 || len(buf) > matasDiamondMaxBytes {
		return ""
	}
	svg := strings.TrimSpace(string(buf))
	if !strings.HasPrefix(svg, "<svg") && !strings.HasPrefix(svg, "<?xml") {
		return ""
	}
	return svg
}

// matasProjectContextMeta is the _meta of a multica_project_context result: the drawing when the
// result is for a project with a diamond. The result came from mcpProjectContext, so the caller's
// access to the project is already checked.
func matasProjectContextMeta(result any) map[string]any {
	m, ok := result.(map[string]any)
	// The drawing shows more than the roles (description, status texts, post counts), so a reader
	// who was not given the whole project (the result has "shared") gets none.
	if !ok || m["scope"] != "project" || m["diamond"] == nil || m["shared"] != nil {
		return nil
	}
	project, _ := m["project"].(map[string]any)
	number, _ := project["number"].(string)
	svg := matasDiamondSVG(number)
	if svg == "" {
		return nil
	}
	return map[string]any{matasDiamondMetaKey: svg}
}
