package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
)

// The reader (workspace role viewer, MATA-286) on top of upstream's task-run cap and private
// projects (MATA-424).

// A reader's question is created by the agent that answers it (decision 4 of MATA-419): the run
// is accountable to the agent's owner, does not take the reader's role and can post its answer,
// and the reader, named only as its sender, still gets their own question and nobody else's.
func TestMatasViewerQuestionRunsForTheAgent(t *testing.T) {
	tag := uuid.NewString()[:8]
	viewer := dbfx.User(t, "Vera", "ask-viewer-"+tag+"@matas.test")
	dbfx.Member(t, testWorkspaceID, viewer, "viewer")
	other := dbfx.User(t, "Viggo", "ask-viewer2-"+tag+"@matas.test")
	dbfx.Member(t, testWorkspaceID, other, "viewer")
	runtime := dbfx.Runtime(t, "Ask fixture "+tag)
	// Matas Intelligence is open to the whole workspace, as it is live.
	agent := dbfx.Agent(t, matasKnowledgeAgent, runtime, testutil.Cols{"permission_mode": "public_to"})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": agent, "target_type": "workspace", "target_id": testWorkspaceID})
	dbfx.Cleanup(t, `DELETE FROM agent_task_queue WHERE agent_id = $1`, agent)
	dbfx.Cleanup(t, `DELETE FROM issue WHERE assignee_id = $1`, agent)

	requestID := uuid.NewString()
	ask := func(user string) map[string]any {
		t.Helper()
		return incomingCallAs(t, user, "multica_ask_project", map[string]any{"request_id": requestID, "question": "Hvem ejer Capex " + tag + "?"})
	}
	receipt := ask(viewer)
	if receipt["isError"] == true {
		t.Fatalf("ask: %v", receipt["content"])
	}
	issueID := receipt["structuredContent"].(map[string]any)["id"].(string)

	var creatorType, creatorID, askedBy string
	dbfx.QueryRow(t, `SELECT creator_type, creator_id::text, metadata->>'mcp_asked_by' FROM issue WHERE id = $1`, issueID).Scan(&creatorType, &creatorID, &askedBy)
	if creatorType != "agent" || creatorID != agent || askedBy != viewer {
		t.Fatalf("question created by %s %s, asked by %q; want the agent, asked by the reader", creatorType, creatorID, askedBy)
	}
	var taskID string
	var originator, accountable pgtype.UUID
	dbfx.QueryRow(t, `SELECT id::text, originator_user_id, accountable_user_id FROM agent_task_queue WHERE issue_id = $1`, issueID).Scan(&taskID, &originator, &accountable)
	if originator.Valid || util.UUIDToString(accountable) != testUserID {
		t.Fatalf("run originator %v, accountable %v; want none and the agent's owner", originator, accountable)
	}

	// The same request id from the reader is the same question; from another reader it is theirs.
	if again := ask(viewer); again["isError"] == true || again["structuredContent"].(map[string]any)["id"] != issueID {
		t.Errorf("retry: %v", again)
	}
	if theirs := ask(other); theirs["isError"] == true || theirs["structuredContent"].(map[string]any)["id"] == issueID {
		t.Errorf("another reader reached the question with the same request id: %v", theirs)
	}

	// The run posts its answer through the workspace middleware, as a task token would.
	owner := util.MustParseUUID(testUserID)
	answer := func(originator, accountable pgtype.UUID) *httptest.ResponseRecorder {
		req := withURLParams(newRequest("POST", "/api/issues/"+issueID+"/comments", map[string]any{"content": "Svaret " + tag}), "id", issueID)
		req.Header.Set("X-Actor-Source", "task_token")
		req.Header.Set("X-Agent-ID", agent)
		req.Header.Set("X-Task-ID", taskID)
		req = req.WithContext(middleware.WithTaskRun(req.Context(), middleware.NewTaskRun(owner, owner, originator, accountable)))
		w := httptest.NewRecorder()
		middleware.RequireWorkspaceMember(testHandler.Queries)(http.HandlerFunc(testHandler.CreateComment)).ServeHTTP(w, req)
		return w
	}
	if w := answer(originator, accountable); w.Code != http.StatusCreated {
		t.Fatalf("the run could not post its answer: %d %s", w.Code, w.Body.String())
	}
	// Had the reader triggered it, the run would be refused rather than act with a viewer's role.
	if w := answer(util.MustParseUUID(viewer), pgtype.UUID{}); w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "reader") {
		t.Errorf("a run triggered by a reader: %d %s", w.Code, w.Body.String())
	}

	get := func(user string) map[string]any {
		return incomingCallAs(t, user, "multica_get_issue", map[string]any{"id": issueID})
	}
	if got := get(viewer); got["isError"] == true || !strings.Contains(fmt.Sprint(got["structuredContent"]), "Svaret "+tag) {
		t.Errorf("reader's own question: %v", got)
	}
	if got := get(other); got["isError"] != true {
		t.Errorf("another reader read the question: %v", got)
	}

	// Only the server names the sender.
	set := func(method string) int {
		w := httptest.NewRecorder()
		req := withURLParams(newRequest(method, "/", map[string]any{"value": other}), "id", issueID, "key", matasAskedByKey)
		if method == "PUT" {
			testHandler.SetIssueMetadataKey(w, req)
		} else {
			testHandler.DeleteIssueMetadataKey(w, req)
		}
		return w.Code
	}
	if got := set("PUT"); got != http.StatusBadRequest {
		t.Errorf("set %s: %d", matasAskedByKey, got)
	}
	if got := set("DELETE"); got != http.StatusBadRequest {
		t.Errorf("delete %s: %d", matasAskedByKey, got)
	}
}

