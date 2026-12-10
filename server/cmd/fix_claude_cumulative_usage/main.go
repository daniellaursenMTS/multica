// Fix_claude_cumulative_usage corrects historical Claude task_usage rows
// written by a daemon that stored the resumed session's running total for
// every run instead of the run's own usage (MATA-480, fixed upstream in
// MUL-7646 / v0.14).
//
// This is a hosted-data repair tool, not a general migration:
//   - dry-run is the default (--dry-run says so explicitly); pass --execute to
//     mutate data. --dry-run together with --execute is refused
//   - only provider='claude' rows created before --cutoff are touched;
//     --cutoff must be the time the daemon started running v0.14
//   - per (session_id, model), ordered by created_at: new value = the row's
//     total minus its baseline. The baseline is the largest earlier row (by
//     sum of the four fields) that the row is not below in any field. An
//     interrupted run has no result message and stores a small per-run number;
//     it must not become the baseline for the next run. With no such earlier
//     row (the session started over) the row keeps its numbers, the same
//     per-field rule as upstream's subtractClaudeUsage
//   - rows without a session are kept
//   - original values go to task_usage_cumulative_fix_backup before the
//     update; rows already in the backup are skipped, so a re-run changes
//     nothing. Baselines always come from the original values; the dry-run
//     "before" sums are what task_usage holds now
//   - the hourly rollup is rebuilt explicitly from the updated_at window
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"sort"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/logger"
)

const (
	rollupAdvisoryLockID = 4246
	backupTable          = "task_usage_cumulative_fix_backup"
)

type usage struct {
	Input, Output, CacheRead, CacheWrite int64
}

// row is one task_usage row with its original (pre-fix) values.
type row struct {
	ID        string
	SessionID string
	Model     string
	Orig      usage // value before any fix (from the backup if present)
	Cur       usage // value in task_usage now
	InBackup  bool
}

type fix struct {
	ID        string
	Model     string
	Orig, New usage
}

type modelSum struct {
	Rows          int64
	Before, After usage
}

func main() {
	logger.Init()
	if err := run(); err != nil {
		slog.Error("claude cumulative usage fix failed", "error", err)
		os.Exit(1)
	}
}

func run() error {
	var cutoffRaw string
	var execute, dryRun, rebuildRollup bool
	flag.StringVar(&cutoffRaw, "cutoff", "", "required RFC3339 time the daemon started running v0.14; rows created at or after it are not touched")
	flag.BoolVar(&execute, "execute", false, "mutate task_usage rows; without this flag the command only prints a dry-run summary")
	flag.BoolVar(&dryRun, "dry-run", false, "only print the before/after summary (this is the default)")
	flag.BoolVar(&rebuildRollup, "rebuild-rollup", true, "after --execute, call rollup_task_usage_hourly_window for the update window")
	flag.Parse()

	if err := checkMode(dryRun, execute); err != nil {
		return err
	}
	cutoff, err := parseCutoff(cutoffRaw, time.Now().UTC())
	if err != nil {
		return err
	}
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		return fmt.Errorf("DATABASE_URL is required (no default: this tool never guesses a database)")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		return fmt.Errorf("connect to database: %w", err)
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		return fmt.Errorf("ping database: %w", err)
	}

	rows, err := loadRows(ctx, pool, cutoff)
	if err != nil {
		return err
	}
	fixes := computeFixes(rows)
	printSummary(os.Stdout, cutoff, execute, summarize(rows, fixes), int64(len(rows)), int64(len(fixes)))
	if len(fixes) == 0 {
		slog.Info("no rows need fixing")
		return nil
	}
	if !execute {
		slog.Info("dry-run complete; review the summary, then re-run with --execute to apply the fix")
		return nil
	}

	lockConn, err := pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("acquire advisory-lock connection: %w", err)
	}
	defer lockConn.Release()
	if _, err := lockConn.Exec(ctx, `SELECT pg_advisory_lock($1)`, rollupAdvisoryLockID); err != nil {
		return fmt.Errorf("acquire advisory lock %d: %w", rollupAdvisoryLockID, err)
	}
	defer func() {
		_, _ = lockConn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, rollupAdvisoryLockID)
	}()

	startedAt, err := databaseClock(ctx, pool)
	if err != nil {
		return err
	}
	if err := applyFixes(ctx, pool, fixes); err != nil {
		return err
	}
	slog.Info("task_usage rows fixed", "rows", len(fixes), "backup_table", backupTable)
	if !rebuildRollup {
		return nil
	}
	finishedAt, err := databaseClock(ctx, pool)
	if err != nil {
		return err
	}
	touched, err := rebuildHourlyRollup(ctx, pool, startedAt, finishedAt)
	if err != nil {
		return err
	}
	slog.Info("hourly rollup rebuilt", "rows_touched", touched)
	return nil
}

