import type { RailSpaceId } from "@multica/core/paths";

/**
 * Matas hides these upstream v0.14 surfaces before rollout (MATA-473) without
 * deleting the upstream code, so the next upstream upgrade merges cleanly.
 * Flip a value here to bring one back.
 */

/** Rail spaces that are not switched on (Docs: decision 10 in MATA-419). */
export const HIDDEN_RAIL_SPACES: ReadonlySet<RailSpaceId> = new Set(["docs"]);

/** What's new highlights that point at a hidden feature. */
export const HIDDEN_WHATS_NEW_HIGHLIGHT_IDS: ReadonlySet<string> = new Set(["workspace-docs"]);

/** The «How did you hear about Multica?» prompt (`SourceBackfillModal`). */
export const SOURCE_BACKFILL_ENABLED = false;
