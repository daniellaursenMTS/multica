package handler

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestIncomingMCPTrailLog(t *testing.T) {
	f := newMemoryFixture(t)
	tag := f.tag
	po, poEmail := f.member("Petra")
	numA, numC := "TA"+tag+"-1", "TC"+tag+"-1"
	petra := map[string]any{"po": map[string]any{"person": "Petra", "email": poEmail}}
	others := map[string]any{"po": map[string]any{"person": "Ina"}}
	a := f.project("Alfa", numA, petra, memoryPosts(), nil)
	secret := []matasMemoryPost{{ID: numC + "/B-001", Type: "decision", Text: "Hemmelig hosting plan.", SaidAt: "2026-11-20", Source: "MATA-9", Status: "decision"}}
	c := f.project("Gamma", numC, others, secret, nil)
	dbfx.Cleanup(t, `DELETE FROM mcp_trail_log WHERE project_ids && ARRAY[$1::uuid, $2::uuid]`, a, c)

	count := func(project string) int {
		var n int
		dbfx.QueryRow(t, `SELECT count(*) FROM mcp_trail_log WHERE project_ids @> ARRAY[$1::uuid]`, project).Scan(&n)
		return n
	}

	// One call gives one row with the ids the answer used and discarded.
	got := f.call(po, "multica_search_memory", map[string]any{"query": "hosting"})
	tr := trailOf(t, got)
	if len(tr.Used) == 0 {
		t.Fatalf("no used ids: %+v", tr)
	}
	if n := count(a); n != 1 {
		t.Fatalf("rows for Alfa = %d, want 1", n)
	}
	var tool, callerType, confidence string
	var used, discarded string
	dbfx.QueryRow(t, `SELECT tool, caller_type, confidence, used::text, discarded::text FROM mcp_trail_log WHERE project_ids @> ARRAY[$1::uuid]`, a).
		Scan(&tool, &callerType, &confidence, &used, &discarded)
	if tool != "multica_search_memory" || callerType != "member" || confidence != tr.Confidence {
		t.Errorf("row %s %s %s", tool, callerType, confidence)
	}
	for _, u := range tr.Used {
		if !strings.Contains(used, u.ID) {
			t.Errorf("used %s missing from %s", u.ID, used)
		}
	}
	if !strings.Contains(discarded, "1000-9/B-001") {
		t.Errorf("superseded post not in discarded: %s", discarded)
	}
	if strings.Contains(used+discarded, "Azure") || strings.Contains(used+discarded, "VibeHub") {
		t.Errorf("post text in the log: %s %s", used, discarded)
	}

	// A project that is not shared is logged with project and count, never an id or text.
	var withheld string
	dbfx.QueryRow(t, `SELECT discarded::text FROM mcp_trail_log WHERE project_ids @> ARRAY[$1::uuid]`, c).Scan(&withheld)
	var all, entries []matasTrailLogDiscarded
	if err := json.Unmarshal([]byte(withheld), &all); err != nil {
		t.Fatalf("withheld %s: %v", withheld, err)
	}
	for _, d := range all {
		if d.Project == c {
			entries = append(entries, d)
		}
	}
	if len(entries) != 1 {
		t.Fatalf("entries for Gamma in %s: %d, want 1", withheld, len(entries))
	}
	if e := entries[0]; e.ID != "" || e.Project != c || e.Matching != 1 || e.Reason != matasDiscardNotShared {
		t.Errorf("withheld entry %+v", e)
	}
	if strings.Contains(withheld, "Hemmelig") || strings.Contains(withheld, numC+"/B-001") {
		t.Errorf("content of a withheld project in the log: %s", withheld)
	}

	// The two other tools log too.
	f.call(po, "multica_decision_log", map[string]any{"project_id": numA})
	f.call(po, "multica_synergy_check", map[string]any{"idea": "hosting af Multica " + tag, "project_id": numA})
	// A failing call logs nothing.
	failing := testutil.WithHeaders(testutil.JSONRequest("POST", "/api/mcp", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": "multica_decision_log", "arguments": map[string]any{"project_id": "no-such-project"}}}),
		"Authorization", "Bearer mul_test", "X-User-ID", po, "X-Workspace-ID", testWorkspaceID)
	testutil.Call(t, testHandler.IncomingMCP, failing).Want(200)
	if n := count(a); n != 3 {
		t.Errorf("rows for Alfa = %d, want 3", n)
	}

	// Only admins read the log, filtered on project.
	read := func(user, query string) (int, []map[string]any) {
		req := testutil.WithHeaders(testutil.JSONRequest("GET", "/api/mcp-trail-log?"+query, nil), "Authorization", "Bearer mul_test", "X-User-ID", user, "X-Workspace-ID", testWorkspaceID)
		var out struct {
			Entries []map[string]any `json:"entries"`
		}
		res := testutil.Call(t, testHandler.ListMCPTrailLog, req)
		if res.Code == http.StatusOK {
			res.JSON(&out)
		}
		return res.Code, out.Entries
	}
	if code, _ := read(po, "project_id="+a); code != http.StatusForbidden {
		t.Errorf("member read = %d, want 403", code)
	}
	admin := dbfx.User(t, "Admin", "trail-admin-"+tag+"@matas.test")
	dbfx.Member(t, testWorkspaceID, admin, "admin")
	if code, entries := read(admin, "project_id="+a+"&since=2020-01-01"); code != http.StatusOK || len(entries) != 3 {
		t.Errorf("admin read = %d, %d entries, want 200 and 3", code, len(entries))
	}
	if _, entries := read(admin, "project_id="+a+"&since=2999-01-01"); len(entries) != 0 {
		t.Errorf("future period returned %d entries", len(entries))
	}
}
