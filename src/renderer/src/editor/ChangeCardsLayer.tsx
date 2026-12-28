/**
 * Change Cards beside the Note (#3655): renders a card for every waiting change (and any
 * persisted applied AI change) in the right margin clear of `.margin-checks`, shifting the text
 * column left when needed just like `CommentLayer`. In a narrow window where the margin cannot fit
 * cards beside check marks, cards fold out of the margin and the active card anchors cleanly
 * below/above its words within the text column.
 */
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type * as Y from "yjs";
import { heldReasonOf } from "../appliedEdits";
import { useTabPlace } from "../components/tabs/tabItems";
import { useLanguage, useT } from "../i18n";
import { useReviewPanes } from "../reviewPane";
import { useAppStore } from "../store";
import { AppliedChangeCardView } from "./AppliedChangeCardView";
import { appliedLineIn } from "./appliedEditLine";
import { ChangeCardView } from "./ChangeCardView";
import { useChangeCardRoom } from "./cardRoom";
import {
  groupChangeCardsIn,
  selectedCardIdsIn,
  setSelectedCardIds,
  shortcutTargetIdsIn,
  steppedCardIdsIn,
} from "./changeCardDecorations";
import {
  type ChangeCardGroup,
  changeCardMeta,
  shouldShowNarrowApplied,
  stackMarginCards,
} from "./changeCards";
import { setChangeCardsLayoutInfo, useAppliedChangeRecord } from "./changeCardsLayout";
import {
  anchorTopOf,
  commentBandsIn,
  liveCardOf,
  observeChangeCardsMargin,
  readChangeCardSlots,
  sameCardGroupList,
  sameStringList,
  setMarginCardsHeight,
} from "./changeCardsMargin";
import { sameIdSet } from "./changeCardTargets";
import { activeChangeCardId, narrowCardWithBar } from "./changeStepperState";
import { NarrowAnchoredCard, NarrowAppliedDock } from "./NarrowChangeCard";
import { focusProposal } from "./ProposalBars";
import {
  clearHovered,
  keepShownChange,
  outsideAgentOf,
  pendingAtSelection,
  pendingIn,
  shownProposal,
  sourcesRemoved,
} from "./proposalReview";
import { uncitedSentences } from "./uncitedSentences";
import { blockAt } from "./writingPlace";

const LEAVE_MS = 300;