// rebuildHourlyRollup recomputes the hourly buckets for rows updated between
// startedAt and finishedAt (fixed rows get updated_at = now()).
func rebuildHourlyRollup(ctx context.Context, pool *pgxpool.Pool, startedAt, finishedAt time.Time) (int64, error) {
	from, to := startedAt.Add(-time.Second), finishedAt.Add(time.Second)
	var touched int64
	if err := pool.QueryRow(ctx,
		`SELECT rollup_task_usage_hourly_window($1::timestamptz, $2::timestamptz)`, from, to,
	).Scan(&touched); err != nil {
		return 0, fmt.Errorf("rebuild hourly rollup for %s..%s: %w", from.Format(time.RFC3339), to.Format(time.RFC3339), err)
	}
	return touched, nil
}

func checkMode(dryRun, execute bool) error {
	if dryRun && execute {
		return fmt.Errorf("--dry-run and --execute cannot be combined")
	}
	return nil
}

func parseCutoff(raw string, now time.Time) (time.Time, error) {
	if raw == "" {
		return time.Time{}, fmt.Errorf("--cutoff is required; use the time the daemon started running v0.14")
	}
	cutoff, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, fmt.Errorf("parse --cutoff as RFC3339: %w", err)
	}
	if !cutoff.Before(now) {
		return time.Time{}, fmt.Errorf("--cutoff must be before now")
	}
	return cutoff.UTC(), nil
}

func lessThan(a, b usage) bool {
	return a.Input < b.Input || a.Output < b.Output || a.CacheRead < b.CacheRead || a.CacheWrite < b.CacheWrite
}

// computeFixes expects rows ordered by (session, model, created_at, id) and
// returns the rows whose values change.
func computeFixes(rows []row) []fix {
	var fixes []fix
	var earlier []usage
	var prevSession, prevModel string
	for i, r := range rows {
		if i > 0 && (r.SessionID != prevSession || r.Model != prevModel) {
			earlier = earlier[:0]
		}
		if !r.InBackup {
			var base *usage
			for j := range earlier {
				e := earlier[j]
				if !lessThan(r.Orig, e) && (base == nil || total(e) > total(*base)) {
					base = &e
				}
			}
			if base != nil {
				next := sub(r.Orig, *base)
				if next != r.Orig {
					fixes = append(fixes, fix{ID: r.ID, Model: r.Model, Orig: r.Orig, New: next})
				}
			}
		}
		earlier = append(earlier, r.Orig)
		prevSession, prevModel = r.SessionID, r.Model
	}
	return fixes
}

func total(u usage) int64 { return u.Input + u.Output + u.CacheRead + u.CacheWrite }

func summarize(rows []row, fixes []fix) map[string]*modelSum {
	sums := map[string]*modelSum{}
	get := func(m string) *modelSum {
		if sums[m] == nil {
			sums[m] = &modelSum{}
		}
		return sums[m]
	}
	for _, r := range rows {
		s := get(r.Model)
		s.Rows++
		s.Before = add(s.Before, r.Cur)
		s.After = add(s.After, r.Cur)
	}
	for _, f := range fixes {
		s := get(f.Model)
		s.After = add(sub(s.After, f.Orig), f.New) // fixed rows are not in the backup, so Cur == Orig
	}
	return sums
}

func add(a, b usage) usage {
	return usage{a.Input + b.Input, a.Output + b.Output, a.CacheRead + b.CacheRead, a.CacheWrite + b.CacheWrite}
}

func sub(a, b usage) usage {
	return usage{a.Input - b.Input, a.Output - b.Output, a.CacheRead - b.CacheRead, a.CacheWrite - b.CacheWrite}
}

func printSummary(w *os.File, cutoff time.Time, execute bool, sums map[string]*modelSum, rows, fixes int64) {
	fmt.Fprintf(w, "claude cumulative usage fix: execute=%v cutoff=%s session rows=%d rows to change=%d\n",
		execute, cutoff.Format(time.RFC3339), rows, fixes)
	models := make([]string, 0, len(sums))
	for m := range sums {
		models = append(models, m)
	}
	sort.Strings(models)
	for _, m := range models {
		s := sums[m]
		fmt.Fprintf(w, "model=%s rows=%d\n", m, s.Rows)
		fmt.Fprintf(w, "  before input=%d output=%d cache_read=%d cache_write=%d\n", s.Before.Input, s.Before.Output, s.Before.CacheRead, s.Before.CacheWrite)
		fmt.Fprintf(w, "  after  input=%d output=%d cache_read=%d cache_write=%d\n", s.After.Input, s.After.Output, s.After.CacheRead, s.After.CacheWrite)
	}
}

