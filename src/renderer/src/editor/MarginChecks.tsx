import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { AllSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import { useReadAgentRequests } from "../askYourAi";
import { setClaimFocus, setOpenClaim } from "../checks";
import { ClaimMarkIcon, type ClaimMarkState } from "../components/icons";
import { useEarlyChecks } from "../earlyChecks";
import { focusFigure, useFigureFocus } from "../figures";
import { useT } from "../i18n";
import { mindFolded } from "../mindColumn";
import { motionMode, subscribeMotion } from "../motion";
import { ClaimMark } from "./ClaimCheckCard";
import { ClaimOutline } from "./ClaimOutline";
import { textBlocksChanged } from "./changedBlocks";
import { useCardPlace } from "./checkPlace";
import {
  everyResultShown,
  markKeyOf,
  markOf,
  markShown,
  readsTheSame,
  type ShownClaim,
  setClaimEveryResult,
  setClaimInline,
  setClaimRooms,
  shownClaims,
} from "./claimChecks";
import { figurePlace } from "./figurePlaces";
import {
  EDGE_GAP,
  MARK_HEIGHT,
  type MarginRoom,
  type MarkLine,
  PLAIN_MARK_WIDTH,
  placeMarginMarks,
  revealOrder,
} from "./marginMarks";
import { OpinionCard } from "./OpinionCard";
import { positionOf } from "./proposalReview";
import { scrollMindTo } from "./reviewPick";
import { useEveryCheckResult } from "./useEveryCheckResult";

/** When an Answer finishes, its checks appear one after another, this far apart. */
const REVEAL_STEP_MS = 40;

/** A folded Mind's mark, this far after its sentence's last word or Citation marker. */
export const INLINE_GAP = 4;

/** A sentence's box on the page; null when its text isn't drawn. */
export interface SentenceBox {
  top: number;
  bottom: number;
  at: number;
}

/**
 * The box as measured, or null when it has no height: the words a waiting
 * change replaces are still in the document but drawn as none, and their
 * position would otherwise measure at the page's top (#2313).
 */
function drawnBox(top: number, bottom: number, at: number): SentenceBox | null {
  return bottom > top ? { top, bottom, at } : null;
}

/** The first line's box at a position, from the editor's DOM; null when the sentence isn't drawn. */
function startOfSentence(editor: Editor, from: number, to: number): SentenceBox | null {
  const coords = editor.view.coordsAtPos(from, 1);
  const drawn = drawnBox(coords.top, coords.bottom, coords.left);
  if (drawn) return drawn;
  // The words a waiting change replaces are drawn as none: the sentence's first drawn box is the
  // line its new words stand on, where the mark stands as it does in a folded margin (#2313).
  const start = editor.view.domAtPos(from);
  const end = editor.view.domAtPos(to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const [first] = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1);
  return first ? { top: first.top, bottom: first.bottom, at: first.left } : null;
}

/** The last character's own box, after which a folded Mind's mark stands (its reserved room follows it). */
export function endOfSentence(editor: Editor, to: number): SentenceBox | null {
  // A Citation or another inline node is a composite: its inner box can end inside its own pill,
  // so the mark measures the node's outer box, less the room the sentence keeps after it.
  const atom = editor.state.doc.nodeAt(to - 1);
  if (atom && !atom.isText) {
    const dom = editor.view.nodeDOM(to - 1);
    if (dom instanceof Element) {
      const style = getComputedStyle(dom);
      const rect = dom.getBoundingClientRect();
      const right = rect.right - (Number.parseFloat(style.paddingRight) || 0);
      return drawnBox(rect.top, rect.bottom, right);
    }
  }
  const start = editor.view.domAtPos(to - 1);
  const end = editor.view.domAtPos(to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const [rect] = [...range.getClientRects()].slice(-1);
  if (!rect) {
    const coords = editor.view.coordsAtPos(to, -1);
    return drawnBox(coords.top, coords.bottom, coords.left);
  }
  return drawnBox(rect.top, rect.bottom, rect.right);
}

/**
 * The sentences checked before their run marks them (`useEarlyChecks`), where they are in the
 * editor now, but those that have a mark of their own by then.
 */
function earlySentences(
  editor: Editor,
  mindId: string,
  marked: readonly { from: number; to: number }[],
): { key: string; from: number; to: number }[] {
  const { doc } = editor.state;
  return (useEarlyChecks.getState().byMind[mindId]?.sentences ?? []).flatMap((sentence) => {
    const from = positionOf(doc, sentence.from);
    const to = positionOf(doc, sentence.to);
    if (from === null || to === null || to <= from) return [];
    if (marked.some((mark) => mark.from < to && mark.to > from)) return [];
    return [{ key: `${sentence.from.blockId}:${sentence.from.offset}`, from, to }];
  });
}

/** A sentence checked before its run marks it (#1624): the checking mark alone, with no card yet. */
function EarlyMark({ style }: { style: CSSProperties }) {
  const t = useT();
  const label = t("claim.mark.label", { state: t("claim.state.checking") });
  return (
    <span
      data-testid="claim-mark-early"
      data-check="checking"
      className="margin-check claim-mark"
      style={{ ...style, pointerEvents: "none" }}
      role="img"
      aria-label={label}
      title={label}
    >
      <ClaimMarkIcon state="checking" className="margin-check-icon" />
    </span>
  );
}

/** A mark as measured, before its row places it. */
interface Measured {
  /** "claim:" and its mark's key (`markKeyOf`); "early:" and the place of a sentence checked early. */
  key: string;
  state: ClaimMarkState;
  /** Null for a sentence checked before its run marks it (`useEarlyChecks`): it has no card yet. */
  claim: ShownClaim | null;
  /** Whether it shows (`markShown`): one that doesn't keeps its place as its card's anchor. */
  shown: boolean;
  /** Whether the text selection covers the whole sentence, so its mark is drawn selected with it. */
  selected: boolean;
  /** The vertical middle of the sentence's first line, from the top of the column. */
  middle: number;
  /** The first line's box, from the top of the column. */
  lineTop: number;
  lineBottom: number;
  /** Where the sentence starts on its line, from the left of the text. */
  startLeft: number;
  /** The mark's left, from the column's text edge, when the Mind's margin has folded; null in the margin. */
  inlineLeft: number | null;
  /** How long its entrance waits, if it is appearing because its check just finished. */
  delay: number | null;
}

interface Mark extends Measured {
  top: number;
  left: number;
  /** Whether the mark stands in the text, after its sentence, because the margin folded. */
  inline: boolean;
}

/** A mark's sentence as the margin places it, with the width the mark last rendered at. */
function lineOf(mark: Measured, widths: ReadonlyMap<string, number>): MarkLine {
  return {
    top: mark.lineTop,
    bottom: mark.lineBottom,
    middle: mark.middle,
    left: mark.startLeft,
    width: (mark.claim && widths.get(mark.claim.check.id)) ?? PLAIN_MARK_WIDTH,
    silent: !mark.shown,
  };
}

/** Each mark at its place in the margin, from its sentence's line and its rendered width. */
function placeMargins(
  measured: readonly Measured[],
  room: MarginRoom,
  widths: ReadonlyMap<string, number>,
): Mark[] {
  const spots = placeMarginMarks(
    measured.map((mark) => lineOf(mark, widths)),
    room,
  );
  return measured.map((mark, at) => {
    const spot = spots[at];
    return {
      ...mark,
      top: spot?.top ?? Math.round(mark.middle - MARK_HEIGHT / 2),
      left: spot?.left ?? room.gap,
      inline: false,
    };
  });
}

/**
 * Where the outermost table around `at` starts, or null outside one. A table's columns take the
 * width their words need, so typing in one cell can rewrap the cells beside it while its own
 * height stays: the whole table is what typing there may move.
 */
function tableAround(doc: ProseMirrorNode, at: number): number | null {
  const place = doc.resolve(at);
  for (let depth = 1; depth <= place.depth; depth++)
    if (place.node(depth).type.spec.tableRole === "table") return place.before(depth);
  return null;
}

/**
 * Whether a change to the editor's DOM may move marks: not one to a node
 * removed since (its removal is a change of its own), or an attribute set to
 * the value it had (the editor sets its own at every change).
 */
function mayMoveMarks(record: MutationRecord): boolean {
  const { target } = record;
  if (!target.isConnected) return false;
  return (
    record.type !== "attributes" ||
    record.oldValue !== (target as Element).getAttribute(record.attributeName ?? "")
  );
}

const sameMarks = (a: readonly Mark[], b: readonly Mark[]) =>
  a.length === b.length &&
  a.every((mark, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      mark.key === other.key &&
      mark.state === other.state &&
      mark.top === other.top &&
      mark.left === other.left &&
      mark.inline === other.inline &&
      mark.shown === other.shown &&
      mark.selected === other.selected &&
      mark.delay === other.delay &&
      readsTheSame(mark.claim, other.claim)
    );
  });

/**
 * The column of sentence checks in the right margin, the Mind's signature:
 * an 18px mark for each checked sentence that needs the reader, or for each
 * one with every result shown (`markShown`, #3358), level with the sentence's
 * first line, so the checks can be scanned down the page (see `ClaimMark`).
 * Sentences that start on one line put their marks side by side, and one that
 * would pass the pane's edge goes under the line's first mark
 * (`marginMarks.ts`). A Citation's own check isn't here: it shows on its
 * marker, in the text.
 *
 * It is an overlay beside the editor that measures the sentences, at most once
 * a frame: every sentence after a block is added, removed or moved, a block
 * grows or shrinks, the window resizes or a font loads; only the sentences of
 * the text blocks a change reached (a key, a paste, a check landing, an Answer
 * streaming in) while each keeps its height; and none when the text stays as
 * it was (a check read again, the selection moving), which changes only how
 * the marks show (#3943). When a check finishes, its mark appears
 * after those above it, 40ms apart, and left to right within a line (not with
 * reduced motion: see styles.css). Under 760px the column keeps to the text's
 * 40px gutter.
 */
export function MarginChecks({
  editor,
  mind,
}: {
  editor: Editor;
  /** The Mind and its document: a card checks again there. */
  mind: { id: string; doc: Y.Doc };
}) {
  const place = useCardPlace(mind.id);
  useReadAgentRequests(mind.id);
  const layer = useRef<HTMLDivElement>(null);
  // The outline draws in the layer, which a figure shown before this note opened waits for.
  const [layerReady, setLayerReady] = useState(false);
  useEffect(() => setLayerReady(true), []);
  const focusedFigure = useFigureFocus((state) => (state.mindId === mind.id ? state.row : null));
  const shownFigure = useFigureFocus((state) =>
    state.mindId === mind.id && state.shown ? state.row : null,
  );
  // A figure shown from its schedule, in a note that may only now have opened.
  useEffect(() => {
    if (!shownFigure) return;
    const place = figurePlace(editor.state.doc, shownFigure);
    if (place) scrollMindTo(editor, place.from, place.to);
    const dom = editor.view.dom;
    const done = () => focusFigure(mind.id, null);
    dom.addEventListener("pointerdown", done);
    dom.addEventListener("keydown", done);
    return () => {
      dom.removeEventListener("pointerdown", done);
      dom.removeEventListener("keydown", done);
    };
  }, [editor, mind.id, shownFigure]);
  const [marks, setMarks] = useState<readonly Mark[]>([]);
  /** Whether the Mind's column has folded its margins, its checks drawn in the text instead. */
  const [folded, setFolded] = useState(() => {
    const column = editor.view.dom.closest(".mind-column");
    return column ? mindFolded(column.getBoundingClientRect().width) : false;
  });
  /** Whether the marks are drawn in the text, followed by the measuring effect (it outlives a render). */
  const foldedNow = useRef(folded);
  useEffect(() => {
    foldedNow.current = folded;
  }, [folded]);
  /** Each mark's state as last drawn: a change from "checking" is its check finishing. */
  const seen = useRef(new Map<string, ClaimMarkState>());
  /** The entrance delays of the marks that appeared that way, by key and state. */
  const reveals = useRef(new Map<string, number>());
  /** The sentences last measured in the margin, kept to place them again as their marks render wider. */
  const margin = useRef<{ marks: readonly Measured[]; room: MarginRoom } | null>(null);
  /** Each mark's own rendered width, by its check's id. */
  const widths = useRef(new Map<string, number>());

  useEffect(() => {
    const column = editor.view.dom.closest(".mind-column");
    if (!column) return;
    const measure = () => {
      const next = mindFolded(column.getBoundingClientRect().width);
      // Before the transaction below, which measures the marks: they must be placed for this fold.
      foldedNow.current = next;
      setFolded(next);
      if (!editor.isDestroyed) setClaimInline(editor.view, next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    return () => observer.disconnect();
  }, [editor]);

  const everyResult = useEveryCheckResult(mind.doc);
  useEffect(() => {
    if (!editor.isDestroyed) setClaimEveryResult(editor.view, everyResult);
  }, [editor, everyResult]);

  /** Places the marks again once one has rendered at a width the last measure didn't know. */
  const relayout = useCallback(() => {
    const last = margin.current;
    if (!last) return;
    const next = placeMargins(last.marks, last.room, widths.current);
    setMarks((drawn) => {
      // An entrance's delay belongs to the render that played it, and to `onRevealed` when it ends.
      const delays = new Map(drawn.map((mark) => [mark.key, mark.delay]));
      const placed = next.map((mark) => ({ ...mark, delay: delays.get(mark.key) ?? null }));
      return sameMarks(drawn, placed) ? drawn : placed;
    });
  }, []);

  // Each mark's own rendered width: the room it keeps after its sentence when the margin folds, and
  // where the next mark on the line stands when it doesn't. One walk of the layer for all of them,
  // so a Note with many marks costs one query rather than one per mark.
  useEffect(() => {
    const element = layer.current;
    if (!element) return;
    const shown = new Set(
      marks.flatMap((mark) => (mark.claim && mark.shown ? [mark.claim.check.id] : [])),
    );
    const drawn = new Map<string, number>();
    for (const mark of element.querySelectorAll<HTMLElement>("[data-claim]")) {
      const id = mark.dataset.claim;
      if (!id || !shown.has(id)) continue;
      const width = Math.ceil(mark.getBoundingClientRect().width);
      if (width > 0) drawn.set(id, width);
    }
    let changed = false;
    for (const [id, width] of drawn) {
      if (widths.current.get(id) === width) continue;
      widths.current.set(id, width);
      changed = true;
    }
    if (folded) {
      if (!editor.isDestroyed) setClaimRooms(editor.view, drawn);
      return;
    }
    if (changed) relayout();
  }, [folded, marks, editor, relayout]);

  useEffect(() => {
    let frame = 0;
    /** Whether the next frame measures every mark, rather than those in the `touched` blocks. */
    let all = true;
    /** Whether the next frame reads how the marks show again: the checks or the selection changed. */
    let rereading = false;
    /**
     * The blocks changed since the last frame, each a text block or the table it is in
     * (`tableAround`), by where it starts: only their marks may have moved while each keeps its
     * height.
     */
    const touched = new Map<HTMLElement, number>();
    /** Each block's height when it was last measured, and whether it held a check then. */
    let boxes = new WeakMap<HTMLElement, { height: number; checked: boolean }>();
    /** Whether the marks were last measured folded into the text. */
    let measuredFolded: boolean | null = null;
    /** The checks' marks as last measured, by key: where each stood. */
    let last = new Map<string, Measured>();
    /** The block a position's marks move with: its text block, or the table that is in. */
    const blockAt = (pos: number): { at: number; dom: HTMLElement } | null => {
      const { doc } = editor.state;
      const $pos = doc.resolve(pos);
      const text =
        $pos.depth > 0 && $pos.parent.isTextblock
          ? $pos.before()
          : $pos.nodeAfter?.isTextblock
            ? pos
            : null;
      if (text === null) return null;
      const at = tableAround(doc, text) ?? text;
      const dom = editor.view.nodeDOM(at);
      return dom instanceof HTMLElement ? { at, dom } : null;
    };
    const measure = () => {
      frame = 0;
      const column = layer.current;
      if (!column || editor.isDestroyed) return;
      const folded = foldedNow.current;
      const reread = rereading;
      rereading = false;
      const changed = [...touched].map(([dom, at]) => {
        const node = editor.view.nodeDOM(at) === dom ? editor.state.doc.nodeAt(at) : null;
        return {
          dom,
          from: at,
          to: node ? at + node.nodeSize : null,
          height: node ? dom.getBoundingClientRect().height : null,
          checked: node ? dom.querySelector("[data-claim-check]") !== null : false,
        };
      });
      touched.clear();
      // A change inside blocks that each keep their height moves only the marks in them, if any:
      // none when they hold no check, and held none before, which the change may have taken.
      // Every other mark stays where it was measured, rather than every sentence of the Note
      // being measured again at each key or each check landing (#3943).
      const inPlace =
        !all &&
        folded === measuredFolded &&
        changed.every(({ dom, height }) => height !== null && boxes.get(dom)?.height === height);
      if (
        inPlace &&
        !reread &&
        changed.every(({ dom, checked }) => !checked && !boxes.get(dom)?.checked)
      )
        return;
      all = false;
      measuredFolded = folded;
      if (!inPlace) boxes = new WeakMap();
      for (const { dom, height, checked } of changed)
        if (height !== null) boxes.set(dom, { height, checked });
      const movedIn = (claim: ShownClaim) =>
        !inPlace ||
        changed.some(
          ({ from, to }) => to !== null && claim.sentence.from >= from && claim.sentence.from < to,
        );
      const rect = column.getBoundingClientRect();
      const measured: Measured[] = [];
      const revealing = new Set<string>();
      const everyResult = everyResultShown(editor.state);
      const { selection } = editor.state;
      const selecting =
        !selection.empty &&
        (selection instanceof TextSelection || selection instanceof AllSelection);
      const measuredBefore = last;
      last = new Map();
      for (const claim of shownClaims(editor.state)) {
        const state = markOf(claim);
        const key = `claim:${markKeyOf(editor.state, claim)}`;
        const was = movedIn(claim) ? undefined : measuredBefore.get(key);
        // A key passes to the check's next sentence once its first is gone (`markKeyOf`).
        const before = was?.claim?.place?.blockId === claim.place?.blockId ? was : undefined;
        let place: Pick<
          Measured,
          "middle" | "lineTop" | "lineBottom" | "startLeft" | "inlineLeft"
        > | null = before ?? null;
        if (!place) {
          let coords: SentenceBox | null;
          try {
            coords = folded
              ? endOfSentence(editor, claim.sentence.to)
              : startOfSentence(editor, claim.sentence.from, claim.sentence.to);
          } catch {
            continue;
          }
          if (!coords) continue;
          const block = inPlace ? null : blockAt(claim.sentence.from);
          if (block && !boxes.has(block.dom))
            boxes.set(block.dom, {
              height: block.dom.getBoundingClientRect().height,
              checked: true,
            });
          place = {
            middle: (coords.top + coords.bottom) / 2 - rect.top,
            lineTop: coords.top - rect.top,
            lineBottom: coords.bottom - rect.top,
            startLeft: folded ? 0 : coords.at,
            inlineLeft: folded ? Math.round(coords.at - rect.left + INLINE_GAP) : null,
          };
        }
        const mark: Measured = {
          key,
          state,
          claim,
          shown: markShown(claim, everyResult),
          selected:
            selecting && selection.from <= claim.sentence.from && claim.sentence.to <= selection.to,
          middle: place.middle,
          lineTop: place.lineTop,
          lineBottom: place.lineBottom,
          startLeft: place.startLeft,
          inlineLeft: place.inlineLeft,
          delay: null,
        };
        last.set(key, mark);
        if (seen.current.get(mark.key) === "checking" && state !== "checking" && mark.shown)
          revealing.add(mark.key);
        seen.current.set(mark.key, state);
        measured.push(mark);
      }
      // A folded margin keeps room after a sentence only for its own mark's card.
      const marked = measured.flatMap(({ claim }) => (claim ? [claim.sentence] : []));
      for (const sentence of folded ? [] : earlySentences(editor, mind.id, marked)) {
        let coords: SentenceBox | null;
        try {
          coords = startOfSentence(editor, sentence.from, sentence.to);
        } catch {
          continue;
        }
        if (!coords) continue;
        measured.push({
          key: `early:${sentence.key}`,
          state: "checking",
          claim: null,
          shown: true,
          selected: false,
          middle: (coords.top + coords.bottom) / 2 - rect.top,
          lineTop: coords.top - rect.top,
          lineBottom: coords.bottom - rect.top,
          startLeft: coords.at,
          inlineLeft: null,
          delay: null,
        });
      }
      // In the margin, marks keep the line their sentence starts on: side by side when it starts
      // on one line, and under the line's first when one would pass the pane's edge. A sentence
      // not checked yet keeps its line and takes no room (#1941). In the text, each mark stands at
      // its own sentence's end, so none can overlap another.
      let next: Mark[];
      if (folded) {
        next = measured.map((mark) => ({
          ...mark,
          top: Math.round(mark.middle - MARK_HEIGHT / 2),
          left: mark.inlineLeft ?? 0,
          inline: true,
        }));
        margin.current = null;
      } else {
        const pane = column.closest(".mind-column")?.getBoundingClientRect();
        // The first mark's gap comes from the frame's `--check-gap`, so the CSS and the row agree.
        const room: MarginRoom = {
          gap: Number.parseFloat(getComputedStyle(column).getPropertyValue("--check-gap")) || 8,
          edge: (pane?.right ?? rect.right) - rect.left - EDGE_GAP,
        };
        next = placeMargins(measured, room, widths.current);
        margin.current = { marks: measured, room };
      }
      // Only with motion on: otherwise the marks are there at once, with no cascade to end.
      if (motionMode() === "on") {
        revealOrder(next.filter((mark) => revealing.has(mark.key))).forEach((mark, index) => {
          reveals.current.set(`${mark.key}:${mark.state}`, index * REVEAL_STEP_MS);
        });
      }
      for (const mark of next)
        mark.delay = reveals.current.get(`${mark.key}:${mark.state}`) ?? null;
      setMarks((drawn) => (sameMarks(drawn, next) ? drawn : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const request = () => {
      all = true;
      schedule();
    };
    request();

    let stateNow = editor.state;
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      const before = stateNow;
      stateNow = editor.state;
      if (!transaction.docChanged) {
        // No text moved, so no mark did: a check read again or the selection moved changes only
        // how the marks show. The editor's keys send transactions that change nothing at all.
        if (
          shownClaims(before) !== shownClaims(stateNow) ||
          !before.selection.eq(stateNow.selection)
        ) {
          rereading = true;
          schedule();
        }
        return;
      }
      for (const [dom, at] of touched) touched.set(dom, transaction.mapping.map(at));
      const changed = textBlocksChanged(transaction.before, transaction.doc);
      const blocks = changed?.map(blockAt) ?? [null];
      if (blocks.some((block) => block === null)) {
        request();
        return;
      }
      for (const block of blocks) if (block) touched.set(block.dom, block.at);
      schedule();
    };
    editor.on("transaction", onTransaction);
    const resizes = new ResizeObserver(request);
    resizes.observe(editor.view.dom);
    // A Note's pane can change width with no edit at all: a group opens beside it, the assistant
    // shows, the splitter moves. The measure stays 680px, so nothing above moves; the room the
    // marks stand in does, and their places have to follow.
    const pane = editor.view.dom.closest(".mind-column");
    let paneWidth = pane?.getBoundingClientRect().width ?? 0;
    const paneResizes = new ResizeObserver(() => {
      const width = pane?.getBoundingClientRect().width ?? 0;
      if (Math.abs(width - paneWidth) < 0.5) return;
      paneWidth = width;
      request();
    });
    if (pane) paneResizes.observe(pane);
    // React draws node views after the transaction; Answers stream in; KaTeX renders.
    const blockOf = (target: Node) => {
      const block = blockAt(editor.view.posAtDOM(target, 0));
      return block?.dom.contains(target) ? block : null;
    };
    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        if (!mayMoveMarks(record)) continue;
        if ([...touched.keys()].some((dom) => dom.contains(record.target))) continue;
        const block = blockOf(record.target);
        if (!block) {
          request();
          return;
        }
        touched.set(block.dom, block.at);
        schedule();
      }
    });
    mutations.observe(editor.view.dom, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["class", "style"],
    });
    document.fonts.addEventListener("loadingdone", request);
    void document.fonts.ready.then(request);
    const stopEarly = useEarlyChecks.subscribe((now, before) => {
      if (now.byMind[mind.id] !== before.byMind[mind.id]) request();
    });
    return () => {
      cancelAnimationFrame(frame);
      stopEarly();
      editor.off("transaction", onTransaction);
      resizes.disconnect();
      paneResizes.disconnect();
      mutations.disconnect();
      document.fonts.removeEventListener("loadingdone", request);
    };
  }, [editor, mind.id]);

  useEffect(
    () => () => {
      setOpenClaim(place, null);
      setClaimFocus(place, null);
    },
    [place],
  );

  // Motion turned to Reduced or Off stops the cascade (styles.css), so it never ends on its own:
  // its marks are simply there, and can't play it later if motion comes back on.
  useEffect(
    () =>
      subscribeMotion(() => {
        if (motionMode() === "on") return;
        reveals.current.clear();
        setMarks((drawn) =>
          drawn.some((mark) => mark.delay !== null)
            ? drawn.map((mark) => (mark.delay === null ? mark : { ...mark, delay: null }))
            : drawn,
        );
      }),
    [],
  );

  const markElement = (mark: Mark) =>
    mark.claim === null ? (
      <EarlyMark key={mark.key} style={{ top: mark.top, left: mark.left }} />
    ) : (
      <ClaimMark
        key={mark.key}
        markKey={mark.key.slice("claim:".length)}
        claim={mark.claim}
        editor={editor}
        mindId={mind.id}
        doc={mind.doc}
        reveal={mark.delay !== null}
        style={
          {
            top: mark.top,
            left: mark.left,
            "--reveal-delay": `${mark.delay ?? 0}ms`,
          } as CSSProperties
        }
        inline={mark.inline}
        shown={mark.shown}
        selected={mark.selected}
        onRevealed={() => {
          reveals.current.delete(`${mark.key}:${mark.state}`);
          setMarks((drawn) =>
            drawn.map((each) =>
              each.key === mark.key && each.state === mark.state ? { ...each, delay: null } : each,
            ),
          );
        }}
      />
    );

  return (
    <div ref={layer} className="margin-checks" data-testid="margin-checks">
      <OpinionCard editor={editor} mindId={mind.id} doc={mind.doc} />
      {focusedFigure && layerReady && layer.current && (
        <ClaimOutline
          editor={editor}
          layer={layer.current}
          rangeOf={() => figurePlace(editor.state.doc, focusedFigure)}
        />
      )}
      {marks.map((mark) => markElement(mark))}
    </div>
  );
}
