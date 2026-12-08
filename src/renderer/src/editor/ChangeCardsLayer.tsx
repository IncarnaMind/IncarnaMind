/**
 * Change Cards beside the Note (#3655): renders a card for every waiting change (and any
 * persisted applied AI change) in the right margin clear of `.margin-checks`, shifting the text
 * column left when needed just like `CommentLayer`. In a narrow window where the margin cannot fit
 * cards beside check marks, cards fold out of the margin and the active card anchors cleanly
 * below/above its words within the text column.
 */
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as Y from "yjs";
import { appliedChangeRecordOf } from "../../../shared/appliedChangeRecord";
import { heldReasonOf } from "../appliedEdits";
import { useLanguage, useT } from "../i18n";
import { useReviewPanes } from "../reviewPane";
import { useAppStore } from "../store";
import { AppliedChangeCardView } from "./AppliedChangeCardView";
import { appliedLineIn } from "./appliedEditLine";
import { ChangeCardView } from "./ChangeCardView";
import { selectedCardIdsIn, setHoveredCardIds, setSelectedCardIds } from "./changeCardDecorations";
import {
  type ChangeCardGroup,
  changeCardMeta,
  groupChangeCards,
  type OccupiedBand,
  shouldShowNarrowApplied,
  stackMarginCards,
  type VerticalSlot,
} from "./changeCards";
import {
  setChangeCardsLayoutInfo,
  useAppliedChangeRecord,
  useRoomBeside,
} from "./changeCardsLayout";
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

function anchorTopOf(editor: Editor, frameTop: number, pos: number): number {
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
  // A change already persisted before this mount must not auto-pop a narrow dock on restart.
  const restoredApplied = useRef<{ doc: Y.Doc; id: string | null }>({
    doc,
    id: appliedChangeRecordOf(doc)?.id ?? null,
  });
  if (restoredApplied.current.doc !== doc) {
    restoredApplied.current = { doc, id: appliedChangeRecordOf(doc)?.id ?? null };
  }
  const [openedAppliedId, setOpenedAppliedId] = useState<string | null>(null);
  const restoredAtLoad =
    appliedRecord !== null &&
    appliedRecord.id === restoredApplied.current.id &&
    openedAppliedId !== appliedRecord.id;

  useEffect(() => {
    const dom = editor.view.dom;
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const marked = target?.closest<HTMLElement>("[data-applied-change]");
      setOpenedAppliedId(marked?.dataset.appliedChange ?? null);
    };
    dom.addEventListener("click", onClick);
    return () => dom.removeEventListener("click", onClick);
  }, [editor]);

  const snapshot = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const all = pendingIn(current.state);
      const cards = groupChangeCards(current.state.doc, all);
      const shown = shownProposal(current.state);
      const atSel = pendingAtSelection(current.state);
      const selectedIds = selectedCardIdsIn(current.state);
      const hasAppliedLine = appliedLineIn(current.state)?.kind === "applied";
      return { cards, shown, atSel, selectedIds, hasAppliedLine };
    },
  });

  const { cards, shown, atSel, selectedIds, hasAppliedLine } = snapshot;
  const nonTheirsCount = useMemo(() => cards.filter((card) => !card.theirs).length, [cards]);
  const hasAnyCards = cards.length > 0 || appliedRecord !== null;
  const beside = useRoomBeside(editor, hasAnyCards && !reviewing);

  useEffect(() => {
    setChangeCardsLayoutInfo(mindId, {
      beside,
      waitingCardCount: nonTheirsCount,
      hasApplied: appliedRecord !== null,
    });
    return () => setChangeCardsLayoutInfo(mindId, null);
  }, [mindId, beside, nonTheirsCount, appliedRecord]);

  const activeCardId = useMemo(() => {
    if (cards.length === 0) return null;
    if (selectedIds.size > 0) {
      const opened = cards.find((card) => card.ids.some((id) => selectedIds.has(id)));
      if (opened) return opened.id;
    }
    if (shown) {
      const byShown = cards.find((card) => card.ids.includes(shown.id));
      if (byShown) return byShown.id;
    }
    if (atSel.length > 0) {
      const bySel = cards.find((card) => atSel.some((p) => card.ids.includes(p.id)));
      if (bySel) return bySel.id;
    }
    return null;
  }, [cards, selectedIds, shown, atSel]);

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
    setPlaced((prev) =>
      prev.length === next.length &&
      prev.every(
        (each, at) => each.id === next[at]?.id && Math.abs(each.top - (next[at]?.top ?? 0)) < 0.5,
      )
        ? prev
        : next,
    );
  }, [editor]);

  useEffect(() => {
    if (!beside || !hasAnyCards || cardsKey === "") {
      setPlaced([]);
      return;
    }
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measureMargin);
    };
    later();
    const observer = new ResizeObserver(later);
    for (const el of layerRef.current?.querySelectorAll("[data-change-card-slot]") ?? []) {
      observer.observe(el);
    }
    editor.on("update", later);
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      if (!editor.isDestroyed) editor.off("update", later);
      window.removeEventListener("resize", later);
    };
  }, [beside, hasAnyCards, editor, measureMargin, cardsKey]);

  const openCard = (card: ChangeCardGroup) => {
    focusProposal(editor, card, { focusEditor: false });
    setSelectedCardIds(editor, card.ids);
  };

  const closeCard = (card: ChangeCardGroup) => {
    focusedCard.current = false;
    setSelectedCardIds(editor, []);
    setHoveredCardIds(editor, []);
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
          setHoveredCardIds(editor, hovered ? card.ids : []);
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
    const frameTop = layerRef.current?.parentElement?.getBoundingClientRect().top ?? 0;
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
          const anchorTop = anchorTopOf(editor, frameTop, card.from);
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

  const narrowCardIndex = activeCardId ? cards.findIndex((c) => c.id === activeCardId) : -1;
  const narrowCard = narrowCardIndex >= 0 ? cards[narrowCardIndex] : null;
  const showNarrowApplied = shouldShowNarrowApplied(
    narrowCard !== null,
    cards.length,
    appliedRecord !== null,
    hasAppliedLine,
    restoredAtLoad,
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
