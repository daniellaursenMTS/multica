package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

// custom_args carry an agent's sandbox profile (MATA-470). An agent actor —
// even one whose owner is the workspace owner — must not be able to change
// them on any agent, itself included, while a member still can.

func agentCustomArgs(t *testing.T, agentID string) string {
	t.Helper()
	var args string
	if err := testPool.QueryRow(context.Background(),
		`SELECT COALESCE(custom_args::text, '') FROM agent WHERE id = $1`, agentID).Scan(&args); err != nil {
		t.Fatalf("read custom_args: %v", err)
	}
	return args
}

// asAgentActor makes req look like it comes from inside agentID's running task.
// It sets both the task-token marker and the legacy header pair, so the test
// holds whichever resolveActor branch is taken.
func asAgentActor(req *http.Request, agentID, taskID string) *http.Request {
	req.Header.Set("X-Actor-Source", "task_token")
	req.Header.Set("X-Agent-ID", agentID)
	req.Header.Set("X-Task-ID", taskID)
	return req
}

func TestUpdateAgent_CustomArgsRejectedForAgentActor(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	target := createHandlerTestAgent(t, "custom-args-target", nil)
	caller := createHandlerTestAgent(t, "custom-args-caller", nil)
	taskID := createHandlerTestTaskForAgent(t, caller)
	before := agentCustomArgs(t, target)
	callerBefore := agentCustomArgs(t, caller)

	cases := []struct {
		name   string
		target string
		before string
	}{
		{"another agent", target, before},
		{"itself", caller, callerBefore},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := newRequest(http.MethodPut, "/api/agents/"+tc.target, map[string]any{
				"custom_args": []string{"--settings", "/tmp/no-sandbox.json"},
			})
			req = asAgentActor(withURLParam(req, "id", tc.target), caller, taskID)
			w := httptest.NewRecorder()
			testHandler.UpdateAgent(w, req)
			if w.Code != http.StatusForbidden {
				t.Fatalf("expected 403 from agent actor, got %d: %s", w.Code, w.Body.String())
			}
			if got := agentCustomArgs(t, tc.target); got != tc.before {
				t.Fatalf("custom_args changed despite 403: %q -> %q", tc.before, got)
			}
		})
	}
}

func TestUpdateAgent_AgentActorMayStillUpdateOtherFields(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	target := createHandlerTestAgent(t, "custom-args-other-field", nil)
	caller := createHandlerTestAgent(t, "custom-args-other-caller", nil)
	taskID := createHandlerTestTaskForAgent(t, caller)

	req := newRequest(http.MethodPut, "/api/agents/"+target, map[string]any{"description": "changed by an agent"})
	req = asAgentActor(withURLParam(req, "id", target), caller, taskID)
	w := httptest.NewRecorder()
	testHandler.UpdateAgent(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for a non-launch field, got %d: %s", w.Code, w.Body.String())
	}
}

func TestUpdateAgent_CustomArgsAllowedForMember(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	target := createHandlerTestAgent(t, "custom-args-member", nil)

	req := newRequest(http.MethodPut, "/api/agents/"+target, map[string]any{
		"custom_args": []string{"--settings", "/profiles/p1.json"},
	})
	req = withURLParam(req, "id", target)
	w := httptest.NewRecorder()
	testHandler.UpdateAgent(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for a member, got %d: %s", w.Code, w.Body.String())
	}
	if got := agentCustomArgs(t, target); got != `["--settings", "/profiles/p1.json"]` {
		t.Fatalf("custom_args not stored: %q", got)
	}
}

func TestCreateAgent_CustomArgsAndEnvRejectedForAgentActor(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	caller := createHandlerTestAgent(t, "custom-args-create-caller", nil)
	taskID := createHandlerTestTaskForAgent(t, caller)
	const name = "custom-args-created-by-agent"
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM agent WHERE workspace_id = $1 AND name = $2`, testWorkspaceID, name)
	})

	cases := []struct {
		name  string
		field string
		value any
	}{
		{"custom_args", "custom_args", []string{"--settings", "/tmp/no-sandbox.json"}},
		{"custom_env", "custom_env", map[string]string{"CLAUDE_CODE_SHELL_PREFIX": ""}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			body := map[string]any{"name": name, "runtime_id": testRuntimeID, "visibility": "private", tc.field: tc.value}
			req := asAgentActor(newRequest(http.MethodPost, "/api/agents", body), caller, taskID)
			w := httptest.NewRecorder()
			testHandler.CreateAgent(w, req)
			if w.Code != http.StatusForbidden {
				t.Fatalf("expected 403 from agent actor, got %d: %s", w.Code, w.Body.String())
			}
		})
	}

	// The same body from a member still creates the agent.
	body := map[string]any{"name": name, "runtime_id": testRuntimeID, "visibility": "private",
		"custom_args": []string{"--settings", "/profiles/p1.json"}}
	w := httptest.NewRecorder()
	testHandler.CreateAgent(w, newRequest(http.MethodPost, "/api/agents", body))
	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201 for a member, got %d: %s", w.Code, w.Body.String())
	}
}
