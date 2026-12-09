package handler

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// A made-up drawing; the real ones in _views carry names and are never copied into tests.
const testDiamondSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" role="img"><title>Testdiamant</title><desc>Opdigtet</desc><rect width="10" height="10"/></svg>`

func writeDiamondViews(t *testing.T, index map[string]any, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv(matasDiamondViewsEnv, dir)
	raw, _ := json.Marshal(index)
	if err := os.WriteFile(filepath.Join(dir, "index.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestMatasDiamondSVGLookup(t *testing.T) {
	writeDiamondViews(t, map[string]any{"projects": []map[string]string{
		{"number": "9000-1", "slug": "alfa"},
		{"number": "9000-2", "slug": "../etc/passwd"},
		{"number": "9000-3", "slug": "Beta"},
		{"number": "9000-4", "slug": "mangler"},
		{"number": "9000-5", "slug": "tekst"},
	}}, map[string]string{"alfa.svg": testDiamondSVG, "tekst.svg": "not an svg"})
	for number, want := range map[string]string{
		"9000-1": testDiamondSVG, // found through index.json
		"9999-9": "",             // unknown number
		"":       "",
		"9000-2": "", // slug that is a path
		"9000-3": "", // slug outside ^[a-z0-9-]+$
		"9000-4": "", // file missing
		"9000-5": "", // not an SVG
	} {
		if got := matasDiamondSVG(number); got != want {
			t.Errorf("%q: got %q, want %q", number, got, want)
		}
	}
	t.Setenv(matasDiamondViewsEnv, filepath.Join(t.TempDir(), "gone"))
	if got := matasDiamondSVG("9000-1"); got != "" {
		t.Errorf("missing folder: got %q", got)
	}
}

// The drawing is only in _meta: text and structuredContent are the same with and without it, and
// a person who may not see a private project gets neither the project nor a drawing.
func TestMatasProjectContextDiamondMeta(t *testing.T) {
	f := newMemoryFixture(t)
	insider, _ := f.member("Ida")
	outsider, _ := f.member("Otto")
	withNumber, withoutFile := "DS"+f.tag+"-1", "DS"+f.tag+"-2"
	roles := map[string]any{"po": map[string]any{"person": "Ida"}}
	f.project("MedTegning", withNumber, roles, nil, nil)
	f.project("UdenTegning", withoutFile, roles, nil, nil)
	private := f.project("Privat", "DS"+f.tag+"-3", roles, nil, nil)
	dbfx.Exec(t, `UPDATE project SET visibility = 'private' WHERE id = $1`, private)
	dbfx.Exec(t, `INSERT INTO project_member (workspace_id, project_id, user_id) VALUES ($1, $2, $3)`, testWorkspaceID, private, insider)
	dbfx.Cleanup(t, `DELETE FROM project_member WHERE project_id = $1`, private)

	index := map[string]any{"projects": []map[string]string{
		{"number": withNumber, "slug": "med-tegning"}, {"number": withoutFile, "slug": "ingen-fil"}, {"number": "DS" + f.tag + "-3", "slug": "privat"}}}
	dir := writeDiamondViews(t, index, map[string]string{"med-tegning.svg": testDiamondSVG, "privat.svg": testDiamondSVG})

	call := func(user, number string) map[string]any {
		t.Helper()
		return incomingCallAs(t, user, "multica_project_context", map[string]any{"project_id": number})
	}
	with := call(insider, withNumber)
	meta, _ := with["_meta"].(map[string]any)
	if meta[matasDiamondMetaKey] != testDiamondSVG {
		t.Fatalf("no drawing in _meta: %v", with["_meta"])
	}
	// Same result without the drawing (the folder removed): text and structuredContent are identical.
	for _, p := range []string{"med-tegning.svg"} {
		_ = os.Remove(filepath.Join(dir, p))
	}
	without := call(insider, withNumber)
	if _, has := without["_meta"]; has {
		t.Fatalf("_meta without a file: %v", without["_meta"])
	}
	if !reflect.DeepEqual(with["content"], without["content"]) || !reflect.DeepEqual(with["structuredContent"], without["structuredContent"]) {
		t.Fatal("text or structuredContent changed with the drawing")
	}
	// No file for the project: no drawing, no error.
	if r := call(insider, withoutFile); r["isError"] == true || r["_meta"] != nil {
		t.Fatalf("project without a file: %v", r)
	}
	// The private project: its member gets the drawing, an outsider gets an error and no _meta.
	if r := call(insider, "DS"+f.tag+"-3"); r["_meta"] == nil {
		t.Fatalf("member lost the drawing: %v", r)
	}
	if r := call(outsider, "DS"+f.tag+"-3"); r["isError"] != true || r["_meta"] != nil {
		t.Fatalf("outsider: %v", r)
	}
	// The drawing is back in place, so only the reader's missing share can be why there is none.
	if err := os.WriteFile(filepath.Join(dir, "med-tegning.svg"), []byte(testDiamondSVG), 0o644); err != nil {
		t.Fatal(err)
	}
	// A reader the owners have not shared the project with gets the same result as before, no drawing.
	reader := dbfx.User(t, "Vera", "diamond-viewer-"+f.tag+"@matas.test")
	dbfx.Member(t, testWorkspaceID, reader, "viewer")
	r := call(reader, withNumber)
	if r["isError"] == true || r["_meta"] != nil || r["structuredContent"].(map[string]any)["shared"] != "none" {
		t.Fatalf("reader of an unshared project: %v", r)
	}
}
