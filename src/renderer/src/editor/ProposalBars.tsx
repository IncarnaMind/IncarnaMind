import { autoUpdate } from "@floating-ui/dom";
import { type Editor, isMacOS } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type * as Y from "yjs";
import type { AppliedChangeRecord } from "../../../shared/appliedChangeRecord";
import { canUndoAppliedRecord } from "../appliedChangePersist";
import { actOnAppliedEdit, hasLiveUndoForRecord, undoAppliedChange } from "../appliedEdits";
import { ChevronLeftLineIcon, ChevronRightLineIcon, PencilLineIcon } from "../components/icons";
import { drawnNoteAskBox, watchDrawnNoteAskBox } from "../components/noteAsk/noteAskBox";
import { regenerateChange, resolveProposalsIn, speak, useEdits } from "../editWithAi";
import { useLanguage, useT } from "../i18n";
import { useReviewPanes } from "../reviewPane";
import { appliedLineIn, isAppliedAction, redrawAppliedLine } from "./appliedEditLine";
import { ChangeCardsLayer } from "./ChangeCardsLayer";
import { type ChangeBarBox, footBarPlace } from "./changeBarPlace";
import { setSelectedCardIds, setSteppedCardIds } from "./changeCardDecorations";
import { type ChangeCardGroup, describeAppliedChange, groupChangeCards } from "./changeCards";
import { useAppliedChangeRecord, useChangeCardsLayout } from "./changeCardsLayout";
import {
  clearHovered,
  editorDoc,
  outsideAgentOf,
  type PendingProposal,
  pendingAtSelection,
  pendingIn,
  theirChange,
} from "./proposalReview";
import { redrawProposalRewrites, toggleProposalOriginal } from "./proposalRewrites";
import { namesList } from "./theirChanges";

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

export function ProposalBars({
  editor,
  mindId,
  doc,
}: {
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
}) {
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
      const yDoc = editorDoc(editor);
      if (proposal && yDoc) void regenerateChange(editor, mindId, yDoc, proposal);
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

  return <TheirChangesBar editor={editor} mindId={mindId} doc={doc} />;
}

/** Mounted after the editor body so Tab from a waiting change reaches the foot bar. */
export function ProposalControls({
  editor,
  mindId,
  doc,
}: {
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
}) {
  return (
    <>
      <WaitingChangesFootBar editor={editor} mindId={mindId} doc={doc} />
      <Spoken editor={editor} mindId={mindId} />
      <ChangeCardsLayer editor={editor} mindId={mindId} doc={doc} />
    </>
  );
}

const repeated = (event: MouseEvent) => event.detail > 1;

interface Theirs {
  count: number;
  authors: (string | null)[];
}

function useUnifiedTopAttr(editor: Editor, key: string, active: boolean): void {
  useLayoutEffect(() => {
    const frame = editor.view.dom.closest<HTMLElement>(".mind-editor-frame");
    if (!frame) return;
    if (active) frame.setAttribute(key, "true");
    else frame.removeAttribute(key);
    return () => {
      frame.removeAttribute(key);
    };
  }, [editor, key, active]);
}

function InlineAppliedPart({
  editor,
  mindId,
  doc,
  record,
  undoTestId,
}: {
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
  record: AppliedChangeRecord;
  undoTestId: string;
}) {
  const t = useT();
  const [undoing, setUndoing] = useState(false);
  const summary = describeAppliedChange(record, t);
  const canUndo = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      canUndoAppliedRecord(doc, record, hasLiveUndoForRecord(current, record.id)),
  });
  const onUndo = async (event: ReactMouseEvent) => {
    if (repeated(event.nativeEvent) || undoing) return;
    setUndoing(true);
    try {
      await undoAppliedChange(editor, mindId, doc);
      if (!editor.isDestroyed) editor.commands.focus();
    } finally {
      setUndoing(false);
    }
  };
  return (
    <>
      <span aria-hidden="true" className="proposal-dot">
        ·
      </span>
      <span className="proposals-bar-applied min-w-0 truncate" title={summary}>
        {summary}
      </span>
      {canUndo && (
        <button
          type="button"
          data-testid={undoTestId}
          disabled={undoing}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => void onUndo(event)}
          className="proposal-action"
        >
          {t("edit.applied.undo")}
        </button>
      )}
    </>
  );
}

