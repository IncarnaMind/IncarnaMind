/**
 * The Check button (`CheckButton`, smaller) on a cited Note-conversation reply (#3889, #4170): shown
 * on the folded foot line and in the opened reply footer. A press checks the reply through the one
 * Check (`pressCheck`); once checked it shows "Checked" or "N need a look" and opens the
 * conversation (from the foot line) or the reply's check card (in the opened reply).
 */
import { useRef, useState } from "react";
import type { NoteCitation } from "../../../../core/api";
import { setOpenClaim } from "../../checks";
import { openClaudeCodeSignIn } from "../../claudeCodeInstall";
import { CheckButton } from "../../editor/CheckButton";
import { cardStageOf } from "../../editor/checkCardStage";
import { useCardPlace } from "../../editor/checkPlace";
import { type CardProblem, HealthCardBody } from "../../editor/HealthCardBody";
import { Popover } from "../../editor/Popover";
import { useT } from "../../i18n";
import { itemKey, pressCheck, stopItemCheck } from "../../itemCheck";
import { dismissReplyCheckProblem, useReplyCheckView } from "../../replyCheck";
import { useAppStore } from "../../store";

export function ReplyCheckButton({
  turnId,
  mindId,
  pairingId,
  reply,
  citations,
  checkDoc,
  filesPath,
  place,
  onOpenReply,
}: {
  turnId: string;
  mindId: string;
  pairingId?: string;
  reply: string;
  citations: readonly NoteCitation[];
  checkDoc: Uint8Array | null;
  filesPath?: true;
  place: "line" | "reply";
  onOpenReply?: () => void;
}) {
  const t = useT();
  const cardPlace = useCardPlace(mindId);
  const state = useReplyCheckView({ turnId, mindId, reply, citations, checkDoc, filesPath });
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);

  if (!state) return null;

  const { evaluation, view, rows, run, problemText } = state;
  const item = { kind: "reply", turnId } as const;
  const runCheck = () => {
    setOpen(false);
    void pressCheck(item, pairingId).then((started) => {
      if (!started && anchor.current) setOpen(true);
    });
  };
  const stop = () => void stopItemCheck(item);

  const onPress = (from: HTMLElement) => {
    anchor.current = from;
    if (view.kind === "check") {
      runCheck();
      return;
    }
    if (place === "line" && !problemText && onOpenReply) {
      onOpenReply();
      return;
    }
    setOpen((was) => !was);
  };

  const stage = cardStageOf({
    progress: run?.state === "working" ? { words: view.title, done: 0, total: 0 } : null,
    state: evaluation.state,
    wholeCheck: evaluation.wholeCheck,
    health: evaluation.health,
    problem: problemText !== null,
  });

  const openClaimAt = (places: readonly number[]) => {
    const first = places[0];
    if (first === undefined) return;
    const claim = evaluation.claims.find(
      (each) => each.sentence.from <= first && first < each.sentence.to,
    );
    if (!claim) return;
    setOpen(false);
    setOpenClaim(cardPlace, claim.check.id);
  };

  const problemOf = (text: string): CardProblem => ({
    text,
    action:
      run?.problem === "signed-out" && run.pairing?.client === "claude-code"
        ? {
            label: t("noteAsk.signIn"),
            testId: "reply-check-sign-in",
            onClick: () => {
              setOpen(false);
              void openClaudeCodeSignIn();
            },
          }
        : run?.problem === "unavailable"
          ? {
              label: t("agents.ownCheck.openSettings"),
              testId: "reply-check-open-settings",
              onClick: () => {
                setOpen(false);
                useAppStore.getState().openSettings("ai");
              },
            }
          : { label: t("checks.tryAgain"), testId: "reply-check-try-again", onClick: runCheck },
    onClose: () => {
      dismissReplyCheckProblem(turnId);
      setOpen(false);
    },
  });

  return (
    <span data-testid="reply-check" data-turn-id={turnId} className="reply-check">
      <CheckButton
        view={view}
        open={open}
        place="line"
        onPress={onPress}
        onStop={run?.state === "working" ? stop : null}
      />
      {open && anchor.current && (
        <Popover
          anchor={anchor.current}
          placement={place === "line" ? "top-end" : "top-start"}
          onDismiss={() => setOpen(false)}
          aria-label={t("health.label")}
          data-testid="reply-check-card"
          className="check-card"
        >
          <HealthCardBody
            testId="reply"
            stage={stage}
            rows={rows}
            onRow={place === "reply" ? (_row, places) => openClaimAt(places) : null}
            problem={problemText ? problemOf(problemText) : null}
            everyResult={place === "reply" && evaluation.claims.length > 0 ? itemKey(item) : null}
            onAgain={run?.state !== "working" && !problemText ? runCheck : null}
          />
        </Popover>
      )}
    </span>
  );
}
