import { autoUpdate } from "@floating-ui/dom";
import { type Editor, isMacOS } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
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
import { afterMotion } from "../motion";
import { useReviewPanes } from "../reviewPane";
import { appliedLineIn, isAppliedAction, redrawAppliedLine } from "./appliedEditLine";
import { ChangeCardsLayer } from "./ChangeCardsLayer";
import { type ChangeBarBox, footBarPlace } from "./changeBarPlace";
import {
  changeCardMarksKey,
  groupChangeCardsIn,
  setSelectedCardIds,
  setShortcutTargetIds,
  setSteppedCardIds,
  shortcutProposalIdsIn,
} from "./changeCardDecorations";
import { type ChangeCardGroup, describeAppliedChange } from "./changeCards";
import { useAppliedChangeRecord, useChangeCardsLayout } from "./changeCardsLayout";
import {
  type CardSnapshot,
  clearResolvedAdvanceTarget,
  focusProposal,
  resolveCardsAndAdvance,
  resolvedAdvanceTargetOf,
  resolveSteppedCard,
} from "./changeStepper";
import { undoStackOf } from "./editorUndo";
import { pendingDomSelection } from "./heldSelection";

export { focusProposal };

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
    let stopWaiting: (() => void) | null = null;
    const place = () => {
      if (editor.isDestroyed) return;
      const pageOf = editor.view.dom.closest(".mind-tab-page");
      const page = pageOf?.getBoundingClientRect();
      if (!page) return;
      const askPill = editor.view.dom.closest(".workbench")?.querySelector("[data-ask-pill]");
      // The line saying the agent is asked in its own window stands above the pill: the bar goes
      // above both.
      const pill = (
        askPill?.closest(".note-foot-ask")?.querySelector(".note-foot-elsewhere") ?? askPill
      )?.getBoundingClientRect();
      const inputRect = pageOf ? drawnNoteAskBox(pageOf)?.getBoundingClientRect() : undefined;
      const inputBox: ChangeBarBox | null = inputRect ? boxOf(inputRect) : null;
      const columnRect = pageOf
        ?.querySelector(".note-ask-foot > .mind-measure")
        ?.getBoundingClientRect();
      const columnBox = columnRect && columnRect.width > 0 ? boxOf(columnRect) : null;
      const pageBox = boxOf(page);
      element.style.maxWidth = "";
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      const placed = footBarPlace(
        pageBox,
        columnBox,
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
              columnBox,
              inputBox,
              fitted,
              pill ? Math.min(page.bottom, pill.top) : page.bottom,
            );
      Object.assign(element.style, {
        left: `${finalPlace.x}px`,
        top: `${finalPlace.y}px`,
        visibility: "visible",
      });
      // While the text column glides beside the cards it moves by transform, and a transformed
      // ancestor places a fixed element from its own corner: put the bar back where it was meant
      // to stand, and again once the glide ends.
      const drawn = element.getBoundingClientRect();
      const off = { x: drawn.left - finalPlace.x, y: drawn.top - finalPlace.y };
      if (Math.abs(off.x) < 0.5 && Math.abs(off.y) < 0.5) return;
      element.style.left = `${finalPlace.x - off.x}px`;
      element.style.top = `${finalPlace.y - off.y}px`;
      stopWaiting ??= afterMotion(() => {
        stopWaiting = null;
        place();
      });
    };
    const page = editor.view.dom.closest(".mind-tab-page");
    const stopFollowing = autoUpdate(editor.view.dom, element, place);
    const stopWatching = page ? watchDrawnNoteAskBox(page, place) : undefined;
    return () => {
      stopFollowing();
      stopWatching?.();
      stopWaiting?.();
    };
  }, [editor, bar, visible]);
}

