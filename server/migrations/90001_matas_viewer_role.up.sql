-- Matas (MATA-286): the workspace role `viewer`, a reader who only uses the
-- MCP read tools and the project portal. Every route outside a named
-- allowlist refuses a viewer; see internal/middleware/viewer.go. Owners and
-- admins can invite a viewer; a share link still cannot grant one.
--
-- Runs after upstream's 699_member_guest_role, which replaced these
-- constraints without viewer. Widening a whitelist cannot fail on existing
-- rows, so the constraints are replaced NOT VALID (no scan), the same as 699.
ALTER TABLE member
    DROP CONSTRAINT IF EXISTS member_role_check,
    ADD CONSTRAINT member_role_check
    CHECK (role IN ('owner', 'admin', 'member', 'guest', 'viewer')) NOT VALID;

ALTER TABLE workspace_invitation
    DROP CONSTRAINT IF EXISTS workspace_invitation_role_check,
    ADD CONSTRAINT workspace_invitation_role_check
    CHECK (role IN ('admin', 'member', 'guest', 'viewer')) NOT VALID;

-- MATA-423: this file replaces 457_matas_viewer_role, whose number upstream
-- also uses. A database migrated before the renumbering still records the old
-- version, which no file on disk names any more.
DELETE FROM schema_migrations WHERE version = '457_matas_viewer_role';
