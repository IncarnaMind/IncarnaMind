import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import {
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
} from "../../../core/api";
import { resolveDocPos } from "./docPos";
import {
  type LiveBoxRead,
  type PriorMeasuredMark,
  type ResolvedHeightShift,
  resolveHeightShift,
  type ShiftAnchorClaim,
  verifySingleDeltaShift,
} from "./marginHeightShift";

const SIDE_BY_SIDE_NODE_NAMES = new Set<string>([
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
  COMPARISON_TABLE_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_CELL_NODE,
]);

const HIDDEN_SUBTREE_CLASSES = ["answer-folded", "note-tab-hidden"] as const;

export interface ShiftEvaluatedChange {
  readonly from: number;
  readonly to: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly keptHeight: boolean;
  readonly prevWidth: number | null;
  readonly prevHeight: number | null;
}

/**
 * Whether `pos` sits inside a container whose children are laid out side by side (such as a table
 * or comparison table), where document order does not run strictly top to bottom (#1741).
 */
export function isInSideBySideLayout(doc: ProseMirrorNode, pos: number): boolean {
  const $pos = resolveDocPos(doc, pos);
  if (!$pos) return true;
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const node = $pos.node(depth);
    if (node.type.spec.tableRole !== undefined || SIDE_BY_SIDE_NODE_NAMES.has(node.type.name)) {
      return true;
    }
  }
  return false;
}

/**
 * Whether every claim in `claims` sits outside side-by-side layouts so document order runs
 * strictly top to bottom for every claim the height shortcut could move without measuring (#1741).
 */
export function claimsAreTopToBottom(
  doc: ProseMirrorNode,
  claims: readonly { readonly from: number }[],
): boolean {
  for (const claim of claims) {
    if (isInSideBySideLayout(doc, claim.from)) return false;
  }
  return true;
}

/**
 * How many disjoint document ranges a transaction modified. A single paste, Enter, or delete is 1;
 * two separated edits in one transaction return 2 or more so the height shortcut falls back (#1741).
 */
export function countDisjointStepRanges(transaction: Transaction): number {
  const ranges: { from: number; to: number }[] = [];
  for (const map of transaction.mapping.maps) {
    for (const range of ranges) {
      range.from = map.map(range.from, -1);
      range.to = map.map(range.to, 1);
    }
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      ranges.push({ from: newStart, to: newEnd });
    });
  }
  if (ranges.length <= 1) return ranges.length;
  ranges.sort((a, b) => a.from - b.from);
  const first = ranges[0];
  if (!first) return 0;
  let disjoint = 1;
  let curEnd = first.to;
  for (let i = 1; i < ranges.length; i++) {
    const range = ranges[i];
    if (!range) continue;
    if (range.from > curEnd) {
      disjoint += 1;
      curEnd = range.to;
    } else if (range.to > curEnd) {
      curEnd = range.to;
    }
  }
  return disjoint;
}

/** Whether a class mutation toggled a folded Answer or hidden Note tab subtree (#1741). */
export function togglesHiddenSubtreeClass(record: MutationRecord): boolean {
  if (
    record.type !== "attributes" ||
    record.attributeName !== "class" ||
    !(record.target instanceof Element)
  ) {
    return false;
  }
  const before = new Set((record.oldValue ?? "").split(/\s+/).filter(Boolean));
  const after = new Set((record.target.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));
  return HIDDEN_SUBTREE_CLASSES.some((cls) => before.has(cls) !== after.has(cls));
}

/**
 * Width and height of the editor's checkable content, excluding a streamed draft appended at the
 * bottom so growth of the trailing draft does not look like a layout shift above it.
 */
export function editorContentSize(
  dom: HTMLElement,
  rect: DOMRect,
): { width: number; height: number } {
  const lastChild = dom.lastElementChild;
  if (!lastChild?.classList.contains("mind-streamed-draft")) {
    return { width: rect.width, height: rect.height };
  }
  const prev = lastChild.previousElementSibling;
  const height = prev ? prev.getBoundingClientRect().bottom - rect.top : 0;
  return { width: rect.width, height };
}

/** Whether `node` sits inside a streamed draft appended as the editor's last child. */
export function isInTrailingDraft(node: Node): boolean {
  const el = node instanceof HTMLElement ? node : node.parentElement;
  const draft = el?.closest<HTMLElement>(".mind-streamed-draft");
  return draft !== null && draft !== undefined && draft.nextElementSibling === null;
}

/**
 * Chooses at most one vertical-shift shortcut (`deltaShift` or `heightShift`) for the current
 * frame, returning neither whenever a side-by-side claim layout or multiple height changes in one
 * frame require a full measure (#1741, #3943).
 */
export function selectShiftShortcut<C extends ShiftAnchorClaim, M extends PriorMeasuredMark>(args: {
  doc: ProseMirrorNode;
  canShift: boolean;
  claims: readonly C[];
  changed: readonly ShiftEvaluatedChange[];
  priorByKey: ReadonlyMap<string, M> | null;
  domDeltaY: number | null;
  hadStructuralTx: number;
  readLive: (claim: C, before: M) => LiveBoxRead | null;
  samePx: (a: number, b: number) => boolean;
}): {
  deltaShift: { from: number; to: number; deltaY: number } | null;
  heightShift: ResolvedHeightShift | null;
} {
  const {
    doc,
    canShift,
    claims,
    changed,
    priorByKey,
    domDeltaY,
    hadStructuralTx,
    readLive,
    samePx,
  } = args;
  if (!canShift || !priorByKey) return { deltaShift: null, heightShift: null };

  const topToBottom = claimsAreTopToBottom(doc, claims);

  let deltaShift: { from: number; to: number; deltaY: number } | null = null;
  const single = changed.length === 1 ? changed[0] : undefined;
  const singleDeltaY =
    single && single.width !== null && single.height !== null
      ? single.prevHeight !== null &&
        single.prevWidth !== null &&
        samePx(single.width, single.prevWidth)
        ? single.height - single.prevHeight
        : topToBottom && single.prevHeight === null && domDeltaY !== null && !samePx(domDeltaY, 0)
          ? domDeltaY
          : null
      : null;
  if (
    hadStructuralTx === 0 &&
    single &&
    single.to !== null &&
    singleDeltaY !== null &&
    (domDeltaY === null || samePx(domDeltaY, singleDeltaY)) &&
    !isInSideBySideLayout(doc, single.from) &&
    verifySingleDeltaShift(claims, single.to, singleDeltaY, priorByKey, readLive, samePx)
  ) {
    deltaShift = { from: single.from, to: single.to, deltaY: singleDeltaY };
  }

  const heightChangedEntries = changed.filter((entry) => !entry.keptHeight);
  const singleHeightMatchesDom =
    heightChangedEntries.length !== 1 ||
    hadStructuralTx > 0 ||
    (() => {
      const entry = heightChangedEntries[0];
      if (!entry || entry.height === null || entry.prevHeight === null) return true;
      return domDeltaY !== null && samePx(entry.height - entry.prevHeight, domDeltaY);
    })();
  const heightShift =
    topToBottom &&
    deltaShift === null &&
    domDeltaY !== null &&
    !samePx(domDeltaY, 0) &&
    priorByKey.size > 0 &&
    changed.every((entry) => entry.to !== null) &&
    hadStructuralTx <= 1 &&
    heightChangedEntries.length + (hadStructuralTx > 0 ? 1 : 0) <= 1 &&
    singleHeightMatchesDom
      ? resolveHeightShift(claims, changed, priorByKey, domDeltaY, readLive, samePx)
      : null;

  return { deltaShift, heightShift };
}
