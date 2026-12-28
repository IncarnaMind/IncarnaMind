/**
 * Visual card for one waiting Change Card group (#3655).
 * Used both in the right margin beside the Note (wide window) and anchored cleanly under/above
 * the change (narrow window).
 */
import { type Editor, isMacOS } from "@tiptap/core";
import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useRef,
} from "react";
import type { HeldReason } from "../appliedEdits";
import { CheckLineIcon, CloseLineIcon, RegenerateSmallIcon } from "../components/icons";
import { regenerateChange, resolveProposalsIn } from "../editWithAi";
import { useLanguage, useT } from "../i18n";
import { repeatedClick } from "../repeatedClick";
import { ChangeCardFollowUp } from "./CardFollowUpRow";
import { takesOutMost } from "./cardTakesOut";
import { useCanFollowUpCard, useCardFollowUpState } from "./changeCardFollowUp";
import {
  type ChangeCardGroup,
  type ChangeCardMeta,
  describeChangeCard,
  removesWithoutReplacing,
} from "./changeCards";
import { liveCardOf } from "./changeCardsMargin";
import { resolveCardsAndAdvance } from "./changeStepper";
import { editorDoc, pendingIn } from "./proposalReview";
import { madeByLine } from "./theirChanges";
import { type SentenceRange, uncitedSentences } from "./uncitedSentences";
import { withKeys } from "./withShortcut";

export interface ChangeCardProps {
  editor: Editor;
  mindId: string;
  card: ChangeCardGroup;
  meta: ChangeCardMeta;
  index: number;
  count: number;
  active: boolean;
  held: HeldReason | null;
  uncited: SentenceRange[];
  removedSources: number;
  place?: "beside" | "under" | "above";
  onOpen(): void;
  onClose(): void;
  onHoverChange?(hovered: boolean): void;
  onFocusChange?(focused: boolean): void;
}

