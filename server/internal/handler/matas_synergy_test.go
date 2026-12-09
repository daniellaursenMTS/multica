package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestMatasIdeaTerms(t *testing.T) {
	if got := strings.Join(matasIdeaTerms("Kan vi hoste Multica på VibeHub, og hoste det for alle?"), " "); got != "hoste multica vibehub" {
		t.Errorf("terms %q", got)
	}
	for n, want := range map[int]int{0: 1, 1: 1, 4: 1, 5: 2, 8: 2, 9: 3, 30: 3} {
		if got := matasSynergyNeed(n); got != want {
			t.Errorf("need(%d) = %d, want %d", n, got, want)
		}
	}
	scope := []matasMemoryProject{{ID: "a", Number: "1000-3"}, {ID: "b", Number: "1000-30"}, {ID: "c"}}
	if p, ok := matasProjectInText("Hvad er besluttet i 1000-3?", scope); !ok || p.ID != "a" {
		t.Errorf("1000-3: %v %v", p.ID, ok)
	}
	if _, ok := matasProjectInText("Noget om 1000-31 og 21000-3", scope); ok {
		t.Error("a longer number is not the project")
	}
	if _, ok := matasProjectInText("1000-3 og 1000-30", scope); ok {
		t.Error("two projects named is no single project")
	}
}

func TestIncomingMCPSynergyCheck(t *testing.T) {
	f := newMemoryFixture(t)
	tag := f.tag
	po, poEmail := f.member("Petra")
	numA, numC := "SA"+tag+"-1", "SC"+tag+"-1"
	petra := map[string]any{"po": map[string]any{"person": "Petra", "email": poEmail}}
	others := map[string]any{"po": map[string]any{"person": "Ina"}}
	ctx, _ := json.Marshal(matasContext{Goals: []string{"Multica kører stabilt for hele porteføljen."}, DecisionRights: map[string]string{"business": "Bent (BO)"},
		Terms: []matasTerm{{Term: "Matas Intelligence", Meaning: "Matas' fælles videnslag: frigivne noter, hukommelse, beslutninger og kontekst for projekterne; også agenten, man spørger."}}})
	a := f.project("Alfa", numA, petra, memoryPosts(), map[string]any{matasContextKey: string(ctx)})
	secret := []matasMemoryPost{{ID: numC + "/B-001", Type: "decision", Text: "Hemmelig plan: VibeHub hosting af Multica.", SaidAt: "2026-11-20", Source: "MATA-9", Status: "decision"}}
	c := f.project("Gamma", numC, others, secret, nil)
	f.issue(a, "Flyt Multica til VibeHub "+tag, "done")
	f.issue(a, "Overvågning af Multica på VibeHub "+tag, "in_progress")
	f.issue(c, "Gammas hemmelige VibeHub-migrering "+tag, "todo")
	f.issue("", "VibeHub uden projekt "+tag, "todo")

	// An idea like something done before: each part has its items, the superseded decision and the
	// proposal are discarded, and the project not shared is named with whom to ask, nothing more.
	got := f.call(po, "multica_synergy_check", map[string]any{"idea": "Kan vi køre Multica på VibeHub? " + tag, "project_id": numA})
	texts := func(part string) string {
		out := []string{}
		for _, x := range got[part].([]any) {
			out = append(out, x.(map[string]any)["text"].(string))
		}
		return strings.Join(out, " | ")
	}
	if d := texts("done_before"); !strings.Contains(d, "Flyt Multica til VibeHub") || strings.Contains(d, "uden projekt") {
		t.Fatalf("done_before %q", d)
	}
	if p := texts("in_progress"); !strings.Contains(p, "Overvågning af Multica") || strings.Contains(p, "Gamma") {
		t.Fatalf("in_progress %q", p)
	}
	if d := texts("decided"); !strings.Contains(d, "VibeHub i stedet for Azure") || strings.Contains(d, "Hemmelig") {
		t.Fatalf("decided %q", d)
	}
	if rel := got["related_projects"].([]any); len(rel) != 1 {
		t.Fatalf("related %v", rel)
	}
	tr := trailOf(t, got)
	reasons := map[string]string{}
	for _, d := range tr.Discarded {
		if d.Reason == matasDiscardNotShared && !strings.Contains(d.Project["title"].(string), tag) {
			continue // a project of another test in the shared workspace
		}
		reasons[d.ID] = d.Reason
		// Gamma's issue, its decision and its name (the tag is in the idea).
		if d.Reason == matasDiscardNotShared && (d.ID != "" || d.Matching != 3 || d.Project["number"] != numC) {
			t.Fatalf("not shared %+v", d)
		}
	}
	if reasons["1000-9/B-001"] != matasDiscardSuperseded || reasons[""] != matasDiscardNotShared {
		t.Fatalf("discarded %+v", tr.Discarded)
	}
	if tr.InterpretedAs["project"].(map[string]any)["number"] != numA || *tr.Reviewed.Issues < 2 || tr.Reviewed.Posts != len(memoryPosts()) ||
		len(tr.Used) < 4 || tr.Confidence != "medium" || got["confidence"] != "medium" || !strings.Contains(got["recommendation"].(string), "withheld") {
		t.Fatalf("trail %+v", tr)
	}
	if b, _ := json.Marshal(got); strings.Contains(string(b), "Hemmelig") || strings.Contains(string(b), "hemmelige") || strings.Contains(string(b), numC+"/") ||
		strings.Contains(string(b), "uden projekt") || !strings.Contains(string(b), "Product Owner: Ina") {
		t.Fatalf("leaks the project not shared or an issue without project: %s", b)
	}

	// A context term the idea names counts as one term.
	got = f.call(po, "multica_synergy_check", map[string]any{"idea": "Et nyt overblik til matas intelligence " + tag})
	if ct := got["interpreted_as"].(map[string]any)["context_terms"].([]any); len(ct) != 1 || ct[0] != "matas intelligence" {
		t.Fatalf("context terms %v", ct)
	}

	// An idea with nothing like it: empty parts, low confidence and whom to ask.
	got = f.call(po, "multica_synergy_check", map[string]any{"idea": "Kvantecomputer til lagerstyring zq" + tag})
	tr = trailOf(t, got)
	for _, part := range []string{"done_before", "in_progress", "decided", "withheld"} {
		if len(got[part].([]any)) != 0 {
			t.Fatalf("%s %v", part, got[part])
		}
	}
	if len(tr.Used) != 0 || tr.Confidence != "low" || len(tr.Missing) != 1 || !strings.Contains(tr.Recommendation, "Nothing similar") {
		t.Fatalf("empty trail %+v", tr)
	}
}

