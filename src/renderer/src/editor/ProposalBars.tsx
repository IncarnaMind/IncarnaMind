import { autoUpdate } from "@floating-ui/dom";
import { type Editor, isMacOS } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { actOnAppliedEdit, type HeldReason, heldReasonOf } from "../appliedEdits";
import {
  CheckLineIcon,
  ChevronLeftLineIcon,
  ChevronRightLineIcon,
  CloseLineIcon,
  PencilLineIcon,
} from "../components/icons";
import { drawnNoteAskBox, watchDrawnNoteAskBox } from "../components/noteAsk/noteAskBox";
import { regenerateChange, resolveProposalsIn, speak, useEdits } from "../editWithAi";
import { useLanguage, useT } from "../i18n";
import { useReviewPanes } from "../reviewPane";
import { useAppStore } from "../store";
import { isAppliedAction, redrawAppliedLine } from "./appliedEditLine";
import { type ChangeBarBox, changeBarPlace, footBarPlace } from "./changeBarPlace";
import {
  changeReason,
  clearHovered,
  editorDoc,
  keepShownChange,
  outsideAgentOf,
  type PendingProposal,
  pendingAtSelection,
  pendingIn,
  shownProposal,
  sourcesRemoved,
  theirChange,
} from "./proposalReview";
import { redrawProposalRewrites, toggleProposalOriginal } from "./proposalRewrites";
import { madeByLine, namesList } from "./theirChanges";
import { type SentenceRange, uncitedSentences } from "./uncitedSentences";
import { withKeys } from "./withShortcut";

const LEAVE_MS = 300;
const SPOKEN_CHARACTERS = 120;

