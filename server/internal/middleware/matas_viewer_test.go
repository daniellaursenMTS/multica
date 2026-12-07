package middleware

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// The reader (workspace role viewer, MATA-286) on top of upstream's guest and task-run cap
// (MATA-424).

func TestMatasRoleRankPutsViewerBelowGuest(t *testing.T) {
	order := []string{"owner", "admin", "member", "guest", RoleViewer, "superuser"}
	for i := 1; i < len(order); i++ {
		if roleRank(order[i]) >= roleRank(order[i-1]) {
			t.Errorf("roleRank(%q) = %d, want below roleRank(%q) = %d", order[i], roleRank(order[i]), order[i-1], roleRank(order[i-1]))
		}
	}
}

func TestMatasRealtimeAllowed(t *testing.T) {
	for role, want := range map[string]bool{"owner": true, "admin": true, "member": true, "guest": false, RoleViewer: false, "": false, "superuser": false} {
		if got := RealtimeAllowed(role); got != want {
			t.Errorf("RealtimeAllowed(%q) = %v, want %v", role, got, want)
		}
	}
}

type matasRoles map[pgtype.UUID]string

func (m matasRoles) GetMemberByUserAndWorkspace(_ context.Context, arg db.GetMemberByUserAndWorkspaceParams) (db.Member, error) {
	role, ok := m[arg.UserID]
	if !ok {
		return db.Member{}, pgx.ErrNoRows
	}
	return db.Member{UserID: arg.UserID, WorkspaceID: arg.WorkspaceID, Role: role}, nil
}

// A run with a reader behind it would get the role viewer. The viewer gate looks at the runtime
// owner's own role, so such a run would act as a member everywhere; it is refused instead.
func TestMatasTaskRunWithReaderBehindItIsRefused(t *testing.T) {
	ws := util.MustParseUUID("00000000-0000-0000-0000-0000000000a1")
	owner := util.MustParseUUID("00000000-0000-0000-0000-0000000000b1")
	reader := util.MustParseUUID("00000000-0000-0000-0000-0000000000b2")
	roles := matasRoles{owner: "admin", reader: RoleViewer}
	self := db.Member{UserID: owner, WorkspaceID: ws, Role: "admin"}

	for name, run := range map[string]TaskRun{
		"reader triggered":      NewTaskRun(owner, owner, reader, pgtype.UUID{}),
		"reader accountable":    NewTaskRun(owner, owner, pgtype.UUID{}, reader),
		"reader owns the agent": NewTaskRun(owner, reader, owner, pgtype.UUID{}),
	} {
		_, err := run.CapRole(context.Background(), roles, self)
		if !errors.Is(err, ErrTaskRunReader) || !errors.Is(err, ErrTaskRunPersonNotMember) {
			t.Errorf("%s: err = %v, want ErrTaskRunReader", name, err)
		}
	}

	// The run of a reader's question (MATA-424): accountable to the agent's owner, nobody
	// triggered it, so it is capped at member and can post its answer.
	got, err := NewTaskRun(owner, owner, pgtype.UUID{}, owner).CapRole(context.Background(), roles, self)
	if err != nil || got.Role != "member" {
		t.Fatalf("agent-owned question run: role %q, err %v; want member", got.Role, err)
	}
}