function TheirChangesBar({ editor, mindId, doc }: { editor: Editor; mindId: string; doc: Y.Doc }) {
  const t = useT();
  const reviewing = useReviewPanes((state) => state.panes[mindId] !== undefined);
  const appliedRecord = useAppliedChangeRecord(doc);
  const { theirs, hasAppliedLine } = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const result: Theirs = { count: 0, authors: [] };
      for (const each of pendingIn(current.state)) {
        if (!each.theirs) continue;
        const author = theirChange(current, each)?.author ?? null;
        result.count++;
        if (!result.authors.includes(author)) result.authors.push(author);
      }
      return {
        theirs: result,
        hasAppliedLine: appliedLineIn(current.state)?.kind === "applied",
      };
    },
  });
  const shown = theirs.count > 0 && !reviewing;
  useUnifiedTopAttr(
    editor,
    "data-unified-top-theirs",
    shown && (appliedRecord !== null || hasAppliedLine),
  );
  if (!shown) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a region of the Mind, not a page landmark.
    <div
      role="region"
      aria-label={t("proposal.region.review")}
      data-testid="proposals-bar"
      className="proposals-bar"
    >
      <TheirChangesLine
        theirs={theirs}
        mindId={mindId}
        editor={editor}
        doc={doc}
        appliedRecord={appliedRecord}
      />
    </div>
  );
}

function TheirChangesLine({
  theirs,
  mindId,
  editor,
  doc,
  appliedRecord,
}: {
  theirs: Theirs;
  mindId: string;
  editor: Editor;
  doc: Y.Doc;
  appliedRecord: AppliedChangeRecord | null;
}) {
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
      {appliedRecord && (
        <InlineAppliedPart
          editor={editor}
          mindId={mindId}
          doc={doc}
          record={appliedRecord}
          undoTestId="top-applied-undo"
        />
      )}
    </div>
  );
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

interface FootState {
  waiting: PendingProposal[];
  cards: ChangeCardGroup[];
  activeId: string | null;
  agents: string[];
  stale: boolean;
  hasAppliedLine: boolean;
}

