import type { Say } from "../noteWritePlace";
import { paragraphStretches } from "./changeParse";
import type { ChangeCounts } from "./noteTypes";

export function removedStillShown(
  written: {
    now: { paragraphs: readonly { name: string; blockId: string }[] };
    removedIds: ReadonlySet<string>;
    readBefore: readonly { name: string; blockId: string }[];
    takenOut: { tables: readonly { name: string }[] };
  },
  t: Say,
): string | undefined {
  const reported = new Set(written.takenOut.tables.map((table) => table.name));
  const tableIds = new Set(
    written.readBefore.filter((p) => reported.has(p.name)).map((p) => p.blockId),
  );
  const names = written.now.paragraphs
    .filter((p) => written.removedIds.has(p.blockId) && !tableIds.has(p.blockId))
    .map((p) => p.name);
  return names.length === 0
    ? undefined
    : t(
        names.length === 1
          ? "agents.propose.removedShown.one"
          : "agents.propose.removedShown.other",
        {
          names: paragraphStretches(names, t).text,
        },
      );
}

export function countsMoved(before: ChangeCounts, after: ChangeCounts): ChangeCounts {
  return {
    changed: after.changed - before.changed,
    added: after.added - before.added,
    removed: after.removed - before.removed,
    tables: after.tables - before.tables,
    tablesRemoved: after.tablesRemoved - before.tablesRemoved,
  };
}

export function countsByRequest(pending: readonly { request: string }[]) {
  const counts = new Map<string, number>();
  for (const each of pending) counts.set(each.request, (counts.get(each.request) ?? 0) + 1);
  return [...counts.entries()].map(([request, count]) => ({ request, count }));
}
