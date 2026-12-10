package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/multica-ai/multica/server/internal/migrations"
)

func u(i, o, cr, cw int64) usage { return usage{i, o, cr, cw} }

func TestComputeFixes(t *testing.T) {
	rows := []row{
		// growing session: 10 -> 25 -> 40
		{ID: "a1", SessionID: "s1", Model: "opus", Orig: u(10, 1, 100, 5)},
		{ID: "a2", SessionID: "s1", Model: "opus", Orig: u(25, 4, 250, 9)},
		{ID: "a3", SessionID: "s1", Model: "opus", Orig: u(40, 6, 400, 9)},
		// session restarts (a field is lower), then grows again
		{ID: "b1", SessionID: "s2", Model: "opus", Orig: u(50, 5, 500, 5)},
		{ID: "b2", SessionID: "s2", Model: "opus", Orig: u(8, 1, 90, 1)},
		{ID: "b3", SessionID: "s2", Model: "opus", Orig: u(20, 3, 150, 4)},
		// two models in one session are tracked separately
		{ID: "c1", SessionID: "s3", Model: "haiku", Orig: u(5, 5, 5, 5)},
		{ID: "c2", SessionID: "s3", Model: "haiku", Orig: u(9, 9, 9, 9)},
		{ID: "c3", SessionID: "s3", Model: "opus", Orig: u(7, 7, 7, 7)},
		// interrupted run (no result message, small per-run number) in the middle
		// of a session: the next run must not use it as its baseline
		{ID: "e1", SessionID: "s5", Model: "opus", Orig: u(1000, 0, 0, 0)},
		{ID: "e2", SessionID: "s5", Model: "opus", Orig: u(5, 0, 0, 0)},
		{ID: "e3", SessionID: "s5", Model: "opus", Orig: u(1100, 0, 0, 0)},
		{ID: "e4", SessionID: "s5", Model: "opus", Orig: u(1300, 0, 0, 0)},
		// already fixed: skipped, but its original is the next row's baseline
		{ID: "d1", SessionID: "s4", Model: "opus", Orig: u(10, 10, 10, 10), InBackup: true},
		{ID: "d2", SessionID: "s4", Model: "opus", Orig: u(30, 30, 30, 30)},
	}
	got := map[string]usage{}
	for _, f := range computeFixes(rows) {
		got[f.ID] = f.New
	}
	want := map[string]usage{
		"a2": u(15, 3, 150, 4), "a3": u(15, 2, 150, 0),
		"b3": u(12, 2, 60, 3),
		"c2": u(4, 4, 4, 4),
		"d2": u(20, 20, 20, 20),
		"e3": u(100, 0, 0, 0), "e4": u(200, 0, 0, 0),
	}
	if len(got) != len(want) {
		t.Fatalf("fixes = %v, want %v", got, want)
	}
	for id, w := range want {
		if got[id] != w {
			t.Errorf("%s = %+v, want %+v", id, got[id], w)
		}
	}
}

func TestCheckMode(t *testing.T) {
	if checkMode(true, true) == nil {
		t.Error("--dry-run with --execute accepted")
	}
	if checkMode(true, false) != nil || checkMode(false, true) != nil || checkMode(false, false) != nil {
		t.Error("valid mode rejected")
	}
}

func TestParseCutoff(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	if _, err := parseCutoff("", now); err == nil {
		t.Error("empty cutoff accepted")
	}
	if _, err := parseCutoff("2026-12-11T00:00:00Z", now); err == nil {
		t.Error("future cutoff accepted")
	}
	if _, err := parseCutoff("2026-12-10T00:00:00Z", now); err != nil {
		t.Errorf("valid cutoff rejected: %v", err)
	}
}