// The MCP tools and the portfolio's reads leave out a private project the caller is not a member
// of, whatever their role, as if it did not exist; its members still see it.
func TestMatasPrivateProjectsStayHidden(t *testing.T) {
	f := newMemoryFixture(t)
	tag := f.tag
	insider, _ := f.member("Ida")
	outsider, _ := f.member("Otto")
	viewer := dbfx.User(t, "Vera", "private-viewer-"+tag+"@matas.test")
	dbfx.Member(t, testWorkspaceID, viewer, "viewer")

	full := `{"mode":"full","at":"2026-11-20"}`
	shared := map[string]any{"kh_share": full, "kh_synced": full}
	number := "PV" + tag + "-1"
	posts := []matasMemoryPost{{ID: number + "/B-001", Type: "decision", Text: "Hemmelig beslutning om Lyngby " + tag + ".", SaidAt: "2026-11-20", Source: "MATA-9", Status: "decision"}}
	project := f.project("Privat"+tag, number, map[string]any{"po": map[string]any{"person": "Ida"}}, posts, shared)
	f.issue(project, "Lyngby-flytning "+tag, "in_progress")
	dbfx.Exec(t, `UPDATE project SET visibility = 'private' WHERE id = $1`, project)
	dbfx.Exec(t, `INSERT INTO project_member (workspace_id, project_id, user_id) VALUES ($1, $2, $3)`, testWorkspaceID, project, insider)
	dbfx.Cleanup(t, `DELETE FROM project_member WHERE project_id = $1`, project)

	call := func(user, tool string, args map[string]any) (map[string]any, bool) {
		t.Helper()
		result := incomingCallAs(t, user, tool, args)
		if result["isError"] == true {
			return nil, false
		}
		return result["structuredContent"].(map[string]any), true
	}
	// The queries below echo "Lyngby"; the project shows only by its id, number, post or issue.
	mentions := func(got map[string]any) bool {
		raw, _ := json.Marshal(got)
		s := string(raw)
		return strings.Contains(s, project) || strings.Contains(s, number) || strings.Contains(s, "Hemmelig") || strings.Contains(s, "Lyngby-flytning")
	}
	for _, tc := range []struct {
		who  string
		user string
		sees bool
	}{
		{"project member", insider, true}, {"member outside the project", outsider, false}, {"viewer", viewer, false},
		// A workspace role grants no visibility (MUL-9284): the owner is not a project member.
		{"workspace owner", testUserID, false},
	} {
		list, _ := call(tc.user, "multica_list_projects", map[string]any{})
		if mentions(list) != tc.sees {
			t.Errorf("%s: list_projects shows the private project: %v", tc.who, !tc.sees)
		}
		for _, tool := range []string{"multica_project_context", "multica_decision_log", "multica_project_summary"} {
			if _, ok := call(tc.user, tool, map[string]any{"project_id": number}); ok != tc.sees {
				t.Errorf("%s: %s found the private project: %v", tc.who, tool, ok)
			}
		}
		search, _ := call(tc.user, "multica_search_memory", map[string]any{"query": "Lyngby " + tag})
		if mentions(search) != tc.sees {
			t.Errorf("%s: search_memory shows the private project: %v", tc.who, !tc.sees)
		}
		synergy, _ := call(tc.user, "multica_synergy_check", map[string]any{"idea": "Flytning til Lyngby " + tag})
		if mentions(synergy) != tc.sees {
			t.Errorf("%s: synergy_check shows the private project: %v", tc.who, !tc.sees)
		}
	}
}

