-- Viewers are removed from their workspaces before upstream's constraints
-- come back, so the rollback cannot fail on existing rows and no reader is
-- silently widened to member. Pending viewer invitations are expired. Guests
-- are upstream's and stay.
UPDATE workspace_invitation SET status = 'expired', role = 'member'
    WHERE role = 'viewer';
ALTER TABLE workspace_invitation
    DROP CONSTRAINT IF EXISTS workspace_invitation_role_check,
    ADD CONSTRAINT workspace_invitation_role_check
    CHECK (role IN ('admin', 'member', 'guest')) NOT VALID;

DELETE FROM member WHERE role = 'viewer';
ALTER TABLE member
    DROP CONSTRAINT IF EXISTS member_role_check,
    ADD CONSTRAINT member_role_check
    CHECK (role IN ('owner', 'admin', 'member', 'guest')) NOT VALID;