function WaitingChangesFootBar({
  editor,
  mindId,
  doc,
}: {
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
}) {
  const t = useT();
  const language = useLanguage();
  const bar = useRef<HTMLDivElement>(null);
  const [steppedId, setSteppedId] = useState<string | null>(null);
  const prevSelectedId = useRef<string | null>(null);
  const prevCardIds = useRef<readonly string[]>([]);
  const beside = useChangeCardsLayout((state) => state.byMind[mindId]?.beside ?? false);
  const appliedRecord = useAppliedChangeRecord(doc);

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
      const cards = groupChangeCards(current.state.doc, waiting);
      // Only the caret entering a waiting change moves the stepper, never pointer hover (#4226).
      const selected = pendingAtSelection(current.state).find((each) => !each.theirs) ?? null;
      const activeCard =
        selected && !selected.theirs ? cards.find((card) => card.ids.includes(selected.id)) : null;
      return {
        waiting,
        cards,
        activeId: activeCard?.id ?? null,
        agents: allAgents ? agentNames : [],
        stale,
        hasAppliedLine: appliedLineIn(current.state)?.kind === "applied",
      };
    },
  });

  // Compute the current stepped card synchronously during render so n/N, `.proposal-current`,
  // and Accept/Reject always agree: newly restored cards (Undo) reclaim focus, else caret entry
  // into a change updates the stepper, else the explicit stepper selection holds.
  let currentId = steppedId;
  const restoredCard =
    prevCardIds.current.length > 0
      ? state.cards.find((card) => !prevCardIds.current.includes(card.id))
      : undefined;
  if (restoredCard) {
    currentId = restoredCard.id;
  } else if (state.activeId !== null && state.activeId !== prevSelectedId.current) {
    currentId = state.activeId;
  }
  const foundIndex = currentId ? state.cards.findIndex((each) => each.id === currentId) : -1;
  const activeIndex = foundIndex >= 0 ? foundIndex : 0;
  const resolvedCurrentId = state.cards[activeIndex]?.id ?? null;

  useEffect(() => {
    prevSelectedId.current = state.activeId;
    prevCardIds.current = state.cards.map((card) => card.id);
    if (resolvedCurrentId !== steppedId) setSteppedId(resolvedCurrentId);
  }, [resolvedCurrentId, state.activeId, state.cards, steppedId]);

  // Wide mode with 1-2 cards needs no bar (the cards say everything); 3+ cards, or 2+ in narrow
  // mode where cards fold out of the margin, keep Accept all / Reject all and stepping in reach (#3655).
  const visible = state.cards.length >= 3 || (!beside && state.cards.length >= 2);
  const narrow = !beside;
  const steppedIdsKey = visible && narrow ? (state.cards[activeIndex]?.ids.join("\0") ?? "") : "";
  useEffect(() => {
    setSteppedCardIds(editor, steppedIdsKey ? steppedIdsKey.split("\0") : []);
    return () => setSteppedCardIds(editor, []);
  }, [editor, steppedIdsKey]);
  useUnifiedTopAttr(
    editor,
    "data-unified-top-foot",
    visible && (appliedRecord !== null || state.hasAppliedLine),
  );
  useFootBarPlace(editor, bar, visible);

  if (!visible) return null;

  const count = state.cards.length;

  const step = (delta: -1 | 1) => {
    const nextIndex = (activeIndex + delta + count) % count;
    const target = state.cards[nextIndex];
    if (!target) return;
    setSteppedId(target.id);
    clearHovered(editor);
    focusProposal(editor, target);
    if (!narrow) setSelectedCardIds(editor, target.ids);
  };

  const resolveCurrent = (event: ReactMouseEvent, outcome: "accept" | "reject") => {
    if (repeated(event.nativeEvent)) return;
    const target = state.cards[activeIndex];
    if (!target) return;
    const nextCard = state.cards[activeIndex + 1] ?? state.cards[activeIndex - 1] ?? null;
    resolveProposalsIn(editor, mindId, target.ids, outcome);
    if (!editor.isDestroyed) {
      const remaining = groupChangeCards(
        editor.state.doc,
        pendingIn(editor.state).filter((each) => !each.theirs),
      );
      // If the change was refused or could not resolve, stay on it instead of advancing (#4226).
      if (remaining.some((each) => each.id === target.id)) {
        setSteppedId(target.id);
        return;
      }
      if (nextCard) {
        const next = remaining.find((each) => each.id === nextCard.id) ?? remaining[0] ?? null;
        if (next) {
          setSteppedId(next.id);
          clearHovered(editor);
          focusProposal(editor, next);
          if (!narrow) setSelectedCardIds(editor, next.ids);
          return;
        }
      }
      setSteppedId(remaining[0]?.id ?? null);
      editor.commands.focus();
    }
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
    const target = state.cards[activeIndex] ?? state.cards[0];
    if (target) focusProposal(editor, target);
  };

  const fromLabel =
    !narrow && state.agents.length > 0
      ? t("proposal.foot.from", { names: namesList(state.agents, language) })
      : null;

  return (
    // biome-ignore lint/a11y/useSemanticElements: floating review bar above the Note input.
    <div
      ref={bar}
      role="region"
      aria-label={t("proposal.foot.label")}
      data-testid="changes-foot-bar"
      data-narrow={narrow || undefined}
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
          {t(narrow ? "proposal.foot.positionCompact" : "proposal.foot.position", {
            index: activeIndex + 1,
            count,
          })}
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
      {narrow && (
        <>
          <div className="change-bar-actions">
            <button
              type="button"
              data-testid="changes-foot-reject"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => resolveCurrent(event, "reject")}
              className="change-bar-btn change-bar-btn--quiet"
            >
              {t("proposal.reject")}
            </button>
            <button
              type="button"
              data-testid="changes-foot-accept"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => resolveCurrent(event, "accept")}
              className="change-bar-btn change-bar-btn--primary"
            >
              {t("proposal.accept")}
            </button>
          </div>
          <span aria-hidden="true" className="changes-foot-sep" />
        </>
      )}
      {fromLabel && (
        <span data-testid="changes-foot-from" className="changes-foot-from" title={fromLabel}>
          {fromLabel}
        </span>
      )}
      {appliedRecord && (
        <InlineAppliedPart
          editor={editor}
          mindId={mindId}
          doc={doc}
          record={appliedRecord}
          undoTestId="foot-applied-undo"
        />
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
          className={`change-bar-btn ${narrow ? "change-bar-btn--quiet" : "change-bar-btn--primary"}`}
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
