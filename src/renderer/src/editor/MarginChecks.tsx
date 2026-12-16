import { AllSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import {
  type CSSProperties,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type * as Y from "yjs";
import type { QuotedWordsOnPage } from "../../../shared/citations";
import { useFixingByMind } from "../askAboutNote";
import { useReadAgentRequests } from "../askYourAi";
import {
  closeOpenClaim,
  closePeekingClaim,
  setClaimFocus,
  setOpenClaim,
  setPeekingClaim,
  useChecks,
} from "../checks";
import { ClaimMarkIcon, type ClaimMarkState } from "../components/icons";
import { useEarlyChecks } from "../earlyChecks";
import { focusFigure, openFigureSchedule, useFigureFocus } from "../figures";
import { useT } from "../i18n";
import { mindColumnWidth } from "../mindColumn";
import { afterMotion, motionMode, subscribeMotion } from "../motion";
import { citationStepOpen } from "../nudges";
import { useAppStore } from "../store";
import {
  acceptKeyed,
  MarginClaimButton,
  type MarkInteraction,
  markDisplayInfo,
  OpenClaimPopover,
  QuotedWordsWatcher,
} from "./ClaimCheckCard";
import { ClaimOutline } from "./ClaimOutline";
import { cameBack, goingElsewhere, isSpaceKey } from "./cardFocus";
import { useChangeCardsLayout } from "./changeCardsLayout";
import { textBlocksChanged } from "./changedBlocks";
import { useCardPlace } from "./checkPlace";
import {
  claimNow,
  everyResultShown,
  firstReadingShown,
  foundElsewhere,
  markKeyOf,
  markOf,
  markShown,
  readsTheSame,
  type ShownClaim,
  setClaimEveryResult,
  setClaimRooms,
  shownClaims,
} from "./claimChecks";
import { resolveEarlySentence } from "./earlySentencePlace";
import { figurePlace } from "./figurePlaces";
import { isSelectionHeld } from "./heldSelection";
import {
  type LiveBoxRead,
  type ResolvedHeightShift,
  resolveHeightShift,
  verifySingleDeltaShift,
} from "./marginHeightShift";
import {
  endOfSentence,
  MARK_HEIGHT,
  type MarginRoom,
  type MarkLine,
  marginCheckEdge,
  marginTargetAt,
  markButtonFor,
  PLAIN_MARK_WIDTH,
  placeMarginMarks,
  type SentenceBox,
  startOfSentence,
  type TouchedTarget,
} from "./marginMarks";
import { InReplyContext } from "./mindContext";
import { OpinionCard } from "./OpinionCard";
import {
  ensureListening,
  keyboardTakesOver,
  onKeyboardTakesOver,
  pointerMayAsk,
} from "./pointerRest";
import { isQuietFocus } from "./quietFocus";
import { scrollMindTo } from "./reviewPick";
import { isLiveTableResizeMutation } from "./tableResizeDom";
import { useEveryCheckResult } from "./useEveryCheckResult";
import { useMindFolded } from "./useMindFolded";

/** How long a pointer rests on a mark before its card shows, and how long it may leave before it goes. */
const SHOW_MS = 120;
const HIDE_MS = 200;

/** A folded Mind's mark, this far after its sentence's last word or Citation marker. */
export const INLINE_GAP = 4;

export { endOfSentence, type SentenceBox } from "./marginMarks";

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
    const resolved = resolveEarlySentence(doc, sentence);
    if (!resolved) return [];
    if (marked.some((mark) => mark.from < resolved.to && mark.to > resolved.from)) return [];
    return [resolved];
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
  /** The `[data-claim-check]` span used to measure this mark, so delta-shift verification uses the same box (#3943). */
  spanEl?: HTMLElement | null;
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

/** Cached layout box of a text block, table cell, table row or table (#3943). */
interface BoxCache {
  width: number;
  height: number;
  checked: boolean;
}

const samePx = (a: number, b: number) => Math.abs(a - b) < 0.5;
const sameBoxSize = (cached: BoxCache | undefined, rect: { width: number; height: number }) =>
  cached !== undefined && samePx(cached.width, rect.width) && samePx(cached.height, rect.height);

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
    (!isLiveTableResizeMutation(record) &&
      record.oldValue !== (target as Element).getAttribute(record.attributeName ?? ""))
  );
}

const claimVisuallySame = (a: ShownClaim | null, b: ShownClaim | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    a.check === b.check &&
    a.reads === b.reads &&
    a.shown === b.shown &&
    a.citations === b.citations &&
    a.holdsWithItsText === b.holdsWithItsText);