const spokenText = (text: string) => {
  const flat = text.replace(/￼/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > SPOKEN_CHARACTERS ? `${flat.slice(0, SPOKEN_CHARACTERS - 1)}…` : flat;
};

function visibleProposalTarget(
  editor: Editor,
  proposal: Pick<PendingProposal, "from" | "to" | "ranges">,
): {
  range: PendingProposal["ranges"][number] | Pick<PendingProposal, "from" | "to">;
  pos: number;
} {
  const { doc } = editor.state;
  const ranges = proposal.ranges.length > 0 ? proposal.ranges : [proposal];
  for (const range of ranges) {
    if ("node" in range && range.node) {
      return { range, pos: Math.max(0, Math.min(range.from, doc.content.size)) };
    }
    let found: number | null = null;
    doc.nodesBetween(range.from, range.to, (node, nodePos) => {
      if (found !== null) return false;
      if (!node.isText) return true;
      const start = Math.max(nodePos, range.from);
      const end = Math.min(nodePos + node.nodeSize, range.to);
      const probe = start < end ? start + 1 : start;
      const dom = editor.view.domAtPos(probe).node;
      const element = dom instanceof Element ? dom : dom.parentElement;
      if (element && element.getClientRects().length > 0) {
        found = start;
        return false;
      }
      return true;
    });
    if (found !== null) return { range, pos: found };
  }
  const first = ranges[0] ?? proposal;
  return { range: first, pos: Math.max(0, Math.min(first.from, doc.content.size)) };
}

/** Places the cursor in `proposal`, scrolls it into view, and optionally focuses the editor. */
export function focusProposal(
  editor: Editor,
  proposal: Pick<PendingProposal, "from" | "to" | "ranges">,
  { focusEditor = true }: { focusEditor?: boolean } = {},
): void {
  if (editor.isDestroyed) return;
  const { doc } = editor.state;
  const { range: first, pos } = visibleProposalTarget(editor, proposal);
  const node = doc.nodeAt(pos);
  const selection =
    "node" in first && first.node && node
      ? node.isAtom || !node.isTextblock
        ? NodeSelection.create(doc, pos)
        : TextSelection.near(doc.resolve(Math.min(pos + 1, doc.content.size)))
      : TextSelection.near(doc.resolve(pos));
  if (focusEditor) editor.view.focus();
  editor.view.dispatch(editor.state.tr.setSelection(selection));
  const scroller = editor.view.dom.closest<HTMLElement>(".mind-scroller");
  if (scroller) {
    const coords = editor.view.coordsAtPos(selection.from);
    const view = scroller.getBoundingClientRect();
    const targetY = view.top + view.height * 0.35;
    scroller.scrollTop += coords.top - targetY;
  }
}

export function ProposalBars({ editor, mindId }: { editor: Editor; mindId: string }) {
  useEffect(() => {
    const dom = editor.view.dom;
    const buttonOf = (event: Event) =>
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(
            "[data-proposal-regenerate], [data-proposal-reject], [data-applied-action], [data-change-original]",
          )
        : null;
    const press = (event: MouseEvent) => {
      if (buttonOf(event)) event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      const button = buttonOf(event);
      if (!button || repeated(event)) return;
      event.preventDefault();
      const original = button.dataset.changeOriginal;
      if (original) {
        toggleProposalOriginal(editor, original);
        return;
      }
      const applied = button.dataset.appliedAction;
      if (applied && isAppliedAction(applied)) {
        actOnAppliedEdit(editor, applied);
        if (!editor.isDestroyed) editor.commands.focus();
        return;
      }
      const rejected = button.dataset.proposalReject;
      if (rejected) {
        resolveProposalsIn(editor, mindId, [rejected], "reject");
        if (!editor.isDestroyed) editor.commands.focus();
        return;
      }
      const proposal = pendingIn(editor.state).find(
        (each) => each.id === button.dataset.proposalRegenerate,
      );
      const doc = editorDoc(editor);
      if (proposal && doc) void regenerateChange(editor, mindId, doc, proposal);
    };
    dom.addEventListener("mousedown", press);
    dom.addEventListener("click", click);
    return () => {
      dom.removeEventListener("mousedown", press);
      dom.removeEventListener("click", click);
    };
  }, [editor, mindId]);

  const language = useLanguage();
  useEffect(() => {
    redrawAppliedLine(editor, language);
    redrawProposalRewrites(editor);
  }, [editor, language]);

  return <TheirChangesBar editor={editor} mindId={mindId} />;
}

/** Mounted after the editor body so Tab from a waiting change reaches the control and foot bar. */
export function ProposalControls({ editor, mindId }: { editor: Editor; mindId: string }) {
  return (
    <>
      <ChangeBar editor={editor} mindId={mindId} />
      <WaitingChangesFootBar editor={editor} mindId={mindId} />
      <Spoken editor={editor} mindId={mindId} />
    </>
  );
}

const repeated = (event: MouseEvent) => event.detail > 1;

interface Theirs {
  count: number;
  authors: (string | null)[];
}

function TheirChangesBar({ editor, mindId }: { editor: Editor; mindId: string }) {
  const t = useT();
  const reviewing = useReviewPanes((state) => state.panes[mindId] !== undefined);
  const theirs = useEditorState({
    editor,
    selector: ({ editor: current }): Theirs => {
      const result: Theirs = { count: 0, authors: [] };
      for (const each of pendingIn(current.state)) {
        if (!each.theirs) continue;
        const author = theirChange(current, each)?.author ?? null;
        result.count++;
        if (!result.authors.includes(author)) result.authors.push(author);
      }
      return result;
    },
  });
  if (theirs.count === 0 || reviewing) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a region of the Mind, not a page landmark.
    <div
      role="region"
      aria-label={t("proposal.region.review")}
      data-testid="proposals-bar"
      className="proposals-bar"
    >
      <TheirChangesLine theirs={theirs} mindId={mindId} />
    </div>
  );
}

function TheirChangesLine({ theirs, mindId }: { theirs: Theirs; mindId: string }) {
  const t = useT();
  const language = useLanguage();
  const names = namesList(
    theirs.authors.map((author) => author ?? t("proposal.unknownAuthor")),
    language,
  );
  const said =
    theirs.count === 1
      ? t("review.line.one", { names })
      : t("review.line", { count: theirs.count, names });
  return (
    <div className="proposals-bar-line" data-testid="their-changes-line">
      <PencilLineIcon className="proposals-bar-icon" />
      <span data-testid="their-changes-count" title={said} className="min-w-0 truncate">
        {said}
      </span>
      <span aria-hidden="true" className="proposal-dot">
        ·
      </span>
      <button
        type="button"
        data-testid="their-changes-review"
        aria-label={t("review.title")}
        onClick={(event) => {
          if (!repeated(event.nativeEvent)) useReviewPanes.getState().open(mindId);
        }}
        className="proposal-action"
      >
        {t("review.open")}
      </button>
    </div>
  );
}

