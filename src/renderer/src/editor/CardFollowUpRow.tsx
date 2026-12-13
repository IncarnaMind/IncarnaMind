/**
 * One-line follow-up input and live status row under an own-AI Change Card (#3655).
 * Sends its line to the Note's conversation with that AI and shows waiting -> working -> new card.
 */
import { type KeyboardEvent as ReactKeyboardEvent, useRef, useState } from "react";
import { AskArrowIcon } from "../components/icons";
import { useTabPlace } from "../components/tabs/tabItems";
import { useT } from "../i18n";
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
  const tabId = useTabPlace()?.tabId;
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const busy =
    followUp !== null &&
    (followUp.phase === "sending" || followUp.phase === "waiting" || followUp.phase === "working");
  const statusText =
    followUp?.phase === "waiting"
      ? t("proposal.followup.waiting")
      : followUp?.phase === "working" || followUp?.phase === "sending"
        ? t("proposal.followup.working", { agent: followUp.agent })
        : null;

  const submit = async () => {
    const trimmed = text.trim();
    if (trimmed === "") return;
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
    <div className="change-card-followup" data-testid="change-card-followup">
      {busy && statusText ? (
        <div
          role="status"
          data-testid="change-card-followup-status"
          data-followup-state={followUp.phase === "waiting" ? "waiting" : "working"}
          className="change-card-followup-status"
        >
          <span
            aria-hidden="true"
            className={`change-card-dot${followUp.phase === "waiting" ? " change-card-dot--waiting" : ""}`}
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
              disabled={text.trim() === ""}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void submit()}
              className="change-card-followup-send"
            >
              <AskArrowIcon className="change-bar-icon" />
            </button>
          </div>
          {followUp?.phase === "failed" && followUp.problem && (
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