// A viewer sees less of its workspace than a guest: its name and id, for the page that points to
// the portal, but not the agent instructions (context), the repositories or any setting.
func TestMatasViewerWorkspaceIsNarrowed(t *testing.T) {
	tag := uuid.NewString()[:8]
	viewer := dbfx.User(t, "Vera", "ws-viewer-"+tag+"@matas.test")
	dbfx.Member(t, testWorkspaceID, viewer, "viewer")
	var context, repos, settings *string
	dbfx.QueryRow(t, `SELECT context, repos::text, settings::text FROM workspace WHERE id = $1`, testWorkspaceID).Scan(&context, &repos, &settings)
	dbfx.Cleanup(t, `UPDATE workspace SET context = $2, repos = $3::jsonb, settings = $4::jsonb WHERE id = $1`, testWorkspaceID, context, repos, settings)
	dbfx.Exec(t, `UPDATE workspace SET context = 'Agentinstruks '||$2, repos = '[{"url":"https://example.test/repo"}]'::jsonb,
		settings = settings || '{"github_enabled": true, "secret_setting": "x"}'::jsonb WHERE id = $1`, testWorkspaceID, tag)

	check := func(how string, got WorkspaceResponse) {
		t.Helper()
		raw, _ := json.Marshal(got)
		settings, _ := got.Settings.(map[string]any)
		repos, _ := got.Repos.([]any)
		if got.ID != testWorkspaceID || got.Name == "" || got.Context != nil || len(repos) != 0 || len(settings) != 0 {
			t.Errorf("%s: %s", how, raw)
		}
	}
	var all []WorkspaceResponse
	testutil.Call(t, testHandler.ListWorkspaces, asUser(newRequest(http.MethodGet, "/api/workspaces/", nil), viewer)).Want(http.StatusOK).JSON(&all)
	found := false
	for _, ws := range all {
		if ws.ID == testWorkspaceID {
			found = true
			check("list", ws)
		}
	}
	if !found {
		t.Fatal("the viewer's workspace is not in its list")
	}
	var one WorkspaceResponse
	testutil.Call(t, testHandler.GetWorkspace, withURLParams(asUser(newRequest(http.MethodGet, "/", nil), viewer), "id", testWorkspaceID)).Want(http.StatusOK).JSON(&one)
	check("get", one)

	// A member still gets the whole workspace.
	testutil.Call(t, testHandler.GetWorkspace, withURLParams(newRequest(http.MethodGet, "/", nil), "id", testWorkspaceID)).Want(http.StatusOK).JSON(&one)
	if one.Context == nil || !strings.Contains(*one.Context, tag) {
		t.Errorf("owner lost the context: %v", one.Context)
	}
}