const sameMarkContent = (a: readonly Mark[], b: readonly Mark[]) =>
  a.length === b.length &&
  a.every((mark, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      mark.key === other.key &&
      mark.state === other.state &&
      mark.inline === other.inline &&
      mark.shown === other.shown &&
      mark.selected === other.selected &&
      mark.delay === other.delay &&
      (mark.claim !== null || (mark.top === other.top && mark.left === other.left)) &&
      claimVisuallySame(mark.claim, other.claim)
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
  const t = useT();
  const readOnly = useContext(InReplyContext);
  const place = useCardPlace(mind.id);
  const openId = useChecks((store) => store.openClaim[place] ?? null);
  const peekingId = useChecks((store) => store.peekingClaim[place] ?? null);
  const focusId = useChecks((store) => store.focusClaim[place] ?? null);
  const mistakeGuideActive = useAppStore((app) => {
    const progress = app.settings?.device.gettingStarted;
    return !progress?.mistakeSeen && citationStepOpen(progress);
  });
  const fixingByMind = useFixingByMind(mind.id);
  useReadAgentRequests(mind.id);
  const layer = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [editorFocused, setEditorFocused] = useState(() => !editor.isDestroyed && editor.isFocused);
  const [selectionHeld, setSelectionHeld] = useState(
    () => !editor.isDestroyed && isSelectionHeld(editor.state),
  );
  useEffect(() => {
    const syncFocus = () => setEditorFocused(!editor.isDestroyed && editor.isFocused);
    const syncHeld = () => {
      if (editor.isDestroyed) return;
      const held = isSelectionHeld(editor.state);
      setSelectionHeld((prev) => (prev === held ? prev : held));
    };
    syncFocus();
    syncHeld();
    editor.on("focus", syncFocus);
    editor.on("blur", syncFocus);
    editor.on("transaction", syncHeld);
    return () => {
      editor.off("focus", syncFocus);
      editor.off("blur", syncFocus);
      editor.off("transaction", syncHeld);
    };
  }, [editor]);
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
  const [quotedByKey, setQuotedByKey] = useState<ReadonlyMap<string, QuotedWordsOnPage>>(
    () => new Map(),
  );
  const foldedNow = useRef(false);
  const folded = useMindFolded(editor, foldedNow);
  /** Each mark's state as last drawn: a change from "checking" is its check finishing. */
  const seen = useRef(new Map<string, ClaimMarkState>());
  /** The entrance delays of the marks that appeared that way, by key and state. */
  const reveals = useRef(new Map<string, number>());
  /** The sentences last measured in the margin, kept to place them again as their marks render wider. */
  const margin = useRef<{ marks: readonly Measured[]; room: MarginRoom } | null>(null);
  /** Each mark's own rendered width, by its check's id. */
  const widths = useRef(new Map<string, number>());
  /** Last inputs measured for each mark's width, so unchanged marks skip DOM width reads (#3943). */
  const widthSnapshots = useRef(
    new Map<string, { claim: ShownClaim; shown: boolean; folded: boolean; mayVary: boolean }>(),
  );

  const everyResult = useEveryCheckResult(mind.doc);
  useEffect(() => {
    if (!editor.isDestroyed) setClaimEveryResult(editor.view, everyResult);
  }, [editor, everyResult]);

  /** Rendered positions of each claim mark button, updated directly in DOM to avoid React commits on position-only shifts (#3943). */
  const positionsRef = useRef(new Map<string, { top: number; left: number }>());
  /** Mounted button element per `mark.key`, rebuilt when `marks` changes (#3943). */
  const buttonsRef = useRef(new Map<string, HTMLButtonElement>());
  const applyPositions = useCallback((list: readonly Mark[]) => {
    const positions = positionsRef.current;
    const buttons = buttonsRef.current;
    positions.clear();
    for (const mark of list) {
      if (mark.claim === null) continue;
      positions.set(mark.key, { top: mark.top, left: mark.left });
      const el = buttons.get(mark.key);
      if (el) {
        const translate = `${mark.left}px ${mark.top}px`;
        if (el.style.translate !== translate) el.style.translate = translate;
      }
    }
  }, []);

  useLayoutEffect(() => {
    const element = layer.current;
    const buttons = buttonsRef.current;
    buttons.clear();
    if (!element || marks.length === 0) return;
    const positions = positionsRef.current;
    for (const child of element.children) {
      if (!(child instanceof HTMLButtonElement)) continue;
      const markKey = child.dataset.markKey;
      if (!markKey) continue;
      const key = `claim:${markKey}`;
      buttons.set(key, child);
      const pos = positions.get(key);
      if (pos) {
        const translate = `${pos.left}px ${pos.top}px`;
        if (child.style.translate !== translate) child.style.translate = translate;
      }
    }
  }, [marks]);

  /** Places the marks again once one has rendered at a width the last measure didn't know. */
  const relayout = useCallback(() => {
    const last = margin.current;
    if (!last) return;
    const next = placeMargins(last.marks, last.room, widths.current);
    applyPositions(next);
    setMarks((drawn) => {
      // An entrance's delay belongs to the render that played it, and to `onRevealed` when it ends.
      const delays = new Map(drawn.map((mark) => [mark.key, mark.delay]));
      const placed = next.map((mark) => ({ ...mark, delay: delays.get(mark.key) ?? null }));
      return sameMarkContent(drawn, placed) ? drawn : placed;
    });
  }, [applyPositions]);

  // Each mark's own rendered width: only marks with "+" (`data-addable`) or a first-reading ring
  // (`data-leaning`) differ from `PLAIN_MARK_WIDTH` (19px by CSS), so plain marks skip DOM width
  // reads and never force layout (#3943).
  useEffect(() => {
    const element = layer.current;
    if (!element) return;
    const shownById = new Map<string, { claim: ShownClaim; mayVary: boolean }>();
    const measureDomIds = new Set<string>();
    let changed = false;
    for (const mark of marks) {
      if (!mark.claim || !mark.shown) continue;
      const id = mark.claim.check.id;
      const markKey = mark.key.slice("claim:".length);
      const mayVary =
        firstReadingShown(mark.claim) !== null ||
        markDisplayInfo(editor, mark.claim, readOnly, quotedByKey.get(markKey)).plus;
      shownById.set(id, { claim: mark.claim, mayVary });
      const prev = widthSnapshots.current.get(id);
      if (
        !prev ||
        prev.folded !== folded ||
        prev.shown !== mark.shown ||
        prev.mayVary !== mayVary ||
        !claimVisuallySame(prev.claim, mark.claim)
      ) {
        if (mayVary) {
          measureDomIds.add(id);
        } else {
          const effective = widths.current.get(id) ?? PLAIN_MARK_WIDTH;
          widths.current.set(id, PLAIN_MARK_WIDTH);
          if (effective !== PLAIN_MARK_WIDTH) changed = true;
          widthSnapshots.current.set(id, { claim: mark.claim, shown: true, folded, mayVary });
        }
      }
    }
    if (measureDomIds.size > 0) {
      for (const child of element.children) {
        if (!(child instanceof HTMLElement)) continue;
        const id = child.dataset.claim;
        if (!id || !measureDomIds.has(id)) continue;
        const width = Math.ceil(child.getBoundingClientRect().width);
        if (width > 0) {
          const effective = widths.current.get(id) ?? PLAIN_MARK_WIDTH;
          widths.current.set(id, width);
          if (width !== effective) changed = true;
          const entry = shownById.get(id);
          if (entry) {
            widthSnapshots.current.set(id, {
              claim: entry.claim,
              shown: true,
              folded,
              mayVary: entry.mayVary,
            });
          }
        }
      }
    }
    if (folded) {
      if (!editor.isDestroyed) {
        const drawn = new Map<string, number>();
        for (const id of shownById.keys()) {
          const width = widths.current.get(id) ?? PLAIN_MARK_WIDTH;
          if (width > 0) drawn.set(id, width);
        }
        setClaimRooms(editor.view, drawn);
      }
      return;
    }
    if (changed) relayout();
  }, [folded, marks, editor, readOnly, quotedByKey, relayout]);

  useLayoutEffect(() => {
    let frame = 0;
    let warmBoxesTimer: number | undefined;
    let stopMotion: (() => void) | null = null;
    /** Whether the next frame measures every mark, rather than those in the `touched` blocks. */
    let all = true;
    /** Whether the next frame reads how the marks show again: the checks or the selection changed. */
    let rereading = false;
    /**
     * The blocks (or table cells) changed since the last frame, keyed by their primary DOM node:
     * only their marks may have moved while each keeps its box (#3943).
     */
    const touched = new Map<HTMLElement, TouchedTarget>();
    /** Each block's, cell's, row's or table's dimensions when last measured. */
    let boxes = new WeakMap<HTMLElement, BoxCache>();
    /** Whether the marks were last measured folded into the text. */
    let measuredFolded: boolean | null = null;
    /** The checks' marks as last measured, by key: where each stood. */
    let last = new Map<string, Measured>();
    /** Last known size of `editor.view.dom`, populated lazily so mount never forces layout (#3943). */
    let domRect: DOMRect | null = null;
    /** Size of `editor.view.dom` when `measure` last ran, so height-only resizes compute `deltaY` (#1741). */
    let lastMeasuredDomRect: DOMRect | null = null;
    let heightChanged = false;
    let structuralChange = false;
    /** Cached `--check-gap` from `.margin-checks`, reset on mount/resize to avoid per-measure `getComputedStyle` (#3943). */
    let cachedGap: number | null = null;

    const targetAt = (pos: number): TouchedTarget | null => marginTargetAt(editor, pos);

    const cacheTargetBoxes = (target: TouchedTarget, overwrite = false) => {
      const store = (el: HTMLElement) => {
        if (!overwrite && boxes.has(el)) return;
        const rect = el.getBoundingClientRect();
        boxes.set(el, { width: rect.width, height: rect.height, checked: true });
      };
      if (target.kind === "block") {
        store(target.dom);
        return;
      }
      store(target.cellDom);
      store(target.rowDom);
      store(target.tableDom);
    };

    const measure = () => {
      frame = 0;
      const column = layer.current;
      if (!column || editor.isDestroyed) return;
      const folded = foldedNow.current;
      const reread = rereading;
      rereading = false;
      const prevMeasuredDom = lastMeasuredDomRect;
      const nextDomRect = editor.view.dom.getBoundingClientRect();
      domRect = nextDomRect;
      const hadHeightChange = heightChanged;
      const hadStructural = structuralChange;
      heightChanged = false;
      structuralChange = false;
      if (prevMeasuredDom !== null && !samePx(nextDomRect.width, prevMeasuredDom.width)) {
        all = true;
      }
      const domDeltaY =
        prevMeasuredDom !== null && samePx(nextDomRect.width, prevMeasuredDom.width)
          ? nextDomRect.height - prevMeasuredDom.height
          : null;

      interface EvaluatedChange {
        dom: HTMLElement;
        from: number;
        to: number | null;
        width: number | null;
        height: number | null;
        checked: boolean;
        keptHeight: boolean;
        prevWidth: number | null;
        prevHeight: number | null;
        /** Extra boxes to update when keeping `boxes`. */
        updates: { dom: HTMLElement; box: BoxCache }[];
      }

      const changed: EvaluatedChange[] = [];
      for (const target of touched.values()) {
        if (target.kind === "block") {
          const node =
            editor.view.nodeDOM(target.at) === target.dom
              ? editor.state.doc.nodeAt(target.at)
              : null;
          const rect = node ? target.dom.getBoundingClientRect() : null;
          const checked = node ? target.dom.querySelector("[data-claim-check]") !== null : false;
          const prev = boxes.get(target.dom);
          changed.push({
            dom: target.dom,
            from: target.at,
            to: node ? target.at + node.nodeSize : null,
            width: rect?.width ?? null,
            height: rect?.height ?? null,
            checked,
            keptHeight: rect !== null && sameBoxSize(prev, rect),
            prevWidth: prev?.width ?? null,
            prevHeight: prev?.height ?? null,
            updates: rect
              ? [{ dom: target.dom, box: { width: rect.width, height: rect.height, checked } }]
              : [],
          });
          continue;
        }
        const tableNode =
          editor.view.nodeDOM(target.tableAt) === target.tableDom
            ? editor.state.doc.nodeAt(target.tableAt)
            : null;
        const rowNode =
          editor.view.nodeDOM(target.rowAt) === target.rowDom
            ? editor.state.doc.nodeAt(target.rowAt)
            : null;
        const cellNode =
          editor.view.nodeDOM(target.cellAt) === target.cellDom
            ? editor.state.doc.nodeAt(target.cellAt)
            : null;
        if (!tableNode || !rowNode || !cellNode) {
          changed.push({
            dom: target.tableDom,
            from: target.tableAt,
            to: null,
            width: null,
            height: null,
            checked: false,
            keptHeight: false,
            prevWidth: null,
            prevHeight: null,
            updates: [],
          });
          continue;
        }
        const cellRect = target.cellDom.getBoundingClientRect();
        const rowRect = target.rowDom.getBoundingClientRect();
        const tableRect = target.tableDom.getBoundingClientRect();
        const prevCell = boxes.get(target.cellDom);
        const prevRow = boxes.get(target.rowDom);
        const prevTable = boxes.get(target.tableDom);
        const cellChecked = target.cellDom.querySelector("[data-claim-check]") !== null;
        const cellSame = sameBoxSize(prevCell, cellRect);
        const rowSame = sameBoxSize(prevRow, rowRect);
        const tableSame = sameBoxSize(prevTable, tableRect);
        const updates: { dom: HTMLElement; box: BoxCache }[] = [
          {
            dom: target.cellDom,
            box: { width: cellRect.width, height: cellRect.height, checked: cellChecked },
          },
          {
            dom: target.rowDom,
            box: {
              width: rowRect.width,
              height: rowRect.height,
              checked: prevRow?.checked ?? true,
            },
          },
          {
            dom: target.tableDom,
            box: {
              width: tableRect.width,
              height: tableRect.height,
              checked: prevTable?.checked ?? true,
            },
          },
        ];
        if (cellSame && rowSame && tableSame) {
          // Cell, row and table all kept their exact size: only marks in this cell can move (#3943).
          changed.push({
            dom: target.cellDom,
            from: target.cellAt,
            to: target.cellAt + cellNode.nodeSize,
            width: cellRect.width,
            height: cellRect.height,
            checked: cellChecked,
            keptHeight: true,
            prevWidth: prevCell?.width ?? null,
            prevHeight: prevCell?.height ?? null,
            updates,
          });
        } else {
          // Column width or row height changed: re-measure the table (via its spans in unfolded mode),
          // keeping marks outside if the table's height held (#3943).
          const tableChecked = target.tableDom.querySelector("[data-claim-check]") !== null;
          updates[2] = {
            dom: target.tableDom,
            box: { width: tableRect.width, height: tableRect.height, checked: tableChecked },
          };
          changed.push({
            dom: target.tableDom,
            from: target.tableAt,
            to: target.tableAt + tableNode.nodeSize,
            width: tableRect.width,
            height: tableRect.height,
            checked: tableChecked,
            keptHeight:
              prevTable !== undefined &&
              samePx(prevTable.height, tableRect.height) &&
              (!folded || samePx(prevTable.width, tableRect.width)),
            prevWidth: prevTable?.width ?? null,
            prevHeight: prevTable?.height ?? null,
            updates,
          });
        }
      }
      touched.clear();

      // A change inside blocks that each keep their size moves only the marks in them, if any:
      // none when they hold no check, and held none before, which the change may have taken.
      // Every other mark stays where it was measured (#3943).
      const hasEarly = (useEarlyChecks.getState().byMind[mind.id]?.sentences.length ?? 0) > 0;
      const domHeightKept =
        !hadHeightChange || (domDeltaY !== null && samePx(domDeltaY, 0) && !hadStructural);
      const inPlace =
        !all &&
        folded === measuredFolded &&
        domHeightKept &&
        changed.every((entry) => entry.keptHeight);
      if (
        !hasEarly &&
        inPlace &&
        !reread &&
        changed.every(({ dom, checked }) => !checked && !boxes.get(dom)?.checked)
      ) {
        if (prevMeasuredDom === null) lastMeasuredDomRect = nextDomRect;
        return;
      }

      const claims = shownClaims(editor.state);
      const rect = column.getBoundingClientRect();
      const readLiveBox = (
        claim: ShownClaim,
        span: HTMLElement | null | undefined,
      ): LiveBoxRead | null => {
        try {
          if (span?.isConnected) {
            const first = span.getClientRects()[0];
            if (first && first.width > 1 && first.height > 1) {
              return {
                box: { top: first.top - rect.top, bottom: first.bottom - rect.top, at: first.left },
                spanEl: span,
              };
            }
          }
          const coords = startOfSentence(editor, claim.sentence.from, claim.sentence.to);
          if (!coords) return null;
          return {
            box: { top: coords.top - rect.top, bottom: coords.bottom - rect.top, at: coords.at },
            spanEl: null,
          };
        } catch {
          return null;
        }
      };

      const canShift = !inPlace && !all && !folded && folded === measuredFolded;
      const shiftClaims = canShift
        ? claims.map((claim) => ({
            claim,
            key: `claim:${markKeyOf(editor.state, claim)}`,
            from: claim.sentence.from,
            blockId: claim.place?.blockId,
          }))
        : [];
      const priorByKey = canShift
        ? new Map(
            [...last].map(([k, v]) => [
              k,
              {
                lineTop: v.lineTop,
                lineBottom: v.lineBottom,
                startLeft: v.startLeft,
                blockId: v.claim?.place?.blockId,
                spanEl: v.spanEl,
              },
            ]),
          )
        : null;

      // When a single block (or table) grew/shrank vertically with unchanged width, check if all
      // marks strictly below it shifted rigidly by `deltaY` using two anchor measurements (#3943).
      let deltaShift: { from: number; to: number; deltaY: number } | null = null;
      const single = changed.length === 1 ? changed[0] : undefined;
      const singleDeltaY =
        single && single.width !== null && single.height !== null
          ? single.prevHeight !== null &&
            single.prevWidth !== null &&
            samePx(single.width, single.prevWidth)
            ? single.height - single.prevHeight
            : single.prevHeight === null && domDeltaY !== null && !samePx(domDeltaY, 0)
              ? domDeltaY
              : null
          : null;
      if (
        canShift &&
        priorByKey &&
        single &&
        single.to !== null &&
        singleDeltaY !== null &&
        verifySingleDeltaShift(
          shiftClaims,
          single.to,
          singleDeltaY,
          priorByKey,
          (entry, before) => readLiveBox(entry.claim, before.spanEl),
          samePx,
        )
      ) {
        deltaShift = { from: single.from, to: single.to, deltaY: singleDeltaY };
      }

      // Height-only change with nothing touched (ResizeObserver) or a block added/removed with
      // unchanged width: binary-search the split in O(log N) reads instead of wiping `boxes` (#1741).
      const heightShift: ResolvedHeightShift | null =
        canShift &&
        priorByKey &&
        deltaShift === null &&
        domDeltaY !== null &&
        !samePx(domDeltaY, 0) &&
        last.size > 0
          ? resolveHeightShift(
              shiftClaims,
              changed,
              priorByKey,
              domDeltaY,
              (entry, before) => readLiveBox(entry.claim, before.spanEl),
              samePx,
            )
          : null;

      all = false;
      measuredFolded = folded;
      const keepBoxes = inPlace || deltaShift !== null || heightShift !== null;
      if (!keepBoxes) boxes = new WeakMap();
      for (const entry of changed) {
        for (const { dom, box } of entry.updates) boxes.set(dom, box);
      }
      if (heightShift) {
        for (const pos of heightShift.boundaryFroms) {
          const target = targetAt(pos);
          if (target) cacheTargetBoxes(target, true);
        }
      }
      const movedIn = (claim: ShownClaim, key: string) =>
        !keepBoxes ||
        (heightShift !== null
          ? !heightShift.shiftByKey.has(key)
          : deltaShift !== null
            ? claim.sentence.from >= deltaShift.from && claim.sentence.from < deltaShift.to
            : changed.some(
                ({ from, to }) =>
                  to !== null && claim.sentence.from >= from && claim.sentence.from < to,
              ));

      const measured: Measured[] = [];
      const revealing = new Set<string>();
      const everyResult = everyResultShown(editor.state);
      const { selection } = editor.state;
      const selecting =
        !selection.empty &&
        (selection instanceof TextSelection || selection instanceof AllSelection);
      const measuredBefore = last;
      last = new Map();
      // Map `[data-claim-check]` spans directly so unfolded marks read their first line box without
      // walking ProseMirror's ViewDesc tree (`coordsAtPos`): across the whole editor on a full
      // pass, or across only the changed blocks when marks land or a paragraph is edited (#3943).
      let spansById: Map<string, HTMLElement> | null = null;
      let duplicateIds: Set<string> | null = null;
      if (!folded && ((!keepBoxes && claims.length > 8) || (keepBoxes && changed.length > 0))) {
        spansById = new Map();
        if (!keepBoxes) {
          for (const span of editor.view.dom.querySelectorAll<HTMLElement>("[data-claim-check]")) {
            const cid = span.dataset.claimCheck;
            if (cid && !spansById.has(cid)) spansById.set(cid, span);
          }
        } else {
          for (const entry of changed) {
            if (!entry.checked) continue;
            for (const span of entry.dom.querySelectorAll<HTMLElement>("[data-claim-check]")) {
              const cid = span.dataset.claimCheck;
              if (cid && !spansById.has(cid)) spansById.set(cid, span);
            }
          }
        }
        if (spansById.size > 0) {
          const seenIds = new Set<string>();
          for (const claim of claims) {
            if (seenIds.has(claim.check.id)) {
              duplicateIds ??= new Set();
              duplicateIds.add(claim.check.id);
            } else {
              seenIds.add(claim.check.id);
            }
          }
        } else {
          spansById = null;
        }
      }
      for (const claim of claims) {
        const state = markOf(claim);
        const markKey = markKeyOf(editor.state, claim);
        const key = `claim:${markKey}`;
        const was = movedIn(claim, key) ? undefined : measuredBefore.get(key);
        // A key passes to the check's next sentence once its first is gone (`markKeyOf`).
        const before = was?.claim?.place?.blockId === claim.place?.blockId ? was : undefined;
        let place: Pick<
          Measured,
          "middle" | "lineTop" | "lineBottom" | "startLeft" | "inlineLeft" | "spanEl"
        > | null = null;
        if (before) {
          const shiftY =
            heightShift !== null
              ? (heightShift.shiftByKey.get(key) ?? 0)
              : deltaShift !== null && claim.sentence.from >= deltaShift.to
                ? deltaShift.deltaY
                : 0;
          place =
            shiftY === 0
              ? before
              : {
                  middle: before.middle + shiftY,
                  lineTop: before.lineTop + shiftY,
                  lineBottom: before.lineBottom + shiftY,
                  startLeft: before.startLeft,
                  inlineLeft: before.inlineLeft,
                  spanEl: before.spanEl ?? null,
                };
        } else if (heightShift) {
          const read = heightShift.readByKey.get(key);
          if (read) {
            place = {
              middle: (read.box.top + read.box.bottom) / 2,
              lineTop: read.box.top,
              lineBottom: read.box.bottom,
              startLeft: read.box.at,
              inlineLeft: null,
              spanEl: read.spanEl,
            };
          }
        }
        if (!place) {
          let coords: SentenceBox | null = null;
          let measuredSpan: HTMLElement | null = null;
          if (
            spansById &&
            claim.kind !== "chart" &&
            claim.from === claim.sentence.from &&
            markKey === claim.check.id &&
            !duplicateIds?.has(claim.check.id)
          ) {
            const span = spansById.get(claim.check.id);
            const first = span?.getClientRects()[0];
            if (span && first && first.width > 1 && first.height > 1) {
              coords = { top: first.top, bottom: first.bottom, at: first.left };
              measuredSpan = span;
            }
          }
          if (!coords) {
            try {
              coords = folded
                ? endOfSentence(editor, claim.sentence.to)
                : startOfSentence(editor, claim.sentence.from, claim.sentence.to);
            } catch {
              continue;
            }
          }
          if (!coords) continue;
          if (keepBoxes) {
            const target = targetAt(claim.sentence.from);
            if (target) cacheTargetBoxes(target);
          }
          place = {
            middle: (coords.top + coords.bottom) / 2 - rect.top,
            lineTop: coords.top - rect.top,
            lineBottom: coords.bottom - rect.top,
            startLeft: folded ? 0 : coords.at,
            inlineLeft: folded ? Math.round(coords.at - rect.left + INLINE_GAP) : null,
            spanEl: measuredSpan,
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
          spanEl: place.spanEl ?? null,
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
        if (cachedGap === null) {
          cachedGap =
            Number.parseFloat(getComputedStyle(column).getPropertyValue("--check-gap")) || 8;
        }
        const room: MarginRoom = {
          gap: cachedGap,
          edge: marginCheckEdge(column, pane?.right, rect),
        };
        next = placeMargins(measured, room, widths.current);
        margin.current = { marks: measured, room };
      }
      // All newly landed marks fade in together with no cascade (DESIGN.md, Motion).
      if (motionMode() === "on") {
        for (const mark of next) {
          if (revealing.has(mark.key)) reveals.current.set(`${mark.key}:${mark.state}`, 0);
        }
      }
      for (const mark of next)
        mark.delay = reveals.current.get(`${mark.key}:${mark.state}`) ?? null;
      applyPositions(next);
      lastMeasuredDomRect = nextDomRect;
      setMarks((drawn) => (sameMarkContent(drawn, next) ? drawn : next));
      stopMotion?.();
      stopMotion = afterMotion(() => request());
      if (!keepBoxes && claims.length > 0) {
        clearTimeout(warmBoxesTimer);
        warmBoxesTimer = window.setTimeout(() => {
          warmBoxesTimer = undefined;
          // Do not record post-edit heights while a measurement frame is pending.
          if (editor.isDestroyed || frame !== 0 || touched.size > 0) return;
          // Include `.tableWrapper` (what `nodeDOM(tableAt)` returns) so the first edit or check
          // landing in a table hits `boxes` instead of triggering a full re-measure (#3943).
          for (const el of editor.view.dom.querySelectorAll<HTMLElement>(
            "p, h1, h2, h3, h4, h5, h6, pre, blockquote, .tableWrapper, table, tr, td, th",
          )) {
            if (!boxes.has(el)) {
              const r = el.getBoundingClientRect();
              boxes.set(el, { width: r.width, height: r.height, checked: true });
            }
          }
        }, 150);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const request = () => {
      all = true;
      schedule();
    };
    const onFontsDone = () => {
      widthSnapshots.current.clear();
      request();
    };
    if (
      shownClaims(editor.state).length > 0 &&
      editor.view.dom.getBoundingClientRect().height > 0
    ) {
      measure();
    } else {
      request();
    }

    const recordTarget = (target: TouchedTarget) => {
      const dom = target.kind === "tableCell" ? target.cellDom : target.dom;
      touched.set(dom, target);
    };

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
      for (const [dom, target] of touched) {
        if (target.kind === "block") {
          touched.set(dom, { ...target, at: transaction.mapping.map(target.at) });
        } else {
          touched.set(dom, {
            ...target,
            cellAt: transaction.mapping.map(target.cellAt),
            rowAt: transaction.mapping.map(target.rowAt),
            tableAt: transaction.mapping.map(target.tableAt),
          });
        }
      }
      const changed = textBlocksChanged(transaction.before, transaction.doc);
      const targets = changed?.map(targetAt) ?? [null];
      if (targets.some((target) => target === null)) {
        if (!all && !foldedNow.current && last.size > 0) {
          touched.clear();
          heightChanged = true;
          structuralChange = true;
          schedule();
        } else {
          request();
        }
        return;
      }
      for (const target of targets) if (target) recordTarget(target);
      schedule();
    };
    editor.on("transaction", onTransaction);
    const resizes = new ResizeObserver(() => {
      const next = editor.view.dom.getBoundingClientRect();
      if (!domRect) {
        domRect = next;
        return;
      }
      if (!samePx(next.width, domRect.width)) {
        domRect = next;
        request();
        return;
      }
      if (!samePx(next.height, domRect.height)) {
        domRect = next;
        if (touched.size === 0) {
          heightChanged = true;
          schedule();
        }
      }
    });
    resizes.observe(editor.view.dom);
    // A Note's pane can change width with no edit at all: a group opens beside it, the assistant
    // shows, the splitter moves. The measure stays 680px, so nothing above moves; the room the
    // marks stand in does, and their places have to follow.
    const pane = editor.view.dom.closest(".mind-column");
    let paneWidth: number | null = null;
    const paneResizes = new ResizeObserver(() => {
      const width = pane ? mindColumnWidth(pane) : 0;
      if (paneWidth === null) {
        paneWidth = width;
        return;
      }
      if (Math.abs(width - paneWidth) < 0.5) return;
      paneWidth = width;
      cachedGap = null;
      request();
    });
    if (pane) paneResizes.observe(pane);
    // React draws node views after the transaction; Answers stream in; KaTeX renders.
    const targetOf = (node: Node) => {
      const target = targetAt(editor.view.posAtDOM(node, 0));
      if (!target) return null;
      const dom = target.kind === "tableCell" ? target.cellDom : target.dom;
      return dom.contains(node) ? target : null;
    };
    const isTouchedDescendant = (node: Node): boolean => {
      if (touched.size === 0) return false;
      const root = editor.view.dom;
      let cur: HTMLElement | null = node instanceof HTMLElement ? node : node.parentElement;
      while (cur && cur !== root) {
        if (touched.has(cur)) return true;
        cur = cur.parentElement;
      }
      return false;
    };
    const nonLayoutRootClassChange = (record: MutationRecord): boolean => {
      if (
        record.target !== editor.view.dom ||
        record.type !== "attributes" ||
        record.attributeName !== "class"
      )
        return false;
      const before = new Set((record.oldValue ?? "").split(/\s+/).filter(Boolean));
      const after = new Set(
        (editor.view.dom.getAttribute("class") ?? "").split(/\s+/).filter(Boolean),
      );
      for (const cls of new Set([...before, ...after])) {
        if (before.has(cls) === after.has(cls)) continue;
        if (cls !== "ProseMirror-focused" && cls !== "ProseMirror-hideselection") return false;
      }
      return true;
    };
    const mutations = new MutationObserver((records) => {
      const seenTargets = new Set<Node>();
      for (const record of records) {
        if (!mayMoveMarks(record) || nonLayoutRootClassChange(record)) continue;
        if (seenTargets.has(record.target)) continue;
        seenTargets.add(record.target);
        if (isTouchedDescendant(record.target)) continue;
        const target = targetOf(record.target);
        if (!target) {
          if (!all && !foldedNow.current && last.size > 0) {
            touched.clear();
            heightChanged = true;
            structuralChange = true;
            schedule();
          } else {
            request();
          }
          return;
        }
        recordTarget(target);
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
    document.fonts.addEventListener("loadingdone", onFontsDone);
    if (document.fonts.status !== "loaded") void document.fonts.ready.then(onFontsDone);
    const stopEarly = useEarlyChecks.subscribe((now, before) => {
      if (now.byMind[mind.id] !== before.byMind[mind.id]) request();
    });
    const stopCards = useChangeCardsLayout.subscribe((now, before) => {
      if (now.byMind[mind.id]?.beside !== before.byMind[mind.id]?.beside) request();
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(warmBoxesTimer);
      stopMotion?.();
      stopEarly();
      stopCards();
      editor.off("transaction", onTransaction);
      resizes.disconnect();
      paneResizes.disconnect();
      mutations.disconnect();
      document.fonts.removeEventListener("loadingdone", onFontsDone);
    };
  }, [editor, mind.id, applyPositions]);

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

  // Single shared interaction state & event delegation for all marks in this Note (#3943).
  const interactionsRef = useRef(new Map<string, MarkInteraction>());
  const hoveredKeyRef = useRef<string | null>(null);
  const [byKeyboardId, setByKeyboardId] = useState<string | null>(null);
  const marksByKeyRef = useRef(new Map<string, Mark>());
  const nextMarksByKey = new Map<string, Mark>();
  for (const mark of marks) {
    if (mark.claim !== null) nextMarksByKey.set(mark.key.slice("claim:".length), mark);
  }
  marksByKeyRef.current = nextMarksByKey;

  const ensureInteraction = useCallback((id: string): MarkInteraction => {
    let inter = interactionsRef.current.get(id);
    if (!inter) {
      inter = {
        askers: new Set<string>(),
        timer: undefined,
        mounted: true,
        sourcePickerOpen: false,
        enteredFromMark: false,
        openedByKeyboard: false,
        stopKeyboardTakesOver: null,
      };
      interactionsRef.current.set(id, inter);
    }
    return inter;
  }, []);

  const dropPointerFor = useCallback(
    (id: string) => {
      const inter = interactionsRef.current.get(id);
      if (!inter?.mounted) return;
      const hadPointer = inter.askers.delete("pointer");
      const hadCard = inter.askers.delete("card");
      if (!hadPointer && !hadCard) return;
      inter.stopKeyboardTakesOver?.();
      inter.stopKeyboardTakesOver = null;
      window.clearTimeout(inter.timer);
      const wanted = inter.askers.size > 0;
      if (wanted) setPeekingClaim(place, id);
      else closePeekingClaim(place, id);
      const kbOnly =
        wanted && [...inter.askers].every((each) => each === "focus" || each === "card-focus");
      setByKeyboardId((prev) => (kbOnly ? id : prev === id ? null : prev));
    },
    [place],
  );

  const holdFor = useCallback(
    (id: string, source: string, on: boolean, now = false) => {
      const inter = on ? ensureInteraction(id) : interactionsRef.current.get(id);
      if (!inter?.mounted) return;
      if (on) inter.askers.add(source);
      else if (!inter.askers.delete(source)) return;
      const hasPointer = inter.askers.has("pointer") || inter.askers.has("card");
      if (hasPointer && !inter.stopKeyboardTakesOver) {
        inter.stopKeyboardTakesOver = onKeyboardTakesOver((taker) => {
          if (taker !== markButtonFor(layer.current, id)) dropPointerFor(id);
        });
      } else if (!hasPointer && inter.stopKeyboardTakesOver) {
        inter.stopKeyboardTakesOver();
        inter.stopKeyboardTakesOver = null;
      }
      window.clearTimeout(inter.timer);
      const wanted = inter.askers.size > 0;
      const settle = () => {
        if (!inter.mounted) return;
        if (wanted) setPeekingClaim(place, id);
        else closePeekingClaim(place, id);
        const kbOnly =
          wanted && [...inter.askers].every((each) => each === "focus" || each === "card-focus");
        setByKeyboardId((prev) => (kbOnly ? id : prev === id ? null : prev));
      };
      if (now) settle();
      else inter.timer = window.setTimeout(settle, wanted ? SHOW_MS : HIDE_MS);
    },
    [place, ensureInteraction, dropPointerFor],
  );

  const dismissFor = useCallback(
    (id: string) => {
      const inter = interactionsRef.current.get(id);
      if (inter) {
        inter.askers.clear();
        inter.stopKeyboardTakesOver?.();
        inter.stopKeyboardTakesOver = null;
        window.clearTimeout(inter.timer);
        inter.openedByKeyboard = false;
        inter.enteredFromMark = false;
      }
      closeOpenClaim(place, id);
      closePeekingClaim(place, id);
      setClaimFocus(place, null);
      setByKeyboardId((prev) => (prev === id ? null : prev));
    },
    [place],
  );

  useEffect(() => {
    ensureListening();
    const map = interactionsRef.current;
    return () => {
      for (const [id, inter] of map) {
        inter.mounted = false;
        inter.askers.clear();
        inter.stopKeyboardTakesOver?.();
        inter.stopKeyboardTakesOver = null;
        window.clearTimeout(inter.timer);
        closePeekingClaim(place, id);
      }
      map.clear();
    };
  }, [place]);

  const activeMarkId = openId ?? peekingId;
  const prevActiveIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevActiveIdRef.current;
    if (prev && prev !== activeMarkId) {
      const inter = interactionsRef.current.get(prev);
      if (inter) {
        inter.askers.clear();
        inter.stopKeyboardTakesOver?.();
        inter.stopKeyboardTakesOver = null;
        window.clearTimeout(inter.timer);
        inter.openedByKeyboard = false;
        inter.enteredFromMark = false;
      }
      setByKeyboardId((cur) => (cur === prev ? null : cur));
    }
    prevActiveIdRef.current = activeMarkId;
  }, [activeMarkId]);

  const prevLiveKeysRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const liveKeys = new Set<string>();
    for (const mark of marks) {
      if (mark.claim !== null) liveKeys.add(mark.key.slice("claim:".length));
    }
    const interactions = interactionsRef.current;
    for (const id of prevLiveKeysRef.current) {
      if (liveKeys.has(id)) continue;
      closePeekingClaim(place, id);
      const inter = interactions.get(id);
      if (inter) {
        inter.mounted = false;
        inter.askers.clear();
        inter.stopKeyboardTakesOver?.();
        inter.stopKeyboardTakesOver = null;
        window.clearTimeout(inter.timer);
        interactions.delete(id);
      }
    }
    for (const [id, inter] of interactions) {
      if (liveKeys.has(id)) continue;
      inter.mounted = false;
      inter.askers.clear();
      inter.stopKeyboardTakesOver?.();
      inter.stopKeyboardTakesOver = null;
      window.clearTimeout(inter.timer);
      closePeekingClaim(place, id);
      interactions.delete(id);
    }
    prevLiveKeysRef.current = liveKeys;
    setQuotedByKey((prev) => {
      let pruned = false;
      for (const id of prev.keys()) {
        if (!liveKeys.has(id)) {
          pruned = true;
          break;
        }
      }
      if (!pruned) return prev;
      const next = new Map<string, QuotedWordsOnPage>();
      for (const [id, value] of prev) {
        if (liveKeys.has(id)) next.set(id, value);
      }
      return next;
    });
  }, [marks, place]);
  useEffect(
    () => () => {
      for (const id of prevLiveKeysRef.current) closePeekingClaim(place, id);
    },
    [place],
  );

  const openMark = activeMarkId ? (nextMarksByKey.get(activeMarkId) ?? null) : null;
  const openClaim = openMark?.claim && openMark.claim.kind !== "chart" ? openMark.claim : null;
  const [, setOpenAnchorTick] = useState(0);
  const openButton = openClaim && activeMarkId ? markButtonFor(layer.current, activeMarkId) : null;
  useLayoutEffect(() => {
    if (openClaim && activeMarkId && !openButton && markButtonFor(layer.current, activeMarkId)) {
      setOpenAnchorTick((n) => n + 1);
    }
  }, [openClaim, activeMarkId, openButton]);

  const activeHold = useCallback(
    (source: string, on: boolean, now = false) => {
      if (activeMarkId) holdFor(activeMarkId, source, on, now);
    },
    [activeMarkId, holdFor],
  );
  const activeDismiss = useCallback(() => {
    if (activeMarkId) dismissFor(activeMarkId);
  }, [activeMarkId, dismissFor]);
  const activeSourcePickerChanged = useCallback(
    (pickerOpen: boolean) => {
      if (!activeMarkId) return;
      const inter = pickerOpen
        ? ensureInteraction(activeMarkId)
        : interactionsRef.current.get(activeMarkId);
      if (!inter || inter.sourcePickerOpen === pickerOpen) return;
      inter.sourcePickerOpen = pickerOpen;
      holdFor(activeMarkId, "source-picker", pickerOpen);
    },
    [activeMarkId, ensureInteraction, holdFor],
  );
  const returnToNote = useCallback(() => {
    if (editor.isDestroyed || !editor.view.dom.checkVisibility()) return;
    editor.view.focus();
  }, [editor]);

  const liveClaimFor = (mark: Mark): ShownClaim | null => {
    if (!mark.claim) return null;
    const id = mark.key.slice("claim:".length);
    const now = claimNow(editor.state, id, mark.claim);
    return readsTheSame(now, mark.claim) ? now : mark.claim;
  };

  const buttonTarget = (target: EventTarget | null): HTMLButtonElement | null =>
    target instanceof Element ? target.closest<HTMLButtonElement>("button[data-mark-key]") : null;

  const quotedWatchers = useMemo(() => {
    if (readOnly) return [];
    const found: {
      id: string;
      asks: ReturnType<typeof markDisplayInfo>["quotedAsks"];
    }[] = [];
    for (const mark of marks) {
      if (!mark.claim || mark.claim.kind === "chart") continue;
      const state = mark.claim.shown.state;
      if (state !== "supported" && !foundElsewhere(mark.claim)) continue;
      const id = mark.key.slice("claim:".length);
      if (id === activeMarkId) continue;
      const info = markDisplayInfo(editor, mark.claim, readOnly, quotedByKey.get(id));
      if (info.quotedAsks.length > 0) found.push({ id, asks: info.quotedAsks });
    }
    return found;
  }, [marks, activeMarkId, editor, readOnly, quotedByKey]);

  const markElement = (mark: Mark) => {
    if (mark.claim === null) {
      return <EarlyMark key={mark.key} style={{ top: mark.top, left: mark.left }} />;
    }
    const id = mark.key.slice("claim:".length);
    const isOpen = mark.claim.kind !== "chart" && (openId === id || peekingId === id);
    return (
      <MarginClaimButton
        key={mark.key}
        markKey={id}
        claim={mark.claim}
        editor={editor}
        open={isOpen}
        guided={mark.claim.shown.state === "contradicted" && mistakeGuideActive}
        fixingBy={readOnly ? null : (fixingByMind?.get(mark.claim.check.id) ?? null)}
        readOnly={readOnly}
        t={t}
        reveal={mark.delay !== null}
        style={
          mark.delay !== null
            ? ({ "--reveal-delay": `${mark.delay}ms` } as CSSProperties)
            : undefined
        }
        inline={mark.inline}
        shown={mark.shown}
        selected={mark.selected}
        quotedOnPage={quotedByKey.get(id)}
      />
    );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: event delegation for the margin's interactive check mark buttons (#3943).
    <div
      ref={layer}
      className="margin-checks"
      data-testid="margin-checks"
      data-editor-focus={editorFocused || undefined}
      data-held-selection={selectionHeld || undefined}
      onMouseDown={(event) => {
        if (buttonTarget(event.target)) event.preventDefault();
      }}
      onPointerOver={(event) => {
        const key = buttonTarget(event.target)?.dataset.markKey ?? null;
        if (key === hoveredKeyRef.current) return;
        if (hoveredKeyRef.current) holdFor(hoveredKeyRef.current, "pointer", false);
        hoveredKeyRef.current = key;
        if (key && pointerMayAsk()) holdFor(key, "pointer", true);
      }}
      onPointerMove={(event) => {
        const key = buttonTarget(event.target)?.dataset.markKey ?? null;
        if (key && pointerMayAsk()) {
          hoveredKeyRef.current = key;
          holdFor(key, "pointer", true);
        }
      }}
      onPointerOut={(event) => {
        const nextKey = buttonTarget(event.relatedTarget)?.dataset.markKey ?? null;
        if (nextKey === hoveredKeyRef.current) return;
        if (hoveredKeyRef.current) {
          holdFor(hoveredKeyRef.current, "pointer", false);
          hoveredKeyRef.current = null;
        }
      }}
      onFocus={(event) => {
        const btn = buttonTarget(event.target);
        const key = btn?.dataset.markKey;
        if (!btn || !key) return;
        const inter = interactionsRef.current.get(key);
        if (inter) inter.enteredFromMark = false;
        if (isQuietFocus(btn) || cameBack(event.nativeEvent)) return;
        if (btn.matches(":focus-visible")) keyboardTakesOver(btn);
        holdFor(key, "focus", true, true);
      }}
      onBlur={(event) => {
        const key = buttonTarget(event.target)?.dataset.markKey;
        if (!key) return;
        holdFor(key, "focus", false, goingElsewhere(event.relatedTarget, cardRef.current));
      }}
      onKeyDown={(event) => {
        const key = buttonTarget(event.target)?.dataset.markKey;
        if (!key || event.nativeEvent.isComposing) return;
        const mark = marksByKeyRef.current.get(key);
        const claim = mark ? liveClaimFor(mark) : null;
        if (!claim || claim.kind === "chart") return;
        const accept = acceptKeyed(
          event.nativeEvent,
          key === activeMarkId ? cardRef.current : null,
        );
        if (accept) {
          event.preventDefault();
          if (!event.repeat) accept.click();
          return;
        }
        if (!isSpaceKey(event) && !(event.key === "Enter" && !event.shiftKey)) return;
        event.preventDefault();
        if (event.repeat) return;
        ensureInteraction(key).enteredFromMark = true;
        holdFor(key, "focus", true, true);
        setClaimFocus(place, key);
        if (claim.shown.state === "contradicted")
          useAppStore.getState().updateGettingStarted({ mistakeSeen: true });
      }}
      onKeyUp={(event) => {
        if (buttonTarget(event.target) && isSpaceKey(event)) event.preventDefault();
      }}
      onClick={(event) => {
        const key = buttonTarget(event.target)?.dataset.markKey;
        if (!key) return;
        const mark = marksByKeyRef.current.get(key);
        const claim = mark ? liveClaimFor(mark) : null;
        if (!claim) return;
        if (claim.kind === "chart") {
          void openFigureSchedule(mind.id).catch(useAppStore.getState().reportError);
          return;
        }
        if (event.detail === 0) setClaimFocus(place, key);
        setOpenClaim(place, key);
        if (claim.shown.state === "contradicted")
          useAppStore.getState().updateGettingStarted({ mistakeSeen: true });
      }}
      onAnimationEnd={(event) => {
        const btn = buttonTarget(event.target);
        const key = btn?.dataset.markKey;
        if (!btn || !key || event.target !== btn) return;
        const mark = marksByKeyRef.current.get(key);
        if (!mark || mark.delay === null) return;
        reveals.current.delete(`${mark.key}:${mark.state}`);
        setMarks((drawn) =>
          drawn.map((each) =>
            each.key === mark.key && each.state === mark.state ? { ...each, delay: null } : each,
          ),
        );
      }}
    >
      <OpinionCard editor={editor} mindId={mind.id} doc={mind.doc} />
      {focusedFigure && layerReady && layer.current && (
        <ClaimOutline
          editor={editor}
          layer={layer.current}
          rangeOf={() => figurePlace(editor.state.doc, focusedFigure)}
        />
      )}
      {marks.map((mark) => markElement(mark))}
      {quotedWatchers.map(({ id, asks }) => (
        <QuotedWordsWatcher
          key={id}
          asks={asks}
          mindId={mind.id}
          onChange={(onPage) =>
            setQuotedByKey((prev) => {
              if (prev.get(id) === onPage) return prev;
              const next = new Map(prev);
              next.set(id, onPage);
              return next;
            })
          }
        />
      ))}
      {openClaim && activeMarkId && openButton && (
        <OpenClaimPopover
          key={activeMarkId}
          given={openClaim}
          markKey={activeMarkId}
          editor={editor}
          mindId={mind.id}
          doc={mind.doc}
          place={place}
          button={openButton}
          readOnly={readOnly}
          pinned={openId === activeMarkId}
          requestedFocus={focusId === activeMarkId}
          fixingBy={readOnly ? null : (fixingByMind?.get(openClaim.check.id) ?? null)}
          byKeyboard={byKeyboardId === activeMarkId}
          t={t}
          cardRef={cardRef}
          interaction={ensureInteraction(activeMarkId)}
          hold={activeHold}
          dismiss={activeDismiss}
          sourcePickerChanged={activeSourcePickerChanged}
          returnToNote={returnToNote}
        />
      )}
    </div>
  );
}
