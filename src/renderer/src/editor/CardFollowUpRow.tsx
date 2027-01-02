/**
 * One-line follow-up input and live status row under an own-AI Change Card (#3655).
 * Sends its line to the Note's conversation with that AI and shows waiting -> working -> new card.
 */
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { MAX_NOTE_ASK_CHARS } from "../../../shared/noteAsk";
import { AskArrowIcon } from "../components/icons";
import { ProblemMark } from "../components/ProblemLine";
import { useTabPlace } from "../components/tabs/tabItems";
import { useLanguage, useT } from "../i18n";
import { type CardFollowUpPhase, sendCardFollowUp } from "./changeCardFollowUp";
import type { ChangeCardGroup } from "./changeCards";

export function ChangeCardFollowUp({
  mindId,
  card,
  summary,
  agent,
  pairingId,
  followUp,
  onClose,
}: {
  mindId: string;
  card: ChangeCardGroup;
  summary: string;
  agent: string;
  pairingId: string;
  followUp: { phase: CardFollowUpPhase; agent: string; problem: string | null } | null;
  onClose(): void;
}) {
  const t = useT();
  const language = useLanguage();
  const limitId = useId();
  const tabId = useTabPlace()?.tabId;
  const [text, setText] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const keepFocusInCard = useRef(false);
  const wasShowingStatus = useRef(false);
  const trimmedLength = text.trim().length;
  const tooLong = trimmedLength > MAX_NOTE_ASK_CHARS;

  const busy =
    followUp !== null &&
    (followUp.phase === "sending" || followUp.phase === "waiting" || followUp.phase === "working");
  const statusText =
    followUp?.phase === "waiting"
      ? t("proposal.followup.waiting")
      : followUp?.phase === "working" || followUp?.phase === "sending"
        ? t("proposal.followup.working", { agent: followUp.agent })
        : null;
  const showingStatus = Boolean(busy && statusText);

  useLayoutEffect(() => {
    const prev = wasShowingStatus.current;
    wasShowingStatus.current = showingStatus;
    if (!prev && showingStatus) {
      if (keepFocusInCard.current || document.activeElement === document.body) {
        statusRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (prev && !showingStatus) {
      keepFocusInCard.current = false;
      const active = document.activeElement;
      if (
        active === document.body ||
        active === document.documentElement ||
        (active !== null && rootRef.current?.contains(active))
      ) {
        if (inputRef.current) {
          inputRef.current.focus({ preventScroll: true });
        } else {
          const cardRoot = rootRef.current?.closest<HTMLElement>("[data-testid]");
          cardRoot
            ?.querySelector<HTMLElement>(
              "button:not(:disabled), input:not(:disabled), textarea:not(:disabled)",
            )
            ?.focus({ preventScroll: true });
        }
      }
    }
  }, [showingStatus]);

  const submit = async () => {
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.length > MAX_NOTE_ASK_CHARS) return;
    keepFocusInCard.current = rootRef.current?.contains(document.activeElement) === true;
    setText("");
    const ok = await sendCardFollowUp({
      mindId,
      card,
      summary,
      agent,
      pairingId,
      typed: trimmed,
      tabId,
      t,
    });
    if (!ok) setText((current) => (current.trim() === "" ? trimmed : current));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      void submit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      inputRef.current?.blur();
      onClose();
    }
  };

  return (
    <div ref={rootRef} className="change-card-followup" data-testid="change-card-followup">
      {showingStatus ? (
        <div
          ref={statusRef}
          role="status"
          tabIndex={-1}
          data-testid="change-card-followup-status"
          data-followup-state={followUp?.phase === "waiting" ? "waiting" : "working"}
          className="change-card-followup-status"
        >
          <span
            aria-hidden="true"
            className={`change-card-dot${followUp?.phase === "waiting" ? " change-card-dot--waiting" : ""}`}
          />
          <span>{statusText}</span>
        </div>
      ) : (
        <>
          <div className="change-card-followup-row">
            <input
              ref={inputRef}
              type="text"
              data-testid="change-card-followup-input"
              aria-label={t("proposal.followup.placeholder")}
              aria-invalid={tooLong || undefined}
              aria-describedby={tooLong ? limitId : undefined}
              placeholder={t("proposal.followup.placeholder")}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKeyDown}
              className="change-card-followup-input"
            />
            <button
              type="button"
              data-testid="change-card-followup-send"
              aria-label={t("proposal.followup.send")}
              title={t("proposal.followup.send")}
              disabled={trimmedLength === 0 || tooLong}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void submit()}
              className="change-card-followup-send"
            >
              <AskArrowIcon className="change-bar-icon" />
            </button>
          </div>
          {tooLong && (
            <p
              id={limitId}
              role="alert"
              data-testid="change-card-followup-too-long"
              className="note-ask-limit"
            >
              <ProblemMark />
              {t("noteAsk.tooLong", {
                count: new Intl.NumberFormat(language).format(trimmedLength),
                max: new Intl.NumberFormat(language).format(MAX_NOTE_ASK_CHARS),
              })}
            </p>
          )}
          {!tooLong && followUp?.phase === "failed" && followUp.problem && (
            <p
              role="alert"
              data-testid="change-card-followup-error"
              className="change-card-followup-error"
            >
              {followUp.problem}
            </p>
          )}
        </>
      )}
    </div>
  );
}