// A run answering a reader's question (MATA-445) sees no private project the reader cannot see,
// although the agent's owner, whom the run is accountable to, is a member of it. The same run
// without a reader sees it, and so does the run of a reader who is a member; a sender that cannot
// be resolved hides every private project.
func TestMatasReaderQuestionRunSeesOnlyTheReadersProjects(t *testing.T) {
	f := newMemoryFixture(t)
	tag := f.tag
	reader := dbfx.User(t, "Vera", "run-viewer-"+tag+"@matas.test")
	dbfx.Member(t, testWorkspaceID, reader, "viewer")

	full := `{"mode":"full","at":"2026-11-20"}`
	shared := map[string]any{"kh_share": full, "kh_synced": full}
	number := "PR" + tag + "-1"
	posts := []matasMemoryPost{{ID: number + "/B-001", Type: "decision", Text: "Hemmelig beslutning om Lyngby " + tag + ".", SaidAt: "2026-11-20", Source: "MATA-9", Status: "decision"}}
	project := f.project("Privat"+tag, number, map[string]any{"po": map[string]any{"person": "Ida"}}, posts, shared)
	secret := dbfx.Issue(t, "Lyngby-flytning "+tag, testutil.Cols{"project_id": project, "number": f.number()})
	dbfx.Comment(t, secret, "Hemmelig kommentar "+tag)
	dbfx.Exec(t, `UPDATE project SET visibility = 'private' WHERE id = $1`, project)
	// The agent's owner (the test user) is a member of the project; the reader is not.
	dbfx.Exec(t, `INSERT INTO project_member (workspace_id, project_id, user_id) VALUES ($1, $2, $3)`, testWorkspaceID, project, testUserID)
	dbfx.Cleanup(t, `DELETE FROM project_member WHERE project_id = $1`, project)

	// The question as multica_ask_project leaves it: created by the agent, accountable to its owner.
	agent := dbfx.Agent(t, "Matas Intelligence "+tag, testRuntimeID)
	question := dbfx.Issue(t, "Spørgsmål: "+tag, testutil.Cols{"creator_type": "agent", "creator_id": agent,
		"assignee_type": "agent", "assignee_id": agent, "number": f.number(), "metadata": `{"` + matasAskedByKey + `": "` + reader + `"}`})
	task := dbfx.Task(t, agent, testutil.Cols{"runtime_id": testRuntimeID, "issue_id": question, "status": "running", "accountable_user_id": testUserID})
	owner := util.MustParseUUID(testUserID)

	// The run reaches the MCP tools in-process (the endpoint itself takes only personal tokens) and
	// the REST routes with its task token.
	mcp := func(tool string, args map[string]any) (map[string]any, bool) {
		t.Helper()
		req := testutil.WithHeaders(testutil.JSONRequest("POST", "/api/mcp", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call",
			"params": map[string]any{"name": tool, "arguments": args}}), "Authorization", "Bearer mul_test", "X-User-ID", testUserID,
			"X-Workspace-ID", testWorkspaceID, "X-Agent-ID", agent, "X-Task-ID", task)
		var response struct {
			Result map[string]any `json:"result"`
		}
		testutil.Call(t, testHandler.IncomingMCP, req).Want(200).JSON(&response)
		if response.Result["isError"] == true {
			return nil, false
		}
		return response.Result["structuredContent"].(map[string]any), true
	}
	asRun := func(req *http.Request) *http.Request {
		req.Header.Set("X-Actor-Source", "task_token")
		req.Header.Set("X-Agent-ID", agent)
		req.Header.Set("X-Task-ID", task)
		return req.WithContext(middleware.WithTaskRun(req.Context(), middleware.NewTaskRun(owner, owner, pgtype.UUID{}, owner)))
	}
	rest := func(handler http.HandlerFunc, path, id string) *httptest.ResponseRecorder {
		req := asRun(newRequest("GET", path, nil))
		if id != "" {
			req = withURLParam(req, "id", id)
		}
		w := httptest.NewRecorder()
		handler(w, req)
		return w
	}
	mentions := func(v any) bool {
		raw, _ := json.Marshal(v)
		s := string(raw)
		return strings.Contains(s, project) || strings.Contains(s, number) || strings.Contains(s, "Hemmelig") || strings.Contains(s, "Lyngby-flytning")
	}
	// sees reports, per tool and route, whether the run sees the private project.
	sees := func() map[string]bool {
		t.Helper()
		out := map[string]bool{}
		list, _ := mcp("multica_list_projects", map[string]any{})
		out["multica_list_projects"] = mentions(list)
		for _, tool := range []string{"multica_project_context", "multica_project_summary", "multica_decision_log", "multica_draft_project_context"} {
			_, out[tool] = mcp(tool, map[string]any{"project_id": number})
		}
		search, _ := mcp("multica_search_memory", map[string]any{"query": "Lyngby " + tag})
		out["multica_search_memory"] = mentions(search)
		synergy, _ := mcp("multica_synergy_check", map[string]any{"idea": "Flytning til Lyngby " + tag})
		out["multica_synergy_check"] = mentions(synergy)

		out["GET /api/projects"] = mentions(rest(testHandler.ListProjects, "/api/projects", "").Body.String())
		out["GET /api/projects/{id}"] = rest(testHandler.GetProject, "/api/projects/"+project, project).Code == http.StatusOK
		out["GET /api/issues?project_id"] = mentions(rest(testHandler.ListIssues, "/api/issues?project_id="+project, "").Body.String())
		out["GET /api/issues/{id}"] = rest(testHandler.GetIssue, "/api/issues/"+secret, secret).Code == http.StatusOK
		out["GET /api/issues/{id}/comments"] = mentions(rest(testHandler.ListComments, "/api/issues/"+secret+"/comments", secret).Body.String())
		return out
	}
	expect := func(when string, want bool) {
		t.Helper()
		for what, got := range sees() {
			if got != want {
				t.Errorf("%s: %s sees the private project: %v, want %v", when, what, got, want)
			}
		}
	}

	expect("asked by a reader outside the project", false)

	// The run can still answer the reader.
	req := withURLParams(asRun(newRequest("POST", "/api/issues/"+question+"/comments", map[string]any{"content": "Svaret " + tag})), "id", question)
	w := httptest.NewRecorder()
	middleware.RequireWorkspaceMember(testHandler.Queries)(http.HandlerFunc(testHandler.CreateComment)).ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("the run could not post its answer: %d %s", w.Code, w.Body.String())
	}

	dbfx.Exec(t, `UPDATE issue SET metadata = metadata - $2::text WHERE id = $1`, question, matasAskedByKey)
	expect("the same run without a reader", true)

	dbfx.Exec(t, `UPDATE issue SET metadata = jsonb_set(metadata, ARRAY[$2::text], to_jsonb($3::text)) WHERE id = $1`, question, matasAskedByKey, reader)
	dbfx.Exec(t, `INSERT INTO project_member (workspace_id, project_id, user_id) VALUES ($1, $2, $3)`, testWorkspaceID, project, reader)
	expect("asked by a reader in the project", true)

	// Fail closed: a reader no longer in the workspace, or a sender that is not a user id.
	dbfx.Exec(t, `DELETE FROM member WHERE workspace_id = $1 AND user_id = $2`, testWorkspaceID, reader)
	expect("asked by a removed reader", false)
	dbfx.Exec(t, `UPDATE issue SET metadata = jsonb_set(metadata, ARRAY[$2::text], '"not-a-user"') WHERE id = $1`, question, matasAskedByKey)
	expect("asked by an unreadable sender", false)
}