func backupExists(ctx context.Context, pool *pgxpool.Pool) (bool, error) {
	var ok bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, backupTable).Scan(&ok); err != nil {
		return false, fmt.Errorf("check backup table: %w", err)
	}
	return ok, nil
}

// loadRows returns Claude rows with a session created before cutoff, using the
// backed-up original values where a row was already fixed by an earlier run.
func loadRows(ctx context.Context, pool *pgxpool.Pool, cutoff time.Time) ([]row, error) {
	exists, err := backupExists(ctx, pool)
	if err != nil {
		return nil, err
	}
	join := `LEFT JOIN (SELECT NULL::uuid AS task_usage_id, 0::bigint AS input_tokens, 0::bigint AS output_tokens,
        0::bigint AS cache_read_tokens, 0::bigint AS cache_write_tokens WHERE false) b ON false`
	if exists {
		join = `LEFT JOIN ` + backupTable + ` b ON b.task_usage_id = tu.id`
	}
	query := `
SELECT tu.id::text, atq.session_id, tu.model,
       tu.input_tokens, tu.output_tokens, tu.cache_read_tokens, tu.cache_write_tokens,
       COALESCE(b.input_tokens, tu.input_tokens), COALESCE(b.output_tokens, tu.output_tokens),
       COALESCE(b.cache_read_tokens, tu.cache_read_tokens), COALESCE(b.cache_write_tokens, tu.cache_write_tokens),
       b.task_usage_id IS NOT NULL
  FROM task_usage tu
  JOIN agent_task_queue atq ON atq.id = tu.task_id
  ` + join + `
 WHERE tu.provider = 'claude'
   AND tu.created_at < $1
   AND atq.session_id IS NOT NULL AND atq.session_id <> ''
 ORDER BY atq.session_id, tu.model, tu.created_at, tu.id`
	pgRows, err := pool.Query(ctx, query, cutoff)
	if err != nil {
		return nil, fmt.Errorf("load task_usage rows: %w", err)
	}
	defer pgRows.Close()
	var out []row
	for pgRows.Next() {
		var r row
		if err := pgRows.Scan(&r.ID, &r.SessionID, &r.Model, &r.Cur.Input, &r.Cur.Output, &r.Cur.CacheRead, &r.Cur.CacheWrite, &r.Orig.Input, &r.Orig.Output, &r.Orig.CacheRead, &r.Orig.CacheWrite, &r.InBackup); err != nil {
			return nil, fmt.Errorf("scan task_usage row: %w", err)
		}
		out = append(out, r)
	}
	return out, pgRows.Err()
}

// applyFixes backs up and updates all changed rows in one transaction.
func applyFixes(ctx context.Context, pool *pgxpool.Pool, fixes []fix) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin: %w", err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
CREATE TABLE IF NOT EXISTS `+backupTable+` (
    task_usage_id      UUID PRIMARY KEY,
    input_tokens       BIGINT NOT NULL,
    output_tokens      BIGINT NOT NULL,
    cache_read_tokens  BIGINT NOT NULL,
    cache_write_tokens BIGINT NOT NULL,
    backed_up_at       TIMESTAMPTZ NOT NULL DEFAULT now()
)`); err != nil {
		return fmt.Errorf("create backup table: %w", err)
	}
	batch := &pgx.Batch{}
	for _, f := range fixes {
		batch.Queue(`INSERT INTO `+backupTable+` (task_usage_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
SELECT id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens FROM task_usage WHERE id = $1::uuid
ON CONFLICT (task_usage_id) DO NOTHING`, f.ID)
	}
	for _, f := range fixes {
		batch.Queue(`UPDATE task_usage SET input_tokens = $2, output_tokens = $3, cache_read_tokens = $4, cache_write_tokens = $5, updated_at = now()
WHERE id = $1::uuid`, f.ID, f.New.Input, f.New.Output, f.New.CacheRead, f.New.CacheWrite)
	}
	br := tx.SendBatch(ctx, batch)
	for i := 0; i < 2*len(fixes); i++ {
		if _, err := br.Exec(); err != nil {
			br.Close()
			return fmt.Errorf("apply fix statement %d: %w", i, err)
		}
	}
	if err := br.Close(); err != nil {
		return fmt.Errorf("close batch: %w", err)
	}
	return tx.Commit(ctx)
}

func databaseClock(ctx context.Context, pool *pgxpool.Pool) (time.Time, error) {
	var ts time.Time
	if err := pool.QueryRow(ctx, `SELECT clock_timestamp()`).Scan(&ts); err != nil {
		return time.Time{}, fmt.Errorf("read database clock: %w", err)
	}
	return ts.UTC(), nil
}
