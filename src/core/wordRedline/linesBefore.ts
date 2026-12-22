import type { NodeJSON } from "../../shared/blockJson";
import { pairsOf, segmentsOf } from "./diffAlign";
import { plainLine } from "./lines";

interface Aligned {
  /** For each line of the later text, the earlier one it is, or was changed from; null for one added. */
  of: (number | null)[];
  same: boolean[];
  /** The earlier lines that went, each before a line of the later text. */
  gone: { line: number; before: number }[];
}

/** Two texts' lines side by side, compared as they read plainly. */
function aligned(earlier: readonly string[], later: readonly string[]): Aligned {
  const places = new Map<NodeJSON, number>();
  const nodes = (lines: readonly string[]) =>
    lines.map((line, at): NodeJSON => {
      const text = plainLine(line);
      const node = { type: "paragraph", ...(text && { content: [{ type: "text", text }] }) };
      places.set(node, at);
      return node;
    });
  const place = (node: NodeJSON | undefined) => (node && places.get(node)) ?? 0;
  const result: Aligned = { of: [], same: [], gone: [] };
  const add = (of: number | null, same: boolean) => {
    result.of.push(of);
    result.same.push(same);
  };
  for (const segment of segmentsOf(nodes(earlier), nodes(later))) {
    if (segment.kind === "equal") {
      for (const node of segment.before) add(place(node), true);
      continue;
    }
    const { removed, added } = segment;
    let old = 0;
    let now = 0;
    const alone = (oldTo: number, newTo: number) => {
      for (; old < oldTo; old++) {
        result.gone.push({ line: place(removed[old]), before: result.of.length });
      }
      for (; now < newTo; now++) add(null, false);
    };
    for (const [left, right] of pairsOf(removed, added)) {
      alone(left, right);
      const [was, is] = [place(removed[old++]), place(added[now++])];
      add(was, plainLine(earlier[was] ?? "") === plainLine(later[is] ?? ""));
    }
    alone(removed.length, added.length);
  }
  return result;
}

export interface LinesBefore {
  /** Draft 1's words at each line of the Note: the line itself where it says the same, null where it is new. */
  was: (string | null)[];
  /** Draft 1's lines that went, by the line of the Note they stood before. */
  gone: Map<number, string[]>;
}

/**
 * What draft 1 said at each line of a Note of draft 2. The two drafts' stored text is compared,
 * and what it says is then found in the Note: a line the two readings of draft 2's file give
 * apart (a merged cell's words, a field's) is so never taken for a change.
 */
export function linesBefore(
  earlier: readonly string[],
  current: readonly string[],
  shown: readonly string[],
): LinesBefore {
  const text = aligned(earlier, current);
  const note = aligned(current, shown);
  const was = shown.map((line, at) => {
    const read = note.of[at] ?? null;
    if (read === null || text.same[read]) return line;
    const old = text.of[read] ?? null;
    return old === null ? null : (earlier[old] ?? null);
  });
  const went = [
    ...text.gone,
    ...note.gone.flatMap(({ line }) => {
      const old = text.same[line] ? null : (text.of[line] ?? null);
      return old === null ? [] : [{ line: old, before: line }];
    }),
  ].sort((a, b) => a.before - b.before || a.line - b.line);
  const gone = new Map<number, string[]>();
  for (const { line, before } of went) {
    const next = note.of.findIndex((read) => read !== null && read >= before);
    const at = next < 0 ? shown.length : next;
    gone.set(at, [...(gone.get(at) ?? []), earlier[line] ?? ""]);
  }
  return { was, gone };
}
