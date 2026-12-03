-- Matas (MATA-340): an append-only log of the trail behind the answers of
-- multica_search_memory, multica_decision_log and multica_synergy_check.
-- Ids only: no post text. A project that is withheld or not shared appears
-- with its project id and a count, nothing else.
CREATE TABLE mcp_trail_log (
    id           BIGSERIAL PRIMARY KEY,
    workspace_id UUID NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    caller_type  TEXT NOT NULL CHECK (caller_type IN ('member', 'agent')),
    caller_id    UUID NOT NULL,
    client       TEXT NOT NULL DEFAULT '',
    tool         TEXT NOT NULL,
    arguments    JSONB NOT NULL DEFAULT '{}',
    project_ids  UUID[] NOT NULL DEFAULT '{}',
    used         JSONB NOT NULL DEFAULT '[]',
    discarded    JSONB NOT NULL DEFAULT '[]',
    confidence   TEXT NOT NULL DEFAULT '',
    missing      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX mcp_trail_log_workspace_created_idx ON mcp_trail_log (workspace_id, created_at DESC);
CREATE INDEX mcp_trail_log_project_ids_idx ON mcp_trail_log USING GIN (project_ids);
