import type { RunId } from "@t3tools/contracts";

type FeedRow = { readonly type: string; readonly runId?: RunId | null };

/** With "Expand all work" on: the groups on screen that are still shut and were not shut by hand. */
export const runFoldsToOpen = (
  rows: ReadonlyArray<FeedRow>,
  expanded: ReadonlySet<RunId>,
  closedByHand: ReadonlySet<RunId>,
): ReadonlyArray<RunId> =>
  rows.flatMap((row) =>
    row.type === "run-fold" &&
    row.runId != null &&
    !expanded.has(row.runId) &&
    !closedByHand.has(row.runId)
      ? [row.runId]
      : [],
  );
