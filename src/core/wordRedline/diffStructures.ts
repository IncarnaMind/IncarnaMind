import type { NodeJSON } from "../../shared/blockJson";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { diffSteps } from "../proposals/diff";
import { type ChangeTracker, markSubtreeInline } from "./diffInline";

export interface StructureDiffHelpers {
  blockTextDeep(node: NodeJSON): string;
  tokenSet(node: NodeJSON): Set<string>;
  diceSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number;
  diffBlockSequences(
    left: readonly NodeJSON[],
    right: readonly NodeJSON[],
    tracker: ChangeTracker,
    inCell: boolean,
  ): NodeJSON[];
}

const PAIR_MIN_SIMILARITY = 0.25;

function pairListItems(
  removed: readonly NodeJSON[],
  added: readonly NodeJSON[],
  helpers: StructureDiffHelpers,
): [number, number][] {
  if (removed.length === 1 && added.length === 1) return [[0, 0]];
  const lTokens = removed.map(helpers.tokenSet);
  const rTokens = added.map(helpers.tokenSet);
  const pairs: [number, number][] = [];
  let minR = 0;
  for (let li = 0; li < removed.length; li++) {
    let bestR = -1;
    let bestScore = PAIR_MIN_SIMILARITY;
    for (let ri = minR; ri < added.length; ri++) {
      const score = helpers.diceSimilarity(lTokens[li] as Set<string>, rTokens[ri] as Set<string>);
      if (score >= bestScore && (bestR < 0 || score > bestScore)) {
        bestScore = score;
        bestR = ri;
      }
    }
    if (bestR >= 0) {
      pairs.push([li, bestR]);
      minR = bestR + 1;
    }
  }
  return pairs;
}

export function diffList(
  left: NodeJSON,
  right: NodeJSON,
  tracker: ChangeTracker,
  helpers: StructureDiffHelpers,
): NodeJSON {
  const lItems = left.content ?? [];
  const rItems = right.content ?? [];
  const steps = diffSteps(lItems.map(helpers.blockTextDeep), rItems.map(helpers.blockTextDeep));
  const out: NodeJSON[] = [];
  let removed: NodeJSON[] = [];
  let added: NodeJSON[] = [];
  let hasKeptOrPaired = false;

  const markItem = (item: NodeJSON, kind: "insert" | "delete"): NodeJSON => {
    const text = helpers.blockTextDeep(item);
    if (text.trim() === "") return item;
    const ref = tracker.next(kind === "delete" ? text : "");
    return {
      ...item,
      attrs: { ...(item.attrs ?? {}), [PROPOSAL_ATTRIBUTE]: { ...ref, kind } },
    };
  };

  const settle = () => {
    const pairs = pairListItems(removed, added, helpers);
    let li = 0;
    let ri = 0;
    for (const [lIdx, rIdx] of pairs) {
      while (li < lIdx) out.push(markItem(removed[li++] as NodeJSON, "delete"));
      while (ri < rIdx) out.push(markItem(added[ri++] as NodeJSON, "insert"));
      const lItem = removed[li++] as NodeJSON;
      const rItem = added[ri++] as NodeJSON;
      hasKeptOrPaired = true;
      out.push({
        ...rItem,
        content: helpers.diffBlockSequences(
          lItem.content ?? [],
          rItem.content ?? [],
          tracker,
          true,
        ),
      });
    }
    while (li < removed.length) out.push(markItem(removed[li++] as NodeJSON, "delete"));
    while (ri < added.length) out.push(markItem(added[ri++] as NodeJSON, "insert"));
    removed = [];
    added = [];
  };

  let x = 0;
  let y = 0;
  for (const step of steps) {
    if (step === "delete") {
      const item = lItems[x++];
      if (item) removed.push(item);
    } else if (step === "insert") {
      const item = rItems[y++];
      if (item) added.push(item);
    } else {
      settle();
      x++;
      const item = rItems[y++];
      if (item) {
        hasKeptOrPaired = true;
        out.push(item);
      }
    }
  }
  settle();

  if (!hasKeptOrPaired) {
    // Accepting/rejecting every listItem block attribute could leave an empty list: keep inline marks instead.
    const safe = out.map((item) => {
      const prop = item.attrs?.[PROPOSAL_ATTRIBUTE] as
        | { id: string; request: string; target: string; kind: "insert" | "delete" }
        | undefined;
      if (!prop) return item;
      const attrs = { ...item.attrs };
      delete attrs[PROPOSAL_ATTRIBUTE];
      const cleaned: NodeJSON = { ...item, ...(Object.keys(attrs).length > 0 ? { attrs } : {}) };
      if (Object.keys(attrs).length === 0) delete cleaned.attrs;
      return markSubtreeInline(cleaned, prop.kind, {
        id: prop.id,
        request: prop.request,
        target: prop.target,
      });
    });
    return { ...right, content: safe };
  }
  return { ...right, content: out };
}

