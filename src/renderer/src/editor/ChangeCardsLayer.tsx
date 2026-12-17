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
  type OccupiedBand,
  shouldShowNarrowApplied,
  stackMarginCards,
  type VerticalSlot,
} from "./changeCards";
import { setChangeCardsLayoutInfo, useAppliedChangeRecord } from "./changeCardsLayout";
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
import { rangeBox } from "./rangeBox";
import { uncitedSentences } from "./uncitedSentences";
import { blockAt } from "./writingPlace";

const LEAVE_MS = 300;

function anchorTopOf(editor: Editor, frameTop: number, pos: number, end = pos): number {
  // A rewritten paragraph hides its struck words, so the change starts where its first line shows.
  const shown = end > pos ? rangeBox(editor, pos, end) : null;
  if (shown) return Math.max(0, shown.top - frameTop);
  try {
    const safe = Math.max(0, Math.min(pos, editor.state.doc.content.size));
    const coords = editor.view.coordsAtPos(safe);
    return Math.max(0, coords.top - frameTop);
  } catch {
    return 0;
  }
}

function commentBandsIn(frame: Element, frameTop: number): OccupiedBand[] {
  const bands: OccupiedBand[] = [];
  for (const el of frame.querySelectorAll<HTMLElement>("[data-comment-card]")) {
    const rect = el.getBoundingClientRect();
    if (rect.height < 1) continue;
    bands.push({ top: rect.top - frameTop, bottom: rect.bottom - frameTop });
  }
  return bands;
}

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
  });

  const { cards, shown, atSel, selectedIds, steppedIds, shortcutTargetIds, hasAppliedLine } =
    snapshot;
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
  const [placed, setPlaced] = useState<{ id: string; top: number }[]>([]);
  const cardsKey = `${cards.map((c) => `${c.id}:${c.from}:${c.ids.length}`).join("|")}|${appliedRecord?.id ?? ""}`;

  const measureMargin = useCallback(() => {
    const element = layerRef.current;
    const frame = element?.parentElement;
    if (!element || !frame || editor.isDestroyed) return;
    const frameTop = frame.getBoundingClientRect().top;
    const slots: VerticalSlot[] = [];
    for (const wrapper of element.querySelectorAll<HTMLElement>("[data-change-card-slot]")) {
      const id = wrapper.dataset.changeCardSlot;
      if (!id) continue;
      const anchor = Number(wrapper.dataset.anchorTop ?? "0");
      const height = wrapper.getBoundingClientRect().height;
      slots.push({ id, anchorTop: anchor, height });
    }
    const occupied = commentBandsIn(frame, frameTop);
    const next = stackMarginCards(slots, occupied, 8);
    const heights = new Map(slots.map((slot) => [slot.id, slot.height]));
    const cardsBottom = next.reduce(
      (max, item) => Math.max(max, item.top + (heights.get(item.id) ?? 0)),
      0,
    );
    if (cardsBottom > 0) {
      frame.style.setProperty("--change-cards-height", `${Math.ceil(cardsBottom)}px`);
    } else {
      frame.style.removeProperty("--change-cards-height");
    }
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
    if (!beside || !hasAnyCards || cardsKey === "") {
      frameEl?.style.removeProperty("--change-cards-height");
      setPlaced([]);
      return;
    }
    let rafId = 0;
    const later = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measureMargin);
    };
    measureMargin();
    const observer = new ResizeObserver(later);
    for (const el of layerRef.current?.querySelectorAll("[data-change-card-slot]") ?? []) {
      observer.observe(el);
    }
    editor.on("update", later);
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      if (!editor.isDestroyed) editor.off("update", later);
      window.removeEventListener("resize", later);
      frameEl?.style.removeProperty("--change-cards-height");
    };
  }, [beside, hasAnyCards, editor, measureMargin, cardsKey]);

  const openCard = (card: ChangeCardGroup) => {
    focusProposal(editor, card, { focusEditor: false });
    setSelectedCardIds(editor, card.ids);
  };

  const closeCard = (card: ChangeCardGroup) => {
    focusedCard.current = false;
    setSelectedCardIds(editor, []);
    focusProposal(editor, card, { focusEditor: true });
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
    // The layer isn't drawn yet the first time: measured from it, the card would move once it is (#4291).
    const frame = layerRef.current?.parentElement ?? editor.view.dom.closest(".mind-editor-frame");
    const frameTop = frame?.getBoundingClientRect().top ?? 0;
    const appliedAnchorPos = (() => {
      if (!appliedRecord) return 0;
      const firstId = appliedRecord.blockIds[0];
      const found = firstId ? blockAt(editor.state.doc, firstId) : null;
      return found ? found.pos + 1 : 1;
    })();
    const appliedAnchorTop = appliedRecord ? anchorTopOf(editor, frameTop, appliedAnchorPos) : 0;
    const appliedSlotId = appliedRecord ? `applied:${appliedRecord.id}` : "";

    return (
      <div className="change-cards-layer" ref={layerRef} data-testid="change-cards-layer">
        {cards.map((card, index) => {
          const anchorTop = anchorTopOf(editor, frameTop, card.from, card.end);
          const top = placed.find((each) => each.id === card.id)?.top ?? anchorTop;
          const active = activeCardId === card.id || (activeCardId === null && cards.length === 1);
          return (
            <div
              key={card.id}
              data-testid="change-card"
              data-change-card-slot={card.id}
              data-anchor-top={anchorTop}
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
            data-anchor-top={appliedAnchorTop}
            className="change-card-place"
            style={{
              top: placed.find((each) => each.id === appliedSlotId)?.top ?? appliedAnchorTop,
            }}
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