function useMadeBy(made: { author: string | null; date: string | null } | null): string | null {
  const t = useT();
  const language = useLanguage();
  return made ? madeByLine(made, t, language) : null;
}

interface Shown {
  id: string;
  index: number;
  count: number;
  from: number;
  to: number;
  end: number;
  ranges: PendingProposal["ranges"];
  dropped: number;
  citations: PendingProposal["citations"];
  made: { author: string | null; date: string | null } | null;
  held: HeldReason | null;
  uncited: SentenceRange[];
  reason: string | null;
  focused: boolean;
}

function changeBox(editor: Editor, from: number, to: number): ChangeBarBox | null {
  const start = editor.view.domAtPos(from);
  const end = editor.view.domAtPos(to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  let box: ChangeBarBox | null = null;
  for (const rect of range.getClientRects()) {
    if (rect.width < 1 || rect.height < 1) continue;
    box = box
      ? {
          left: Math.min(box.left, rect.left),
          top: Math.min(box.top, rect.top),
          right: Math.max(box.right, rect.right),
          bottom: Math.max(box.bottom, rect.bottom),
        }
      : { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  }
  return box;
}

const TEXT_BLOCK = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figcaption, td, th";

function blockAt(editor: Editor, pos: number): Element | null {
  for (const at of [pos, pos + 1, pos - 1]) {
    if (at < 0 || at > editor.state.doc.content.size) continue;
    const found = editor.view.domAtPos(at);
    const node = found.node instanceof Element ? found.node : found.node.parentElement;
    const block = node?.closest(TEXT_BLOCK);
    if (block) return block;
  }
  return null;
}

function lineHeightAt(editor: Editor, pos: number): number {
  const block = blockAt(editor, pos) ?? editor.view.dom;
  const line = Number.parseFloat(getComputedStyle(block).lineHeight);
  return Number.isFinite(line) && line > 0 ? line : 26;
}

function textRightOn(editor: Editor, from: number, to: number, band: ChangeBarBox): number {
  const first = blockAt(editor, from);
  if (!first) return band.right;
  const all = [...editor.view.dom.querySelectorAll(TEXT_BLOCK)];
  const start = all.indexOf(first);
  const found = blockAt(editor, to);
  const end = found ? all.indexOf(found) : start;
  let right = band.right;
  for (const block of all.slice(start, Math.max(start, end) + 1)) {
    const range = document.createRange();
    range.selectNodeContents(block);
    for (const rect of range.getClientRects()) {
      if (rect.width < 1 || rect.height < 1) continue;
      if (rect.top >= band.bottom || rect.bottom <= band.top) continue;
      right = Math.max(right, rect.right);
    }
  }
  return right;
}

function useBarPlace(
  editor: Editor,
  bar: RefObject<HTMLDivElement | null>,
  change: { from: number; to: number; end: number; focused: boolean } | null,
  {
    compact,
    canCompact,
    fullWidth,
    notesKey,
    onCompactChange,
  }: {
    compact: boolean;
    canCompact: boolean;
    fullWidth: RefObject<number | null>;
    notesKey: string;
    onCompactChange: (next: boolean) => void;
  },
): void {
  useLayoutEffect(() => {
    const element = bar.current;
    if (!change || !element || editor.isDestroyed) return;
    element.dataset.notesKey = notesKey;
    const place = () => {
      if (editor.isDestroyed) return;
      const box = changeBox(editor, change.from, change.end);
      const pageOf = editor.view.dom.closest(".mind-tab-page");
      const page = pageOf?.getBoundingClientRect();
      if (!box || !page) return;
      const barOfChanges = editor.view.dom
        .closest(".mind-editor-frame")
        ?.querySelector(".proposals-bar")
        ?.getBoundingClientRect();
      const footBar = pageOf?.querySelector(".changes-foot-bar")?.getBoundingClientRect();
      const input = pageOf ? drawnNoteAskBox(pageOf)?.getBoundingClientRect() : undefined;
      element.style.maxWidth = "";
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      const line = lineHeightAt(editor, change.from);
      const textRight = textRightOn(editor, change.from, change.end, box);
      const textColumn =
        editor.view.dom.closest(".mind-measure")?.getBoundingClientRect() ??
        editor.view.dom.getBoundingClientRect();
      const pageBox: ChangeBarBox = {
        left: page.left,
        top: Math.max(page.top, barOfChanges?.bottom ?? page.top),
        right: page.right,
        bottom: page.bottom,
      };
      const bottomLimit = Math.min(
        page.bottom,
        footBar ? footBar.top : page.bottom,
        input ? input.top : page.bottom,
      );
      const limits = {
        bottom: bottomLimit,
        textColumnLeft: textColumn.left,
      };
      if (!compact) {
        fullWidth.current = size.width;
        const probe = changeBarPlace(box, textRight, textColumn.right, pageBox, size, line, limits);
        if (probe.kind !== "beside" && canCompact) {
          onCompactChange(true);
          return;
        }
      } else if (fullWidth.current !== null) {
        const probe = changeBarPlace(
          box,
          textRight,
          textColumn.right,
          pageBox,
          { width: fullWidth.current, height: size.height },
          line,
          limits,
        );
        if (probe.kind === "beside") {
          onCompactChange(false);
          return;
        }
      }
      const inlineLimits = { ...limits, preferInline: compact };
      const at = changeBarPlace(
        box,
        textRight,
        textColumn.right,
        pageBox,
        size,
        line,
        inlineLimits,
      );
      element.style.maxWidth = `${at.maxWidth}px`;
      const wrapped = { width: element.offsetWidth, height: element.offsetHeight };
      const placed =
        wrapped.height === size.height && wrapped.width === size.width
          ? at
          : changeBarPlace(box, textRight, textColumn.right, pageBox, wrapped, line, inlineLimits);
      element.dataset.place = placed.kind;
      Object.assign(element.style, {
        left: `${placed.x}px`,
        top: `${placed.y}px`,
        visibility: "visible",
      });
    };
    const page = editor.view.dom.closest(".mind-tab-page");
    const stopFollowing = autoUpdate(editor.view.dom, element, place);
    const stopWatching = page ? watchDrawnNoteAskBox(page, place) : undefined;
    return () => {
      stopFollowing();
      stopWatching?.();
    };
  }, [editor, bar, change, compact, canCompact, fullWidth, notesKey, onCompactChange]);
}

function useFootBarPlace(
  editor: Editor,
  bar: RefObject<HTMLDivElement | null>,
  visible: boolean,
): void {
  useLayoutEffect(() => {
    const element = bar.current;
    if (!visible || !element || editor.isDestroyed) return;
    const place = () => {
      if (editor.isDestroyed) return;
      const pageOf = editor.view.dom.closest(".mind-tab-page");
      const page = pageOf?.getBoundingClientRect();
      if (!page) return;
      const pill = editor.view.dom
        .closest(".workbench")
        ?.querySelector("[data-ask-pill]")
        ?.getBoundingClientRect();
      const inputRect = pageOf ? drawnNoteAskBox(pageOf)?.getBoundingClientRect() : undefined;
      const inputBox: ChangeBarBox | null = inputRect
        ? {
            left: inputRect.left,
            top: inputRect.top,
            right: inputRect.right,
            bottom: inputRect.bottom,
          }
        : null;
      const pageBox: ChangeBarBox = {
        left: page.left,
        top: page.top,
        right: page.right,
        bottom: page.bottom,
      };
      element.style.maxWidth = "";
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      const placed = footBarPlace(
        pageBox,
        inputBox,
        size,
        pill ? Math.min(page.bottom, pill.top) : page.bottom,
      );
      element.style.maxWidth = `${placed.maxWidth}px`;
      const fitted = { width: element.offsetWidth, height: element.offsetHeight };
      const finalPlace =
        fitted.width === size.width && fitted.height === size.height
          ? placed
          : footBarPlace(
              pageBox,
              inputBox,
              fitted,
              pill ? Math.min(page.bottom, pill.top) : page.bottom,
            );
      Object.assign(element.style, {
        left: `${finalPlace.x}px`,
        top: `${finalPlace.y}px`,
        visibility: "visible",
      });
    };
    const page = editor.view.dom.closest(".mind-tab-page");
    const stopFollowing = autoUpdate(editor.view.dom, element, place);
    const stopWatching = page ? watchDrawnNoteAskBox(page, place) : undefined;
    return () => {
      stopFollowing();
      stopWatching?.();
    };
  }, [editor, bar, visible]);
}

function ChangeBar({ editor, mindId }: { editor: Editor; mindId: string }) {
  const t = useT();
  const language = useLanguage();
  const bar = useRef<HTMLDivElement>(null);
  const over = useRef(false);
  const focusedInside = useRef(false);
  const fullWidth = useRef<number | null>(null);
  const [compact, setCompact] = useState(false);
  const shown = useEditorState({
    editor,
    selector: ({ editor: current }): Shown | null => {
      const proposal = shownProposal(current.state);
      if (!proposal || proposal.outOfDate) return null;
      const all = pendingIn(current.state);
      const first = proposal.ranges[0] ?? proposal;
      const last = proposal.ranges.at(-1) ?? proposal;
      return {
        id: proposal.id,
        index: all.findIndex((each) => each.id === proposal.id) + 1,
        count: all.length,
        from: first.from,
        to: first.to,
        end: last.to,
        ranges: proposal.ranges,
        dropped: proposal.droppedCitations,
        citations: proposal.citations,
        made: proposal.theirs ? theirChange(current, proposal) : null,
        held: proposal.theirs ? null : heldReasonOf(current, proposal, mindId),
        uncited:
          !proposal.theirs && outsideAgentOf(current, proposal) !== null
            ? uncitedSentences(current.state.doc, proposal)
            : [],
        reason: proposal.theirs ? null : changeReason(current, proposal),
        focused: pendingAtSelection(current.state).some((each) => each.id === proposal.id),
      };
    },
  });
  const madeBy = useMadeBy(shown?.made ?? null);
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const kept = useAppStore((state) => state.keptCitationTexts);

  useEffect(() => {
    const dom = editor.view.dom;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!over.current && !focusedInside.current) clearHovered(editor);
      }, LEAVE_MS);
    };
    const move = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-proposal-id]")) clearTimeout(timer);
      else leave();
    };
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.key !== "Tab" ||
        event.shiftKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.isComposing
      ) {
        return;
      }
      if (editor.isDestroyed || pendingAtSelection(editor.state).length === 0) return;
      const { $from } = editor.state.selection;
      for (let d = $from.depth; d > 0; d--) {
        const name = $from.node(d).type.name;
        if (
          name === "tableCell" ||
          name === "tableHeader" ||
          name === "listItem" ||
          name === "taskItem"
        ) {
          return;
        }
      }
      const first = bar.current?.querySelector<HTMLElement>("button:not(:disabled)");
      if (!first) return;
      event.preventDefault();
      focusedInside.current = true;
      keepShownChange(editor.view);
      first.focus();
    };
    dom.addEventListener("mousemove", move);
    dom.addEventListener("mouseleave", leave);
    dom.addEventListener("keydown", keydown);
    return () => {
      clearTimeout(timer);
      dom.removeEventListener("mousemove", move);
      dom.removeEventListener("mouseleave", leave);
      dom.removeEventListener("keydown", keydown);
    };
  }, [editor]);

  const removedSources = shown ? sourcesRemoved(shown, documents, kept) : 0;
  const heldNote =
    shown?.held === "most-text"
      ? t("proposal.held.mostText")
      : shown?.held === "selection"
        ? t("proposal.held.selection")
        : null;
  const notesKey = shown
    ? `${shown.id}:${shown.uncited.length}:${shown.dropped}:${removedSources}:${madeBy ?? ""}:${heldNote ?? ""}:${language}`
    : "";
  const lastNotesKey = useRef(notesKey);
  useLayoutEffect(() => {
    if (lastNotesKey.current === notesKey) return;
    lastNotesKey.current = notesKey;
    fullWidth.current = null;
    setCompact(false);
  }, [notesKey]);

  const noteCount =
    (shown && shown.uncited.length > 0 ? 1 : 0) +
    (shown && shown.dropped > 0 ? 1 : 0) +
    (removedSources > 0 ? 1 : 0) +
    (madeBy ? 1 : 0) +
    (heldNote ? 1 : 0);

  useBarPlace(editor, bar, shown, {
    compact,
    canCompact: noteCount > 1,
    fullWidth,
    notesKey,
    onCompactChange: setCompact,
  });

  if (!shown) return null;
  const selectNextUncited = () => {
    if (editor.isDestroyed) return;
    const { uncited } = shown;
    const { from, to } = editor.state.selection;
    const at = uncited.findIndex((each) => each.from === from && each.to === to);
    const sentence = uncited[(at + 1) % uncited.length];
    if (!sentence) return;
    editor.chain().setTextSelection(sentence).scrollIntoView().run();
    editor.view.focus();
  };
  const resolve = (event: ReactMouseEvent, outcome: "accept" | "reject") => {
    if (repeated(event.nativeEvent)) return;
    over.current = false;
    focusedInside.current = false;
    resolveProposalsIn(editor, mindId, [shown.id], outcome);
    if (!editor.isDestroyed) editor.commands.focus();
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    focusedInside.current = false;
    focusProposal(editor, shown);
  };
  const keys = isMacOS()
    ? { accept: "⌘↵", reject: "⌘⌫" }
    : { accept: "Ctrl+Enter", reject: "Ctrl+Backspace" };
  const why = shown.reason ? t("proposal.why", { reason: shown.reason }) : null;
  // Check's notes come first so compact inline placement keeps the Check note and moves the held reason to tooltips.
  const notes: { key: string; node: ReactNode }[] = [];
  if (shown.uncited.length > 0) {
    notes.push({
      key: "uncited",
      node: (
        <button
          type="button"
          data-testid="change-bar-uncited"
          title={t("proposal.uncited.next")}
          onClick={selectNextUncited}
          className="change-bar-uncited"
        >
          {shown.uncited.length === 1
            ? t("proposal.uncited.one")
            : t("proposal.uncited", { count: shown.uncited.length })}
        </button>
      ),
    });
  }
  if (shown.dropped > 0) {
    notes.push({
      key: "drops",
      node: (
        <span data-testid="change-bar-drops" className="change-bar-drops">
          {shown.dropped === 1
            ? t("proposal.dropsCitations.one")
            : t("proposal.dropsCitations", { count: shown.dropped })}
        </span>
      ),
    });
  }
  if (removedSources > 0) {
    notes.push({
      key: "source-removed",
      node: (
        <span
          data-testid="change-bar-source-removed"
          title={t("proposal.sourceRemoved.why")}
          className="change-bar-drops"
        >
          {t("proposal.sourceRemoved")}
        </span>
      ),
    });
  }
  if (madeBy) {
    notes.push({
      key: "author",
      node: (
        <span data-testid="change-bar-author" className="change-bar-note" title={madeBy}>
          {madeBy}
        </span>
      ),
    });
  }
  if (heldNote) {
    notes.push({
      key: "held",
      node: (
        <span data-testid="change-bar-held" className="change-bar-note" title={heldNote}>
          {heldNote}
        </span>
      ),
    });
  }
  const visibleNotes = compact && notes.length > 1 ? notes.slice(0, 1) : notes;
  const heldInTooltip =
    heldNote && !visibleNotes.some((each) => each.key === "held") ? heldNote : null;
  const rejectTitle = heldInTooltip
    ? `${withKeys(t, t("proposal.reject"), keys.reject)} · ${heldInTooltip}`
    : withKeys(t, t("proposal.reject"), keys.reject);
  const acceptTitle = heldInTooltip
    ? `${withKeys(t, t("proposal.accept"), keys.accept)} · ${heldInTooltip}`
    : withKeys(t, t("proposal.accept"), keys.accept);
  return (
    // biome-ignore lint/a11y/useSemanticElements: floating toolbar for one waiting change.
    <div
      ref={bar}
      role="group"
      aria-label={t("proposal.position", { index: shown.index, count: shown.count })}
      data-testid="change-bar"
      data-proposal-id={shown.id}
      onMouseEnter={() => {
        over.current = true;
        keepShownChange(editor.view);
      }}
      onMouseLeave={() => {
        over.current = false;
        if (!focusedInside.current) clearHovered(editor);
      }}
      onFocus={() => {
        focusedInside.current = true;
        keepShownChange(editor.view);
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && bar.current?.contains(event.relatedTarget)) {
          return;
        }
        focusedInside.current = false;
        if (!over.current) clearHovered(editor);
      }}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => event.preventDefault()}
      title={why ?? undefined}
      className="change-bar"
      style={{ visibility: "hidden" }}
    >
      <div className="change-bar-row">
        {visibleNotes.length > 0 && (
          <div className="change-bar-notes">
            {visibleNotes.map(({ key, node }, index) => (
              <Fragment key={key}>
                {index > 0 && (
                  <span aria-hidden="true" className="proposal-dot">
                    ·
                  </span>
                )}
                {node}
              </Fragment>
            ))}
          </div>
        )}
        <div className="change-bar-actions">
          <button
            type="button"
            data-testid="change-reject"
            title={rejectTitle}
            aria-keyshortcuts={isMacOS() ? "Meta+Backspace" : "Control+Backspace"}
            onClick={(event) => resolve(event, "reject")}
            className="change-bar-btn change-bar-btn--quiet"
          >
            <CloseLineIcon className="change-bar-icon" />
            <span>{t("proposal.reject")}</span>
          </button>
          <button
            type="button"
            data-testid="change-accept"
            title={acceptTitle}
            aria-keyshortcuts={isMacOS() ? "Meta+Enter" : "Control+Enter"}
            onClick={(event) => resolve(event, "accept")}
            className="change-bar-btn change-bar-btn--primary"
          >
            <CheckLineIcon className="change-bar-icon" />
            <span>{t("proposal.accept")}</span>
          </button>
        </div>
      </div>
      {why && shown.focused && (
        <div data-testid="change-bar-why" className="change-bar-why" title={why}>
          {why}
        </div>
      )}
    </div>
  );
}