export function ChangeCardView({
  editor,
  mindId,
  card,
  meta,
  index,
  count,
  active,
  held,
  uncited,
  removedSources,
  place,
  onOpen,
  onClose,
  onHoverChange,
  onFocusChange,
}: ChangeCardProps) {
  const t = useT();
  const language = useLanguage();
  const cardRef = useRef<HTMLDivElement>(null);
  const canFollowUp = useCanFollowUpCard(mindId, card.outOfDate ? null : meta.pairingId);
  const followUp = useCardFollowUpState(mindId, card.id);

  const summary = describeChangeCard(card, t);
  const keys = isMacOS()
    ? { accept: "⌘↵", reject: "⌘⌫" }
    : { accept: "Ctrl+Enter", reject: "Ctrl+Backspace" };

  const heldNote =
    held === "most-text" && takesOutMost(editor.state.doc, card)
      ? t("proposal.held.mostText")
      : held === "selection" && removesWithoutReplacing(card)
        ? t("proposal.held.selection")
        : null;
  const why = meta.reason ? t("proposal.why", { reason: meta.reason }) : null;
  const theirMadeBy = card.theirs
    ? madeByLine({ author: meta.author, date: meta.createdAt }, t, language)
    : null;

  const resolve = (event: ReactMouseEvent, outcome: "accept" | "reject") => {
    event.stopPropagation();
    if (repeatedClick(event.nativeEvent)) return;
    if (card.theirs) {
      resolveProposalsIn(editor, mindId, card.ids, outcome);
      if (!editor.isDestroyed) editor.commands.focus();
      return;
    }
    resolveCardsAndAdvance(editor, mindId, card.ids, outcome);
  };

  const regenerate = (event: ReactMouseEvent) => {
    event.stopPropagation();
    if (repeatedClick(event.nativeEvent)) return;
    const doc = editorDoc(editor);
    const first = pendingIn(editor.state).find((each) => each.id === card.id) ?? card.proposals[0];
    if (first && doc) void regenerateChange(editor, mindId, doc, first);
  };

  const selectNextUncited = (event: ReactMouseEvent) => {
    event.stopPropagation();
    if (editor.isDestroyed || uncited.length === 0) return;
    const live = liveCardOf(editor, card).proposals.flatMap((each) =>
      uncitedSentences(editor.state.doc, each),
    );
    const list = live.length > 0 ? live : uncited;
    const { from, to } = editor.state.selection;
    const at = list.findIndex((each) => each.from === from && each.to === to);
    const sentence = list[(at + 1) % list.length];
    if (!sentence) return;
    editor.chain().setTextSelection(sentence).scrollIntoView().run();
    editor.view.focus();
  };

  const onCardKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const notes: { key: string; node: ReactNode }[] = [];
  if (uncited.length > 0) {
    notes.push({
      key: "uncited",
      node: (
        <button
          type="button"
          data-testid="change-bar-uncited"
          title={t("proposal.uncited.next")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={selectNextUncited}
          className="change-bar-uncited"
        >
          {uncited.length === 1
            ? t("proposal.uncited.one")
            : t("proposal.uncited", { count: uncited.length })}
        </button>
      ),
    });
  }
  if (card.droppedCitations > 0) {
    notes.push({
      key: "drops",
      node: (
        <span data-testid="change-bar-drops" className="change-bar-drops">
          {card.droppedCitations === 1
            ? t("proposal.dropsCitations.one")
            : t("proposal.dropsCitations", { count: card.droppedCitations })}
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
  if (heldNote) {
    notes.push({
      key: "held",
      node: (
        <span data-testid="change-bar-held" className="change-card-note" title={heldNote}>
          {heldNote}
        </span>
      ),
    });
  }

  const busy =
    followUp !== null &&
    (followUp.phase === "sending" || followUp.phase === "waiting" || followUp.phase === "working");

  const primaryButtonClass = active
    ? "change-bar-btn change-bar-btn--primary"
    : "change-bar-btn change-bar-btn--quiet-primary";

  return (
    // biome-ignore lint/a11y/useSemanticElements: interactive change card group with actions.
    <div
      ref={cardRef}
      role="group"
      aria-label={t("proposal.position", { index, count })}
      data-testid={active ? "change-bar" : undefined}
      data-change-card={card.id}
      data-proposal-id={card.id}
      data-open={active || undefined}
      data-place={place}
      data-stale={card.outOfDate || undefined}
      className={`change-card${active ? " change-card--open" : ""}${card.outOfDate ? " change-card--stale" : ""}`}
      onClick={(event) => {
        if ((event.target as Element).closest("button, input")) return;
        onOpen();
      }}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
      onFocus={() => onFocusChange?.(true)}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && cardRef.current?.contains(event.relatedTarget)) {
          return;
        }
        onFocusChange?.(false);
      }}
      onKeyDown={onCardKeyDown}
    >
      <div className="change-card-head">
        {theirMadeBy ? (
          <span data-testid="change-bar-author" className="change-card-author" title={theirMadeBy}>
            {theirMadeBy}
          </span>
        ) : (
          <>
            <span
              data-testid="change-card-author"
              className="change-card-author"
              title={meta.author}
            >
              {meta.author}
            </span>
            {meta.when && (
              <time
                data-testid="change-card-when"
                dateTime={meta.createdAt ?? undefined}
                className="change-card-when"
              >
                {meta.when}
              </time>
            )}
          </>
        )}
        {card.ids.length > 1 && (
          <span data-testid="change-card-parts" className="change-card-parts">
            {t("proposal.card.parts", { count: card.ids.length })}
          </span>
        )}
      </div>

      <p data-testid="change-card-summary" className="change-card-summary" title={summary}>
        {summary}
      </p>

      {notes.length > 0 && (
        <div className="change-card-notes">
          {notes.map(({ key, node }) => (
            <Fragment key={key}>{node}</Fragment>
          ))}
        </div>
      )}

      {why && active && (
        <p data-testid="change-bar-why" className="change-card-why" title={why}>
          {why}
        </p>
      )}

      <div className="change-card-actions">
        {card.outOfDate ? (
          <>
            <span className="change-card-stale-label">{t("proposal.outOfDate")}</span>
            <span className="change-bar-actions">
              <button
                type="button"
                data-testid="change-reject"
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => resolve(event, "reject")}
                className="change-bar-btn change-bar-btn--quiet"
              >
                <CloseLineIcon className="change-bar-icon" />
                <span>{t("proposal.reject")}</span>
              </button>
              {meta.canRegenerate && (
                <button
                  type="button"
                  data-testid="change-regenerate"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={regenerate}
                  className={primaryButtonClass}
                >
                  <RegenerateSmallIcon className="change-bar-icon" />
                  <span>{t("proposal.regenerate")}</span>
                </button>
              )}
            </span>
          </>
        ) : (
          <span className="change-bar-actions">
            <button
              type="button"
              data-testid="change-reject"
              title={withKeys(t, t("proposal.reject"), keys.reject)}
              aria-keyshortcuts={isMacOS() ? "Meta+Backspace" : "Control+Backspace"}
              disabled={busy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => resolve(event, "reject")}
              className="change-bar-btn change-bar-btn--quiet"
            >
              <CloseLineIcon className="change-bar-icon" />
              <span>{t("proposal.reject")}</span>
            </button>
            <button
              type="button"
              data-testid="change-accept"
              title={withKeys(t, t("proposal.accept"), keys.accept)}
              aria-keyshortcuts={isMacOS() ? "Meta+Enter" : "Control+Enter"}
              disabled={busy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => resolve(event, "accept")}
              className={primaryButtonClass}
            >
              <CheckLineIcon className="change-bar-icon" />
              <span>{t("proposal.accept")}</span>
            </button>
          </span>
        )}
      </div>

      {canFollowUp && meta.pairingId && (
        <ChangeCardFollowUp
          key={`${mindId}:${card.id}`}
          mindId={mindId}
          card={card}
          summary={summary}
          agent={meta.author}
          pairingId={meta.pairingId}
          followUp={followUp}
          onClose={onClose}
        />
      )}
    </div>
  );
}