export function ChangeCardsLayer({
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
  const reviewing = useReviewPanes((state) => state.panes[mindId] !== undefined);
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const kept = useAppStore((state) => state.keptCitationTexts);
  const appliedRecord = useAppliedChangeRecord(doc);

  const snapshot = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const all = pendingIn(current.state);
      const cards = groupChangeCardsIn(current.state, all);
      const shown = shownProposal(current.state);
      const atSel = pendingAtSelection(current.state);
      const selectedIds = selectedCardIdsIn(current.state);
      const steppedIds = steppedCardIdsIn(current.state);
      const shortcutTargetIds = shortcutTargetIdsIn(current.state);
      const hasAppliedLine = appliedLineIn(current.state)?.kind === "applied";
      return { cards, shown, atSel, selectedIds, steppedIds, shortcutTargetIds, hasAppliedLine };
    },
    equalityFn: (a, b) =>
      b !== null &&
      a.hasAppliedLine === b.hasAppliedLine &&
      (a.shown?.id ?? null) === (b.shown?.id ?? null) &&
      sameCardGroupList(a.cards, b.cards) &&
      sameStringList(
        a.atSel.map((each) => each.id),
        b.atSel.map((each) => each.id),
      ) &&
      sameIdSet(a.selectedIds, b.selectedIds) &&
      sameIdSet(a.steppedIds, b.steppedIds) &&
      sameIdSet(a.shortcutTargetIds, b.shortcutTargetIds),
  });

  const { shown, atSel, selectedIds, steppedIds, shortcutTargetIds, hasAppliedLine } = snapshot;
  const cards = editor.isDestroyed
    ? snapshot.cards
    : groupChangeCardsIn(editor.state, pendingIn(editor.state));
  const nonTheirsCount = useMemo(() => cards.filter((card) => !card.theirs).length, [cards]);
  const hasAnyCards = cards.length > 0 || appliedRecord !== null;
  const beside = useChangeCardRoom(editor, mindId, useTabPlace()?.tabId, hasAnyCards, reviewing);

  useEffect(() => {
    setChangeCardsLayoutInfo(mindId, {
      beside: beside && hasAnyCards,
      waitingCardCount: nonTheirsCount,
      hasApplied: appliedRecord !== null,
    });
    return () => setChangeCardsLayoutInfo(mindId, null);
  }, [mindId, beside, hasAnyCards, nonTheirsCount, appliedRecord]);

  const { activeCardId, narrowCardId } = useMemo(() => {
    const reach = {
      cards,
      selectedIds,
      steppedIds,
      shortcutTargetIds,
      shownId: shown?.id ?? null,
      atSelIds: atSel.map((p) => p.id),
    };
    return { activeCardId: activeChangeCardId(reach), narrowCardId: narrowCardWithBar(reach) };
  }, [cards, selectedIds, steppedIds, shortcutTargetIds, shown, atSel]);

  const overCard = useRef(false);
  const focusedCard = useRef(false);

  useEffect(() => {
    const dom = editor.view.dom;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!overCard.current && !focusedCard.current) clearHovered(editor);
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
      const page = editor.view.dom.closest(".mind-tab-page");
      const first = page?.querySelector<HTMLElement>(
        '[data-testid="change-bar"] button:not(:disabled)',
      );
      if (!first) return;
      event.preventDefault();
      focusedCard.current = true;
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

  const layerRef = useRef<HTMLDivElement>(null);
  const appliedRef = useRef(appliedRecord);
  appliedRef.current = appliedRecord;
  const [placed, setPlaced] = useState<{ id: string; top: number }[]>([]);
  const cardsKey = `${cards.map((c) => `${c.id}:${c.ids.length}`).join("|")}|${appliedRecord?.id ?? ""}`;

  const measureMargin = useCallback(() => {
    const element = layerRef.current;
    const frame = element?.parentElement;
    if (!element || !frame || editor.isDestroyed) return;
    const frameTop = frame.getBoundingClientRect().top;
    const liveCards = groupChangeCardsIn(editor.state, pendingIn(editor.state));
    const slots = readChangeCardSlots(element, editor, frameTop, liveCards, appliedRef.current);
    const occupied = commentBandsIn(frame, frameTop);
    const next = stackMarginCards(slots, occupied, 8);
    const heights = new Map(slots.map((slot) => [slot.id, slot.height]));
    const cardsBottom = next.reduce(
      (max, item) => Math.max(max, item.top + (heights.get(item.id) ?? 0)),
      0,
    );
    setMarginCardsHeight(frame, cardsBottom);
    setPlaced((prev) =>
      prev.length === next.length &&
      prev.every(
        (each, at) => each.id === next[at]?.id && Math.abs(each.top - (next[at]?.top ?? 0)) < 0.5,
      )
        ? prev
        : next,
    );
  }, [editor]);

  useLayoutEffect(() => {
    const frameEl = layerRef.current?.parentElement ?? null;
    if (!beside || !hasAnyCards) {
      if (frameEl) setMarginCardsHeight(frameEl, 0);
      return;
    }
    return () => {
      if (frameEl) setMarginCardsHeight(frameEl, 0);
    };
  }, [beside, hasAnyCards]);

  useLayoutEffect(() => {
    const frameEl = layerRef.current?.parentElement ?? null;
    if (!beside || !hasAnyCards || cardsKey === "") {
      setPlaced([]);
      return;
    }
    return observeChangeCardsMargin(layerRef.current, frameEl, editor, measureMargin);
  }, [beside, hasAnyCards, editor, measureMargin, cardsKey]);

  const openCard = (card: ChangeCardGroup) => {
    focusProposal(editor, liveCardOf(editor, card), { focusEditor: false });
    setSelectedCardIds(editor, card.ids);
  };

  const closeCard = (card: ChangeCardGroup) => {
    focusedCard.current = false;
    setSelectedCardIds(editor, []);
    focusProposal(editor, liveCardOf(editor, card), { focusEditor: true });
  };

  const scrollToApplied = () => {
    if (!appliedRecord || editor.isDestroyed) return;
    const firstId = appliedRecord.blockIds[0];
    const found = firstId ? blockAt(editor.state.doc, firstId) : null;
    if (!found) return;
    const scroller = editor.view.dom.closest<HTMLElement>(".mind-scroller");
    if (!scroller) return;
    const coords = editor.view.coordsAtPos(found.pos + 1);
    const view = scroller.getBoundingClientRect();
    scroller.scrollTop += coords.top - (view.top + view.height * 0.35);
  };

  const renderWaitingCard = (
    card: ChangeCardGroup,
    index: number,
    active: boolean,
    place?: "beside",
  ) => {
    const meta = changeCardMeta(doc, card, t, language);
    const first = card.proposals[0];
    const held = card.theirs || !first ? null : heldReasonOf(editor, first, mindId);
    const uncited =
      !card.theirs && first && outsideAgentOf(editor, first) !== null
        ? card.proposals.flatMap((each) => uncitedSentences(editor.state.doc, each))
        : [];
    const removed = sourcesRemoved(card, documents, kept);
    return (
      <ChangeCardView
        editor={editor}
        mindId={mindId}
        card={card}
        meta={meta}
        index={index + 1}
        count={cards.length}
        active={active}
        held={held}
        uncited={uncited}
        removedSources={removed}
        place={place}
        onOpen={() => openCard(card)}
        onClose={() => closeCard(card)}
        onHoverChange={(hovered) => {
          overCard.current = hovered;
          if (hovered) keepShownChange(editor.view);
          else if (!focusedCard.current) clearHovered(editor);
        }}
        onFocusChange={(focused) => {
          focusedCard.current = focused;
          if (focused) {
            keepShownChange(editor.view);
            setSelectedCardIds(editor, card.ids);
          } else if (!overCard.current) {
            clearHovered(editor);
          }
        }}
      />
    );
  };

  if (beside && hasAnyCards) {
    const placedById = new Map(placed.map((each) => [each.id, each.top]));
    let frameTop: number | null = null;
    const readFrameTop = () => {
      if (frameTop !== null) return frameTop;
      const frame =
        layerRef.current?.parentElement ?? editor.view.dom.closest(".mind-editor-frame");
      frameTop = frame?.getBoundingClientRect().top ?? 0;
      return frameTop;
    };
    const appliedSlotId = appliedRecord ? `applied:${appliedRecord.id}` : "";
    const appliedTop = (() => {
      if (!appliedRecord) return 0;
      const known = placedById.get(appliedSlotId);
      if (known !== undefined) return known;
      const firstId = appliedRecord.blockIds[0];
      const found = firstId ? blockAt(editor.state.doc, firstId) : null;
      return anchorTopOf(editor, readFrameTop(), found ? found.pos + 1 : 1);
    })();

    return (
      <div className="change-cards-layer" ref={layerRef} data-testid="change-cards-layer">
        {cards.map((card, index) => {
          const top =
            placedById.get(card.id) ?? anchorTopOf(editor, readFrameTop(), card.from, card.end);
          const active = activeCardId === card.id || (activeCardId === null && cards.length === 1);
          return (
            <div
              key={card.id}
              data-testid="change-card"
              data-change-card-slot={card.id}
              data-anchor-top={top}
              className="change-card-place"
              style={{ top }}
            >
              {renderWaitingCard(card, index, active, "beside")}
            </div>
          );
        })}
        {appliedRecord && (
          <div
            key={appliedSlotId}
            data-change-card-slot={appliedSlotId}
            data-anchor-top={appliedTop}
            className="change-card-place"
            style={{ top: appliedTop }}
          >
            <AppliedChangeCardView
              editor={editor}
              mindId={mindId}
              doc={doc}
              record={appliedRecord}
              onSelect={scrollToApplied}
            />
          </div>
        )}
      </div>
    );
  }

  const narrowCardIndex = narrowCardId ? cards.findIndex((c) => c.id === narrowCardId) : -1;
  const narrowCard = narrowCardIndex >= 0 ? cards[narrowCardIndex] : null;
  const showNarrowApplied = shouldShowNarrowApplied(
    narrowCard !== null,
    cards.length,
    appliedRecord !== null,
    hasAppliedLine,
  );

  return (
    <>
      {narrowCard && (
        <NarrowAnchoredCard key={`${mindId}:${narrowCard.id}`} editor={editor} card={narrowCard}>
          {renderWaitingCard(narrowCard, narrowCardIndex, true)}
        </NarrowAnchoredCard>
      )}
      {showNarrowApplied && appliedRecord && (
        <NarrowAppliedDock editor={editor}>
          <AppliedChangeCardView
            editor={editor}
            mindId={mindId}
            doc={doc}
            record={appliedRecord}
            onSelect={scrollToApplied}
          />
        </NarrowAppliedDock>
      )}
    </>
  );
}