export function diffTable(
  left: NodeJSON,
  right: NodeJSON,
  tracker: ChangeTracker,
  helpers: StructureDiffHelpers,
): NodeJSON {
  const lRows = left.content ?? [];
  const rRows = right.content ?? [];
  const steps = diffSteps(lRows.map(helpers.blockTextDeep), rRows.map(helpers.blockTextDeep));
  const out: NodeJSON[] = [];
  let removed: NodeJSON[] = [];
  let added: NodeJSON[] = [];

  const markRow = (row: NodeJSON, kind: "insert" | "delete"): NodeJSON => {
    const text = helpers.blockTextDeep(row);
    if (text.trim() === "") return row;
    const ref = tracker.next(kind === "delete" ? text : "");
    return markSubtreeInline(row, kind, ref);
  };

  const diffRow = (lRow: NodeJSON, rRow: NodeJSON): NodeJSON => {
    const lCells = lRow.content ?? [];
    const rCells = rRow.content ?? [];
    const count = Math.max(lCells.length, rCells.length);
    const cells: NodeJSON[] = [];
    for (let c = 0; c < count; c++) {
      const lCell = lCells[c];
      const rCell = rCells[c];
      if (lCell && rCell) {
        if (helpers.blockTextDeep(lCell) === helpers.blockTextDeep(rCell)) {
          cells.push(rCell);
        } else {
          cells.push({
            ...rCell,
            content: helpers.diffBlockSequences(
              lCell.content ?? [],
              rCell.content ?? [],
              tracker,
              true,
            ),
          });
        }
      } else if (rCell) {
        const text = helpers.blockTextDeep(rCell);
        if (text.trim() === "") cells.push(rCell);
        else cells.push(markSubtreeInline(rCell, "insert", tracker.next("")));
      } else if (lCell) {
        const text = helpers.blockTextDeep(lCell);
        if (text.trim() === "") cells.push(lCell);
        else cells.push(markSubtreeInline(lCell, "delete", tracker.next(text)));
      }
    }
    return { ...rRow, content: cells };
  };

  const settle = () => {
    const paired = Math.min(removed.length, added.length);
    for (let i = 0; i < paired; i++) {
      out.push(diffRow(removed[i] as NodeJSON, added[i] as NodeJSON));
    }
    for (const row of removed.slice(paired)) out.push(markRow(row, "delete"));
    for (const row of added.slice(paired)) out.push(markRow(row, "insert"));
    removed = [];
    added = [];
  };

  let x = 0;
  let y = 0;
  for (const step of steps) {
    if (step === "delete") {
      const row = lRows[x++];
      if (row) removed.push(row);
    } else if (step === "insert") {
      const row = rRows[y++];
      if (row) added.push(row);
    } else {
      settle();
      x++;
      const row = rRows[y++];
      if (row) out.push(row);
    }
  }
  settle();
  return { ...right, content: out };
}