interface FootState {
  waiting: PendingProposal[];
  activeId: string | null;
  agents: string[];
  stale: boolean;
}

function WaitingChangesFootBar({ editor, mindId }: { editor: Editor; mindId: string }) {
  const t = useT();
  const language = useLanguage();
  const bar = useRef<HTMLDivElement>(null);
  const lastActiveId = useRef<string | null>(null);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }): FootState => {
      const waiting: PendingProposal[] = [];
      const agentNames: string[] = [];
      let allAgents = true;
      let stale = false;
      for (const each of pendingIn(current.state)) {
        if (each.theirs) continue;
        waiting.push(each);
        stale ||= each.outOfDate;
        const agent = outsideAgentOf(current, each);
        if (agent === null) allAgents = false;
        else if (!agentNames.includes(agent)) agentNames.push(agent);
      }
      const selected = pendingAtSelection(current.state).find((each) => !each.theirs) ?? null;
      const active = selected ?? shownProposal(current.state);
      const activeId = active && !active.theirs ? active.id : null;
      return {
        waiting,
        activeId,
        agents: allAgents ? agentNames : [],
        stale,
      };
    },
  });

  if (state.activeId !== null) lastActiveId.current = state.activeId;
  const visible = state.waiting.length >= 2;
  useFootBarPlace(editor, bar, visible);

  if (!visible) return null;

  const currentId = state.activeId ?? lastActiveId.current;
  const foundIndex = currentId ? state.waiting.findIndex((each) => each.id === currentId) : -1;
  const activeIndex = foundIndex >= 0 ? foundIndex : 0;
  const count = state.waiting.length;

  const step = (delta: -1 | 1) => {
    const nextIndex = (activeIndex + delta + count) % count;
    const target = state.waiting[nextIndex];
    if (!target) return;
    lastActiveId.current = target.id;
    clearHovered(editor);
    focusProposal(editor, target);
  };

  const resolveAll = (event: ReactMouseEvent, outcome: "accept" | "reject") => {
    if (repeated(event.nativeEvent)) return;
    resolveProposalsIn(
      editor,
      mindId,
      state.waiting.map((each) => each.id),
      outcome,
    );
    if (!editor.isDestroyed) editor.commands.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    const target = state.waiting[activeIndex] ?? state.waiting[0];
    if (target) focusProposal(editor, target);
  };

  const fromLabel =
    state.agents.length > 0
      ? t("proposal.foot.from", { names: namesList(state.agents, language) })
      : null;

  return (
    // biome-ignore lint/a11y/useSemanticElements: floating review bar above the Note input.
    <div
      ref={bar}
      role="region"
      aria-label={t("proposal.foot.label")}
      data-testid="changes-foot-bar"
      className="changes-foot-bar"
      onKeyDown={onKeyDown}
      style={{ visibility: "hidden" }}
    >
      <div className="changes-foot-nav">
        <button
          type="button"
          data-testid="changes-foot-prev"
          aria-label={t("proposal.foot.previous")}
          title={t("proposal.foot.previous")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(-1)}
          className="change-bar-nav-btn"
        >
          <ChevronLeftLineIcon className="change-bar-icon" />
        </button>
        <span data-testid="changes-foot-position" className="changes-foot-position">
          {t("proposal.foot.position", { index: activeIndex + 1, count })}
        </span>
        <button
          type="button"
          data-testid="changes-foot-next"
          aria-label={t("proposal.foot.next")}
          title={t("proposal.foot.next")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(1)}
          className="change-bar-nav-btn"
        >
          <ChevronRightLineIcon className="change-bar-icon" />
        </button>
      </div>
      {fromLabel && (
        <span data-testid="changes-foot-from" className="changes-foot-from" title={fromLabel}>
          {fromLabel}
        </span>
      )}
      <div className="change-bar-actions">
        <button
          type="button"
          data-testid="proposals-reject-all"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => resolveAll(event, "reject")}
          className="change-bar-btn change-bar-btn--quiet"
        >
          {t("proposal.rejectAll")}
        </button>
        <button
          type="button"
          data-testid="proposals-accept-all"
          title={state.stale ? t("proposal.acceptAll.outOfDate") : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => resolveAll(event, "accept")}
          className="change-bar-btn change-bar-btn--primary"
        >
          {t("proposal.acceptAll")}
        </button>
      </div>
    </div>
  );
}