func TestFixAgainstTempDatabase(t *testing.T) {
	adminURL := os.Getenv("DATABASE_URL")
	if adminURL == "" {
		t.Skip("integration test requires DATABASE_URL pointing at a throwaway Postgres")
	}
	ctx := context.Background()
	if !testDatabaseReachable(ctx, adminURL) {
		t.Skip("integration test requires Postgres at DATABASE_URL")
	}
	tmpDB := fmt.Sprintf("multica_claude_usage_fix_%d", time.Now().UnixNano())
	if err := testCreateDatabase(ctx, adminURL, tmpDB); err != nil {
		t.Fatalf("create temp database %s: %v", tmpDB, err)
	}
	t.Cleanup(func() { _ = testDropDatabase(context.Background(), adminURL, tmpDB) })
	pool, err := pgxpool.New(ctx, testReplaceDatabase(adminURL, tmpDB))
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	migrate := exec.Command("go", "run", "../migrate", "up")
	migrate.Env = append(os.Environ(), "DATABASE_URL="+testReplaceDatabase(adminURL, tmpDB))
	if out, err := migrate.CombinedOutput(); err != nil {
		t.Fatalf("migrate up: %v\n%s", err, out)
	}

	cutoff := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	day := func(d int) time.Time { return time.Date(2026, 11, d, 8, 0, 0, 0, time.UTC) }
	agentID, runtimeID := seedAgent(t, ctx, pool)

	// Growing opus session (3 runs), a restarted one, a Codex session with
	// growing-looking numbers, a run without session, a run after the cutoff.
	g1 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-grow", "claude", "opus", u(10, 1, 100, 5), day(1))
	g2 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-grow", "claude", "opus", u(25, 4, 250, 9), day(2))
	g3 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-grow", "claude", "opus", u(40, 6, 400, 9), day(3))
	h1 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-grow", "claude", "haiku", u(5, 5, 5, 5), day(1))
	h2 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-grow", "claude", "haiku", u(9, 9, 9, 9), day(2))
	r1 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-reset", "claude", "opus", u(50, 5, 500, 5), day(1))
	r2 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-reset", "claude", "opus", u(8, 1, 90, 1), day(2))
	c1 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-codex", "codex", "gpt", u(10, 1, 100, 0), day(1))
	c2 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-codex", "codex", "gpt", u(30, 2, 300, 0), day(2))
	n1 := seedUsage(t, ctx, pool, agentID, runtimeID, "", "claude", "opus", u(70, 7, 700, 7), day(1))
	n2 := seedUsage(t, ctx, pool, agentID, runtimeID, "", "claude", "opus", u(90, 9, 900, 9), day(2))
	i1 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-int", "claude", "opus", u(1000, 0, 0, 0), day(1))
	i2 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-int", "claude", "opus", u(5, 0, 0, 0), day(2))
	i3 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-int", "claude", "opus", u(1100, 0, 0, 0), day(3))
	i4 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-int", "claude", "opus", u(1300, 0, 0, 0), day(4))
	a1 := seedUsage(t, ctx, pool, agentID, runtimeID, "sess-grow", "claude", "opus", u(60, 8, 600, 9), cutoff.Add(time.Hour))

	check := func(label, id string, want usage) {
		t.Helper()
		var got usage
		if err := pool.QueryRow(ctx, `SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens FROM task_usage WHERE id = $1`, id).
			Scan(&got.Input, &got.Output, &got.CacheRead, &got.CacheWrite); err != nil {
			t.Fatalf("read %s: %v", label, err)
		}
		if got != want {
			t.Errorf("%s = %+v, want %+v", label, got, want)
		}
	}

	// Hourly rollup holds the old numbers before the fix.
	rollupAll := func() {
		if _, err := rebuildHourlyRollup(ctx, pool, time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC), time.Now().UTC()); err != nil {
			t.Fatalf("rollup: %v", err)
		}
	}
	hourly := func(model string) usage {
		var h usage
		if err := pool.QueryRow(ctx, `SELECT COALESCE(SUM(input_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(cache_read_tokens),0), COALESCE(SUM(cache_write_tokens),0)
			FROM task_usage_hourly WHERE provider = 'claude' AND model = $1`, model).Scan(&h.Input, &h.Output, &h.CacheRead, &h.CacheWrite); err != nil {
			t.Fatalf("read hourly: %v", err)
		}
		return h
	}
	rollupAll()
	// opus: g1..g3 + r1,r2 + n1,n2 + a1 (after cutoff) + i1..i4 raw totals
	if got, want := hourly("opus"), u(10+25+40+50+8+70+90+60+1000+5+1100+1300, 1+4+6+5+1+7+9+8, 100+250+400+500+90+700+900+600, 5+9+9+5+1+7+9+9); got != want {
		t.Fatalf("hourly opus before fix = %+v, want %+v", got, want)
	}

	// Dry-run reads only: no backup table, nothing changed.
	rows, err := loadRows(ctx, pool, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	fixes := computeFixes(rows)
	if len(fixes) != 5 {
		t.Fatalf("dry-run fixes = %d, want 5 (g2, g3, h2, i3, i4; r2 is a restart)", len(fixes))
	}
	if ok, _ := backupExists(ctx, pool); ok {
		t.Fatal("dry-run created the backup table")
	}
	check("g2 after dry-run", g2, u(25, 4, 250, 9))

	startedAt := time.Now().UTC()
	if err := applyFixes(ctx, pool, fixes); err != nil {
		t.Fatalf("apply: %v", err)
	}
	if n, err := rebuildHourlyRollup(ctx, pool, startedAt, time.Now().UTC()); err != nil || n == 0 {
		t.Fatalf("rollup touched %d rows (%v)", n, err)
	}
	check("interrupted i1", i1, u(1000, 0, 0, 0))
	check("interrupted i2", i2, u(5, 0, 0, 0))
	check("interrupted i3", i3, u(100, 0, 0, 0))
	check("interrupted i4", i4, u(200, 0, 0, 0))
	// opus after: g 10,15,15 | r 50,8 | n 70,90 | a1 60 | i 1000,5,100,200
	if got, want := hourly("opus"), u(10+15+15+50+8+70+90+60+1000+5+100+200, 1+3+2+5+1+7+9+8, 100+150+150+500+90+700+900+600, 5+4+0+5+1+7+9+9); got != want {
		t.Fatalf("hourly opus after fix = %+v, want %+v", got, want)
	}
	if got, want := hourly("haiku"), u(5+4, 5+4, 5+4, 5+4); got != want {
		t.Fatalf("hourly haiku after fix = %+v, want %+v", got, want)
	}
	check("g1", g1, u(10, 1, 100, 5))
	check("g2", g2, u(15, 3, 150, 4))
	check("g3", g3, u(15, 2, 150, 0))
	check("h1", h1, u(5, 5, 5, 5))
	check("h2", h2, u(4, 4, 4, 4))
	check("r1", r1, u(50, 5, 500, 5))
	check("r2 (restart keeps its numbers)", r2, u(8, 1, 90, 1))
	check("codex 1", c1, u(10, 1, 100, 0))
	check("codex 2", c2, u(30, 2, 300, 0))
	check("no session 1", n1, u(70, 7, 700, 7))
	check("no session 2", n2, u(90, 9, 900, 9))
	check("after cutoff", a1, u(60, 8, 600, 9))

	var backups int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM `+backupTable).Scan(&backups); err != nil || backups != 5 {
		t.Fatalf("backup rows = %d (%v), want 5", backups, err)
	}
	var bg2 usage
	if err := pool.QueryRow(ctx, `SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens FROM `+backupTable+` WHERE task_usage_id = $1`, g2).
		Scan(&bg2.Input, &bg2.Output, &bg2.CacheRead, &bg2.CacheWrite); err != nil || bg2 != u(25, 4, 250, 9) {
		t.Fatalf("backup of g2 = %+v (%v), want original", bg2, err)
	}

	// Idempotent: a second run finds nothing to change.
	rows, err = loadRows(ctx, pool, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	if again := computeFixes(rows); len(again) != 0 {
		t.Fatalf("second run would change %d rows: %+v", len(again), again)
	}
	check("g3 after second run", g3, u(15, 2, 150, 0))

	// A new dry-run after the run shows the fixed sums in both lines.
	sums := summarize(rows, nil)
	if sums["opus"] == nil || sums["haiku"] == nil || sums["gpt"] != nil {
		t.Fatalf("summary models = %v, want opus+haiku only", sums)
	}
	var curOpus usage
	if err := pool.QueryRow(ctx, `SELECT SUM(tu.input_tokens), SUM(tu.output_tokens), SUM(tu.cache_read_tokens), SUM(tu.cache_write_tokens)
		FROM task_usage tu WHERE tu.provider = 'claude' AND tu.model = 'opus' AND tu.created_at < $1
		AND tu.task_id IN (SELECT id FROM agent_task_queue WHERE session_id IS NOT NULL)`, cutoff).
		Scan(&curOpus.Input, &curOpus.Output, &curOpus.CacheRead, &curOpus.CacheWrite); err != nil {
		t.Fatal(err)
	}
	if sums["opus"].Before != curOpus || sums["opus"].After != curOpus {
		t.Fatalf("second dry-run before/after = %+v / %+v, want both %+v", sums["opus"].Before, sums["opus"].After, curOpus)
	}
}

func seedAgent(t *testing.T, ctx context.Context, pool *pgxpool.Pool) (string, string) {
	t.Helper()
	var wsID, runtimeID, agentID string
	if err := pool.QueryRow(ctx, `INSERT INTO workspace (name, slug) VALUES ('fix test', 'fix-test') RETURNING id`).Scan(&wsID); err != nil {
		t.Fatalf("seed workspace: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO agent_runtime (workspace_id, daemon_id, name, runtime_mode, provider, status, device_info, metadata, last_seen_at)
		VALUES ($1, NULL, 'fix runtime', 'cloud', 'claude', 'online', '{}'::jsonb, '{}'::jsonb, now()) RETURNING id`, wsID).Scan(&runtimeID); err != nil {
		t.Fatalf("seed runtime: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO agent (workspace_id, name, description, runtime_mode, runtime_config, runtime_id, visibility, max_concurrent_tasks)
		VALUES ($1, 'fix agent', '', 'cloud', '{}'::jsonb, $2, 'workspace', 1) RETURNING id`, wsID, runtimeID).Scan(&agentID); err != nil {
		t.Fatalf("seed agent: %v", err)
	}
	return agentID, runtimeID
}

func seedUsage(t *testing.T, ctx context.Context, pool *pgxpool.Pool, agentID, runtimeID, session, provider, model string, v usage, at time.Time) string {
	t.Helper()
	var taskID, id string
	if err := pool.QueryRow(ctx, `INSERT INTO agent_task_queue (agent_id, runtime_id, session_id) VALUES ($1, $2, NULLIF($3, '')) RETURNING id`,
		agentID, runtimeID, session).Scan(&taskID); err != nil {
		t.Fatalf("seed task: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO task_usage (task_id, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
		taskID, provider, model, v.Input, v.Output, v.CacheRead, v.CacheWrite, at).Scan(&id); err != nil {
		t.Fatalf("seed usage: %v", err)
	}
	return id
}

func testResolveMigrationsDir() (string, error) {
	_, here, _, ok := runtime.Caller(0)
	if !ok {
		return "", fmt.Errorf("runtime.Caller(0) failed")
	}
	dir := filepath.Join(filepath.Dir(here), "..", "..", "migrations")
	dir = filepath.Clean(dir)
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return "", fmt.Errorf("migrations dir not at %s", dir)
	}
	return dir, nil
}

func testDatabaseReachable(ctx context.Context, url string) bool {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return false
	}
	defer pool.Close()
	return pool.Ping(ctx) == nil
}

func testCreateDatabase(ctx context.Context, adminURL, name string) error {
	conn, err := pgx.Connect(ctx, adminURL)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, fmt.Sprintf(`CREATE DATABASE %q`, name)); err != nil {
		return err
	}
	return nil
}

func testDropDatabase(ctx context.Context, adminURL, name string) error {
	conn, err := pgx.Connect(ctx, adminURL)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, fmt.Sprintf(`DROP DATABASE IF EXISTS %q WITH (FORCE)`, name)); err != nil {
		return err
	}
	return nil
}

func testReplaceDatabase(url, name string) string {
	idx := strings.LastIndex(url, "/")
	if idx < 0 {
		return url
	}
	rest := url[idx+1:]
	q := strings.Index(rest, "?")
	if q < 0 {
		return url[:idx+1] + name
	}
	return url[:idx+1] + name + rest[q:]
}

func testApplyMigrationsUpTo(ctx context.Context, pool *pgxpool.Pool, lastVersion string) error {
	dir, err := testResolveMigrationsDir()
	if err != nil {
		return err
	}
	files, err := filepath.Glob(filepath.Join(dir, "*.up.sql"))
	if err != nil {
		return err
	}
	sort.Strings(files)

	if _, err := pool.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version TEXT PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
		)
	`); err != nil {
		return err
	}

	for _, f := range files {
		v := migrations.ExtractVersion(f)
		sql, err := os.ReadFile(f)
		if err != nil {
			return err
		}
		if _, err := pool.Exec(ctx, string(sql)); err != nil {
			return fmt.Errorf("apply %s: %w", v, err)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING`,
			v); err != nil {
			return err
		}
		if v == lastVersion {
			return nil
		}
	}
	return fmt.Errorf("migration %q not found", lastVersion)
}
