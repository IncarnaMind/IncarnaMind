/**
 * Records rolled-back staged Proposal metadata in a dedicated map beside a Mind's Blocks
 * (`MIND_ROLLED_BACK_STAGED_FIELD`) so open editors can prune rolled-back AI items from
 * `Y.UndoManager` stacks and drop emptied AI-shell blocks on Undo (#4392).
 * Stored beside the Blocks (ADR-0003): older versions keep it untouched, so no schema raise.
 */
import type * as Y from "yjs";
import type { StagedClockRanges } from "./proposalRollbackText";

export const MIND_ROLLED_BACK_STAGED_FIELD = "rolledBackStaged";

export interface ClockInterval {
  readonly from: number;
  readonly to: number;
}

export interface RolledBackStagedInfo {
  readonly requests: ReadonlySet<string>;
  readonly ranges: ReadonlyMap<number, readonly ClockInterval[]>;
  readonly shellIds: ReadonlySet<string>;
  readonly shellItemKeys: ReadonlySet<string>;
}

/** Stable string key for a Yjs `Item` id `(client, clock)`. */
export const shellItemKey = (client: number, clock: number): string => `${client}:${clock}`;

/** Records one staged rollback's requests, clock ranges, and kept AI-shell blocks on `doc`. */
export function recordRolledBackStaged(
  doc: Y.Doc,
  input: {
    readonly requests: Iterable<string>;
    readonly staged: StagedClockRanges;
    readonly shellIds: Iterable<string>;
    readonly shellItemKeys: Iterable<string>;
  },
): void {
  const requests = [...new Set(input.requests)].filter((r) => r !== "");
  const ranges: [number, number, number][] = [];
  for (const [client, { from, to }] of input.staged) {
    if (to > from) ranges.push([client, from, to]);
  }
  const shellIds = [...new Set(input.shellIds)].filter((id) => id !== "");
  const shellItemKeys = [...new Set(input.shellItemKeys)].filter((k) => k !== "");
  if (
    requests.length === 0 &&
    ranges.length === 0 &&
    shellIds.length === 0 &&
    shellItemKeys.length === 0
  ) {
    return;
  }
  doc.getMap<unknown>(MIND_ROLLED_BACK_STAGED_FIELD).set(globalThis.crypto.randomUUID(), {
    requests,
    ranges,
    shellIds,
    shellItemKeys,
  });
}

function addStringList(target: Set<string>, value: unknown): void {
  if (!Array.isArray(value)) return;
  for (const entry of value) {
    if (typeof entry === "string" && entry !== "") target.add(entry);
  }
}

/** Reads every recorded staged rollback on `doc` into merged lookup sets and clock intervals. */
export function readRolledBackStaged(doc: Y.Doc): RolledBackStagedInfo {
  const requests = new Set<string>();
  const ranges = new Map<number, ClockInterval[]>();
  const shellIds = new Set<string>();
  const shellItemKeys = new Set<string>();
  const map = doc.getMap<unknown>(MIND_ROLLED_BACK_STAGED_FIELD);
  map.forEach((value) => {
    if (typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    addStringList(requests, record.requests);
    addStringList(shellIds, record.shellIds);
    addStringList(shellItemKeys, record.shellItemKeys);
    if (!Array.isArray(record.ranges)) return;
    for (const triple of record.ranges) {
      if (!Array.isArray(triple) || triple.length < 3) continue;
      const [client, from, to] = triple;
      if (
        typeof client !== "number" ||
        typeof from !== "number" ||
        typeof to !== "number" ||
        to <= from
      ) {
        continue;
      }
      const list = ranges.get(client) ?? [];
      list.push({ from, to });
      ranges.set(client, list);
    }
  });
  return { requests, ranges, shellIds, shellItemKeys };
}

/** Whether a Yjs `Item` was created inside any rolled-back staging clock interval. */
export function isInRolledBackRanges(
  item: Y.Item | null,
  ranges: ReadonlyMap<number, readonly ClockInterval[]>,
): boolean {
  if (!item) return false;
  const list = ranges.get(item.id.client);
  if (!list) return false;
  const { clock } = item.id;
  return list.some((range) => clock >= range.from && clock < range.to);
}