function describe(
  proposal: PendingProposal,
  t: ReturnType<typeof useT>,
  author: string | null,
): string {
  const removed = spokenText(proposal.removed);
  const added = spokenText(proposal.added);
  const what =
    removed && added
      ? t("proposal.announce.replace", { removed, added })
      : added
        ? t("proposal.announce.add", { added })
        : t("proposal.announce.remove", { removed });
  const platform = isMacOS() ? "mac" : "other";
  const accept = t(`proposal.keys.accept.${platform}`);
  const reject = t(`proposal.keys.reject.${platform}`);
  if (author !== null) {
    return proposal.outOfDate
      ? t("proposal.announce.theirs.outOfDate", { author, what, reject })
      : t("proposal.announce.theirs", { author, what, accept, reject });
  }
  if (proposal.outOfDate) return t("proposal.announce.outOfDate", { what, reject });
  return t("proposal.announce", { what, accept, reject });
}

function Spoken({ editor, mindId }: { editor: Editor; mindId: string }) {
  const t = useT();
  const spoken = useEdits((state) => state.spoken[mindId]);
  const focused = useEditorState({
    editor,
    selector: ({ editor: current }) => pendingAtSelection(current.state)[0]?.id ?? null,
  });
  useEffect(() => {
    if (!focused || editor.isDestroyed) return;
    const proposal = pendingIn(editor.state).find((each) => each.id === focused);
    if (!proposal) return;
    const made = proposal.theirs ? theirChange(editor, proposal) : null;
    const author = made
      ? (made.author ?? t("proposal.unknownAuthor"))
      : outsideAgentOf(editor, proposal);
    speak(mindId, describe(proposal, t, author), proposal.id);
  }, [focused, editor, mindId, t]);
  const current = spoken?.about === undefined || spoken.about === focused;
  return (
    <div role="status" aria-live="polite" data-testid="proposal-spoken" className="sr-only">
      {current && spoken?.text}
    </div>
  );
}