func TestMatasSynergyOnNewDiamond(t *testing.T) {
	f := newMemoryFixture(t)
	tag := f.tag
	owner, ownerEmail := f.member("Olivia")
	full := `{"mode":"full","at":"2026-11-20"}`
	numShared, numHidden := "VT"+tag+"-1", "MR"+tag+"-1"
	shared := f.project("Videotransskribering", numShared, map[string]any{"po": map[string]any{"person": "Ina"}}, nil,
		map[string]any{"kh_share": full, "kh_synced": full})
	f.issue(shared, "Transskribering af video fra møder "+tag, "done")
	f.project("Mødereferater", numHidden, map[string]any{"po": map[string]any{"person": "Bo"}},
		[]matasMemoryPost{{ID: numHidden + "/B-001", Type: "decision", Text: "Hemmelig: videotransskribering i Teams.", SaidAt: "2026-11-20", Source: "MATA-9", Status: "decision"}}, nil)

	intakeOf := func(project string) string {
		var id string
		dbfx.QueryRow(t, `SELECT id FROM issue WHERE project_id = $1 AND metadata ? 'pf_intake'`, project).Scan(&id)
		return id
	}
	set := func(issue, key, value string) (int, map[string]any) {
		t.Helper()
		w := httptest.NewRecorder()
		req := withURLParams(newRequest("PUT", "/api/issues/"+issue+"/metadata/"+key, json.RawMessage(`{"value":`+value+`}`)), "id", issue, "key", key)
		testHandler.SetIssueMetadataKey(w, req)
		var resp struct {
			Metadata map[string]any `json:"metadata"`
		}
		_ = json.NewDecoder(w.Body).Decode(&resp)
		return w.Code, resp.Metadata
	}
	// syn_checked is a string holding the JSON (MATA-481); the web client rejects an object.
	syn := func(v any) map[string]any {
		s, ok := v.(string)
		if !ok {
			return nil
		}
		var m map[string]any
		_ = json.Unmarshal([]byte(s), &m)
		return m
	}
	comments := func(issue string) []string {
		var out []string
		dbfx.QueryRow(t, `SELECT coalesce(array_agg(content), '{}') FROM comment WHERE issue_id = $1`, issue).Scan(&out)
		return out
	}
	inbox := func(issue string) int {
		var n int
		dbfx.QueryRow(t, `SELECT count(*) FROM inbox_item WHERE recipient_id = $1 AND issue_id = $2`, owner, issue).Scan(&n)
		return n
	}

	// A new project named like an existing one: one comment with the ids, one inbox item for its owner.
	project := f.project("Videotransskribering", "", map[string]any{"po": map[string]any{"person": "Olivia", "email": ownerEmail}}, nil, nil)
	f.issue(project, "Videotransskribering pilot "+tag, "todo")
	intake := intakeOf(project)
	code, meta := set(intake, "dia_synced_spec", `"{}"`)
	checked := syn(meta[matasSynergyCheckedKey])
	if code != 200 || checked == nil || checked["found"].(float64) < 3 || checked["notified"] != float64(1) {
		t.Fatalf("syn_checked %d %v", code, meta[matasSynergyCheckedKey])
	}
	got := comments(intake)
	if len(got) != 1 {
		t.Fatalf("comments %v", got)
	}
	c := got[0]
	for _, want := range []string{"[" + numShared + "] Videotransskribering", "Transskribering af video fra møder", numHidden + ": ", "Spørg Product Owner: Bo", "Sikkerhed: "} {
		if !strings.Contains(c, want) {
			t.Errorf("comment lacks %q:\n%s", want, c)
		}
	}
	for _, leak := range []string{"Mødereferater", "Hemmelig", numHidden + "/B-001", "pilot"} {
		if strings.Contains(c, leak) {
			t.Errorf("comment has %q:\n%s", leak, c)
		}
	}
	if n := inbox(intake); n != 1 {
		t.Fatalf("inbox items %d", n)
	}

	var typ string
	dbfx.QueryRow(t, `SELECT jsonb_typeof(metadata->'syn_checked') FROM issue WHERE id = $1`, intake).Scan(&typ)
	if typ != "string" {
		t.Fatalf("syn_checked is stored as %q, want string", typ)
	}

	// Once only: the sync setting the marker again, or anyone setting syn_checked, adds nothing.
	if code, _ := set(intake, "dia_synced_spec", `"{\"v\":2}"`); code != 200 || len(comments(intake)) != 1 || inbox(intake) != 1 {
		t.Fatalf("second sync %d: %d comments, %d inbox", code, len(comments(intake)), inbox(intake))
	}
	if code, _ := set(intake, matasSynergyCheckedKey, `"x"`); code != http.StatusBadRequest {
		t.Fatalf("set syn_checked: %d", code)
	}

	// A marker in the old object form (MATA-347 before MATA-481) also stops the check.
	legacy := dbfx.Project(t, "Videotransskribering legacy "+tag)
	legacySpec, _ := json.Marshal(map[string]any{"name": "Videotransskribering", "roles": map[string]any{"po": map[string]any{"person": "Olivia", "email": ownerEmail}}})
	legacyRaw, _ := json.Marshal(map[string]any{"pf_intake": true, "dia_spec": string(legacySpec), "syn_checked": map[string]any{"found": 0}})
	legacyIntake := dbfx.Issue(t, "Intake — legacy", testutil.Cols{"status": "done", "project_id": legacy, "number": f.number(), "metadata": string(legacyRaw)})
	dbfx.Cleanup(t, `DELETE FROM issue WHERE project_id = $1`, legacy)
	if code, _ := set(legacyIntake, "dia_synced_spec", `"{}"`); code != 200 {
		t.Fatalf("legacy sync: %d", code)
	}
	if n := len(comments(legacyIntake)); n != 0 {
		t.Fatalf("legacy marker: %d comments, want the check not to run", n)
	}

	// Nothing like it: the check is recorded, and no one hears about it.
	lone := dbfx.Project(t, "Kvantelager zq"+tag)
	spec, _ := json.Marshal(map[string]any{"name": "Kvantelager", "roles": map[string]any{"po": map[string]any{"person": "Olivia", "email": ownerEmail}}})
	raw, _ := json.Marshal(map[string]any{"pf_intake": true, "dia_spec": string(spec)})
	loneIntake := dbfx.Issue(t, "Intake — Kvantelager", testutil.Cols{"status": "done", "project_id": lone, "number": f.number(), "metadata": string(raw)})
	dbfx.Cleanup(t, `DELETE FROM issue WHERE project_id = $1`, lone)
	_, meta = set(loneIntake, "dia_synced_spec", `"{}"`)
	if checked := syn(meta[matasSynergyCheckedKey]); checked == nil || checked["found"] != float64(0) || len(comments(loneIntake)) != 0 || inbox(loneIntake) != 0 {
		t.Fatalf("nothing found: %v, %d comments", meta[matasSynergyCheckedKey], len(comments(loneIntake)))
	}
}