function boxOf(rect: DOMRect): ChangeBarBox {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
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
  const prevCards = useRef<readonly CardSnapshot[]>([]);
  const seenIds = useRef<Set<string>>(new Set());
  const undoPopped = useRef(false);
  const userSelectionAfterDoc = useRef(false);
  const beside = useChangeCardsLayout((state) => state.byMind[mindId]?.beside ?? false);
  const appliedRecord = useAppliedChangeRecord(doc);

  useEffect(() => {
    prevCards.current = [];
    seenIds.current = new Set();
    undoPopped.current = false;
    userSelectionAfterDoc.current = false;
    const onTransaction = ({ transaction }: { transaction: Editor["state"]["tr"] }) => {
      if (transaction.docChanged) {
        userSelectionAfterDoc.current = false;
        return;
      }
      const syncMeta = transaction.getMeta(ySyncPluginKey) as
        | { isChangeOrigin?: boolean }
        | undefined;
      if (
        transaction.selectionSet &&
        !transaction.getMeta(changeCardMarksKey) &&
        !syncMeta?.isChangeOrigin
      ) {
        userSelectionAfterDoc.current = true;
      }
    };
    editor.on("transaction", onTransaction);
    const stack = undoStackOf(editor);
    if (!stack)
      return () => {
        editor.off("transaction", onTransaction);
      };
    const onPopped = (event: { type: "undo" | "redo" }) => {
      if (event.type === "undo") {
        undoPopped.current = true;
        queueMicrotask(() => {
          undoPopped.current = false;
        });
      }
    };
    stack.on("stack-item-popped", onPopped);
    return () => {
      editor.off("transaction", onTransaction);
      stack.off("stack-item-popped", onPopped);
    };
  }, [editor]);

  const state = useEditorState({
    editor,
    selector: ({ editor: current }): FootState => {
      const all = pendingIn(current.state);
      const waiting: PendingProposal[] = [];
      const agentNames: string[] = [];
      let allAgents = true;
      let stale = false;
      for (const each of all) {
        if (each.theirs) continue;
        waiting.push(each);
        stale ||= each.outOfDate;
        const agent = outsideAgentOf(current, each);
        if (agent === null) allAgents = false;
        else if (!agentNames.includes(agent)) agentNames.push(agent);
      }
      const cards = groupChangeCardsIn(current.state, all).filter((card) => !card.theirs);
      // Only the caret entering a waiting change moves the stepper, never pointer hover (#4226).
      const atSel = pendingAtSelection(current.state);
      const shortcutIds = shortcutProposalIdsIn(current.state);
      const selected =
        atSel.find((each) => !each.theirs && shortcutIds.includes(each.id)) ??
        atSel.find((each) => !each.theirs) ??
        null;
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

  const stepped = resolveSteppedCard({
    cards: state.cards,
    prevCards: prevCards.current,
    seenIds: seenIds.current,
    steppedId,
    activeId: state.activeId,
    prevActiveId: prevSelectedId.current,
    undoPopped: undoPopped.current,
    advancedId: resolvedAdvanceTargetOf(editor),
  });
  const clickedIndex =
    stepped.restoredCard && userSelectionAfterDoc.current && state.activeId !== null
      ? state.cards.findIndex((card) => card.id === state.activeId)
      : -1;
  const resolvedCurrentId =
    clickedIndex >= 0 ? (state.cards[clickedIndex]?.id ?? stepped.currentId) : stepped.currentId;
  const activeIndex = clickedIndex >= 0 ? clickedIndex : stepped.activeIndex;
  const restoredCard = clickedIndex >= 0 ? null : stepped.restoredCard;

  // Wide mode with 1-2 cards needs no bar (the cards say everything); 3+ cards, or 2+ in narrow
  // mode where cards fold out of the margin, keep Accept all / Reject all and stepping in reach (#3655).
  const visible = state.cards.length >= 3 || (!beside && state.cards.length >= 2);
  const narrow = !beside;

  useLayoutEffect(() => {
    prevSelectedId.current = state.activeId;
    prevCards.current = state.cards.map((card) => ({ id: card.id, ids: card.ids }));
    for (const card of state.cards) {
      for (const id of card.ids) seenIds.current.add(id);
    }
    undoPopped.current = false;
    clearResolvedAdvanceTarget(editor);
    if (resolvedCurrentId !== steppedId) setSteppedId(resolvedCurrentId);
    const pendingSel = editor.isDestroyed ? null : pendingDomSelection(editor);
    if (pendingSel) {
      editor.view.dispatch(editor.state.tr.setSelection(pendingSel).setMeta("addToHistory", false));
    }
    const keepUserSelection =
      userSelectionAfterDoc.current ||
      pendingSel !== null ||
      (!editor.isDestroyed && !editor.state.selection.empty);
    userSelectionAfterDoc.current = false;
    if (restoredCard && !editor.isDestroyed && !keepUserSelection) {
      clearHovered(editor);
      focusProposal(editor, restoredCard);
      setShortcutTargetIds(editor, restoredCard.ids);
      if (!narrow) setSelectedCardIds(editor, restoredCard.ids);
    }
  }, [editor, narrow, resolvedCurrentId, restoredCard, state.activeId, state.cards, steppedId]);
  const steppedIdsKey = visible ? (state.cards[activeIndex]?.ids.join("\0") ?? "") : "";
  useLayoutEffect(() => {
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
    setShortcutTargetIds(editor, target.ids);
    setSteppedCardIds(editor, target.ids);
    if (!narrow) setSelectedCardIds(editor, target.ids);
  };

  const resolveCurrent = (event: ReactMouseEvent, outcome: "accept" | "reject") => {
    if (repeated(event.nativeEvent)) return;
    const target = state.cards[activeIndex];
    if (!target) return;
    const waitingIds = new Set(state.waiting.map((each) => each.id));
    const rangeIds = !editor.state.selection.empty
      ? shortcutProposalIdsIn(editor.state).filter((id) => waitingIds.has(id))
      : [];
    const ids = rangeIds.length > 0 ? rangeIds : target.ids;
    const { resolved, nextCard } = resolveCardsAndAdvance(editor, mindId, ids, outcome);
    if (!resolved) {
      setSteppedId(target.id);
      return;
    }
    setSteppedId(nextCard?.id ?? null);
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
