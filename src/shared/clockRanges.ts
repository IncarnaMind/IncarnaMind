import * as Y from "yjs";

export interface ClockSpan {
  from: number;
  to: number;
}

export type ClockRangeMap = Map<number, ClockSpan[]>;

/** Inserts `[from, to)` into `ranges`, keeping each client's spans sorted and merged. */
export function addClockRange(
  ranges: ClockRangeMap,
  client: number,
  from: number,
  to: number,
): void {
  if (from >= to) return;
  const list = ranges.get(client);
  if (!list) {
    ranges.set(client, [{ from, to }]);
    return;
  }
  const last = list.at(-1);
  if (last && from >= last.from) {
    if (from <= last.to) last.to = Math.max(last.to, to);
    else list.push({ from, to });
    return;
  }
  const merged: ClockSpan[] = [];
  let lo = from;
  let hi = to;
  let placed = false;
  for (const span of list) {
    if (span.to < lo) {
      merged.push(span);
    } else if (span.from > hi) {
      if (!placed) {
        merged.push({ from: lo, to: hi });
        placed = true;
      }
      merged.push(span);
    } else {
      lo = Math.min(lo, span.from);
      hi = Math.max(hi, span.to);
    }
  }
  if (!placed) merged.push({ from: lo, to: hi });
  ranges.set(client, merged);
}

/** Splits `[from, to)` into sub-spans inside `ranges` (`hits`) and outside (`rest`). */
export function splitClockRange(
  ranges: ClockRangeMap | undefined,
  client: number,
  from: number,
  to: number,
): { hits: ClockSpan[]; rest: ClockSpan[] } {
  const list = ranges?.get(client);
  if (!list || list.length === 0) return { hits: [], rest: [{ from, to }] };
  const hits: ClockSpan[] = [];
  let rest: ClockSpan[] = [{ from, to }];
  for (const cut of list) {
    const a = Math.max(from, cut.from);
    const b = Math.min(to, cut.to);
    if (a >= b) continue;
    hits.push({ from: a, to: b });
    rest = rest.flatMap((p) =>
      b <= p.from || a >= p.to
        ? [p]
        : [
            ...(a > p.from ? [{ from: p.from, to: a }] : []),
            ...(b < p.to ? [{ from: b, to: p.to }] : []),
          ],
    );
  }
  return { hits, rest };
}

/** Follows Yjs `.redone` links without revisiting spans so ranges stay bounded across cycles. */
export function expandRedoneRanges(doc: Y.Doc, ranges: ClockRangeMap): ClockRangeMap {
  const expanded: ClockRangeMap = new Map();
  const follow = (client: number, from: number, to: number) => {
    const { rest } = splitClockRange(expanded, client, from, to);
    for (const part of rest) {
      addClockRange(expanded, client, part.from, part.to);
      for (let clock = part.from; clock < part.to; ) {
        const struct = Y.getItem(doc.store, Y.createID(client, clock));
        if (!(struct instanceof Y.Item)) break;
        const len = Math.min(struct.id.clock + struct.length, part.to) - clock;
        if (struct.redone !== null) {
          const nextFrom = struct.redone.clock + (clock - struct.id.clock);
          follow(struct.redone.client, nextFrom, nextFrom + len);
        }
        clock += Math.max(1, len);
      }
    }
  };
  for (const [client, list] of ranges) {
    for (const span of list) follow(client, span.from, span.to);
  }
  return expanded;
}
