/**
 * The Note's Check button (`CheckButton`) on a cited Note-conversation reply (#3889): shown on
 * the folded foot line and in the opened reply footer. Pressing "Check N" starts the claim check
 * right away through the User's own AI; once checked, shows "Checked" or "N need a look" and opens
 * the conversation (from the foot line) or the reply's Checks card (in the opened reply).
 */
import { useRef, useState } from "react";
import type { NoteCitation } from "../../../../core/api";
import { setOpenClaim } from "../../checks";
import { openClaudeCodeSignIn } from "../../claudeCodeInstall";
import { CheckButton } from "../../editor/CheckButton";
import { Counted } from "../../editor/Counted";
import { cardHeadWords, cardStageOf } from "../../editor/checkCardStage";
import { useCardPlace } from "../../editor/checkPlace";
import type { CheckRow } from "../../editor/healthCounts";
import { Popover } from "../../editor/Popover";
import { useLanguage, useT } from "../../i18n";
import {
  dismissReplyCheckProblem,
  setReplyEveryResult,
  startReplyCheck,
  stopReplyCheck,
  useReplyCheckView,
  useReplyEveryResult,
} from "../../replyCheck";
import { useAppStore } from "../../store";
import { ClaimMarkIcon, NotYetCitedIcon } from "../icons";
import { ProblemLine } from "../ProblemLine";

const ROW_WORDS = {
  look: "checks.row.look",
  supported: "checks.row.supported",
  ownNotes: "checks.row.ownNotes",
  notYetCited: "checks.row.canBeCited",
  ownViews: "checks.row.ownViews",
  checking: "checks.row.checking",
  toCheck: "checks.row.notChecked",
  cantCheck: "checks.row.cantCheck",
} as const;

function RowMark({ row }: { row: CheckRow }) {
  switch (row) {
    case "look":
      return <ClaimMarkIcon state="unsupported" className="mind-health-icon" />;
    case "supported":
      return <ClaimMarkIcon state="supported" className="mind-health-icon" />;
    case "ownNotes":
      return <ClaimMarkIcon state="supported" ownNoteOnly className="mind-health-icon" />;
    case "notYetCited":
      return <NotYetCitedIcon className="mind-health-icon mind-health-icon--wide" />;
    case "ownViews":
      return <ClaimMarkIcon state="own-view" className="mind-health-icon" />;
    case "checking":
      return <ClaimMarkIcon state="checking" className="mind-health-icon" />;
    case "toCheck":
    case "cantCheck":
      return <ClaimMarkIcon state="not-checked" className="mind-health-icon" />;
  }
}

export function ReplyCheckButton({
  turnId,
  mindId,
  pairingId,
  reply,
  citations,
  checkDoc,
  place,
  onOpenReply,
}: {
  turnId: string;
  mindId: string;
  pairingId?: string;
  reply: string;
  citations: readonly NoteCitation[];
  checkDoc: Uint8Array | null;
  place: "line" | "reply";
  onOpenReply?: () => void;
}) {
  const t = useT();
  const language = useLanguage();
  const cardPlace = useCardPlace(mindId);
  const everyResult = useReplyEveryResult(turnId);
  const state = useReplyCheckView({ turnId, mindId, reply, citations, checkDoc });
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);

  if (!state) return null;

  const { evaluation, view, rows, run, problemText } = state;
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  const runCheck = () => {
    setOpen(false);
    void startReplyCheck(turnId, pairingId)
      .then((started) => {
        if (!started && anchor.current) setOpen(true);
      })
      .catch(useAppStore.getState().reportError);
  };
  const stop = () => {
    void stopReplyCheck(turnId).catch(useAppStore.getState().reportError);
  };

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
  const head = stage ? cardHeadWords(stage, t, language) : null;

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
          {head && stage && (
            <div className="check-card-head" data-testid="check-card-head" data-stage={stage.kind}>
              <span className="check-card-head-mark" aria-hidden="true">
                {stage.kind === "not-checked" && <ClaimMarkIcon state="not-checked" />}
                {stage.kind === "checking" && <span className="check-card-head-dot" />}
                {stage.kind === "clean" && <ClaimMarkIcon state="supported" />}
              </span>
              <span className="check-card-head-words">{head.words}</span>
              {head.aside && (
                <span className="check-card-head-aside" data-testid="check-card-head-aside">
                  {head.aside}
                </span>
              )}
            </div>
          )}
          {problemText && (
            <ProblemLine
              testId="reply-check-problem"
              className="mind-health-line"
              action={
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
                    : {
                        label: t("checks.tryAgain"),
                        testId: "reply-check-try-again",
                        onClick: runCheck,
                      }
              }
              also={{
                label: t("checks.close"),
                onClick: () => {
                  dismissReplyCheckProblem(turnId);
                  setOpen(false);
                },
              }}
            >
              {problemText}
            </ProblemLine>
          )}
          {rows.length > 0 && (
            <div className="check-rows" data-testid="reply-check-rows">
              {rows.map(({ row, places }) => {
                const count = places.length;
                const words = t(count === 1 ? `${ROW_WORDS[row]}.one` : ROW_WORDS[row], {
                  count: format(count),
                });
                const clickable =
                  place === "reply" &&
                  evaluation.claims.some(
                    (each) =>
                      places[0] !== undefined &&
                      each.sentence.from <= places[0] &&
                      places[0] < each.sentence.to,
                  );
                return (
                  <button
                    key={row}
                    type="button"
                    data-testid={`reply-health-${row}`}
                    data-count={count}
                    disabled={!clickable}
                    className="check-row"
                    onClick={() => openClaimAt(places)}
                  >
                    <span className="check-row-mark">
                      <RowMark row={row} />
                    </span>
                    <span className="check-row-text">
                      <Counted text={words} count={format(count)} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {place === "reply" && evaluation.claims.length > 0 && (
            <label className="every-result-switch">
              <input
                type="checkbox"
                data-testid="reply-every-result"
                checked={everyResult}
                onChange={(event) => setReplyEveryResult(turnId, event.currentTarget.checked)}
              />
              <span>{t("checks.everyResult")}</span>
            </label>
          )}
          {run?.state !== "working" && !problemText && (
            <div className="check-card-foot">
              <button
                type="button"
                data-testid="reply-check-again"
                className="check-card-again"
                onClick={runCheck}
              >
                {t("claim.checkAgain")}
              </button>
            </div>
          )}
        </Popover>
      )}
    </span>
  );
}
