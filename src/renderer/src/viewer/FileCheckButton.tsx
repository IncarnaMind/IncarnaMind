/**
 * A file's Check (#4170), at the right of its tab's toolbar: the Note's button, its one press and
 * its card. The check is kept with the version shown; a press checks it, its results fill in as they
 * land, and Stop keeps what is done. A deck's and a workbook's card lists what needs a look; the
 * other kinds show it beside their text.
 */
import { useRef, useState } from "react";
import type { CheckItem, Document } from "../../../core/api";
import { useAskedAgent } from "../askedAgent";
import { CheckButton } from "../editor/CheckButton";
import { type CheckButtonView, checkButtonOf } from "../editor/checkButtonState";
import { cardStageOf } from "../editor/checkCardStage";
import { type CardProblem, HealthCardBody } from "../editor/HealthCardBody";
import { checkRows } from "../editor/healthCounts";
import { Popover } from "../editor/Popover";
import { ReferencesLine } from "../editor/ReferencesLine";
import { useEveryCheckResult } from "../editor/useEveryCheckResult";
import { useFileCheck } from "../fileCheck";
import { useLanguage, useT } from "../i18n";
import {
  dismissItemOutcome,
  itemKey,
  pressCheck,
  stopItemCheck,
  useItemChecks,
} from "../itemCheck";
import { useAppStore } from "../store";
import { FileAskAll } from "./FileAskAll";
import { FileCheckList } from "./FileCheckList";
import { fileCheckProblem } from "./fileCheckProblem";

/** The kinds of file a check reads: not a picture, nor a meeting's transcript. */
export const checksFile = (document: Document): boolean =>
  document.kind !== "image" && document.kind !== "transcript";

const listKindOf = (document: Document): "deck" | "workbook" | null =>
  document.kind === "pptx" ? "deck" : document.kind === "xlsx" ? "workbook" : null;

export function FileCheckButton({
  document,
  contentHash,
}: {
  document: Document;
  /** The version shown; null, the current one. */
  contentHash: string | null;
}) {
  const t = useT();
  const language = useLanguage();
  const file = useFileCheck(document.id, contentHash);
  const item: CheckItem = {
    kind: "file",
    documentId: document.id,
    ...(contentHash !== null && { contentHash }),
  };
  const key = itemKey(item);
  const appRunning = useItemChecks((state) => state.running[key] === true);
  const outcome = useItemChecks((state) => state.outcomes[key]);
  const asked = useAskedAgent(file ? { kind: "check", mindId: file.checkDoc.targetId } : null);
  const everyResult = useEveryCheckResult(key);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);

  const evaluation = file?.evaluation ?? null;
  const backgroundRun = asked?.asked.background === true && asked.asked.state === "working";
  const askedFailed = asked?.asked.state === "failed";
  const counted = file?.marks ?? [];
  const progress = appRunning
    ? {
        words: t("checkButton.checking.uncounted"),
        done: counted.filter((each) => each.state !== "checking").length,
        total: counted.length,
      }
    : backgroundRun && asked
      ? { words: asked.words, done: 0, total: 0, ...asked.asked.progress }
      : null;
  const problem = outcome && !appRunning ? fileCheckProblem(outcome, t) : null;
  const shownAsked = asked !== null && !backgroundRun;
  const view: CheckButtonView = checkButtonOf(
    {
      state: evaluation?.state ?? null,
      running: progress,
      asked: shownAsked ? { short: asked.short, words: asked.words, failed: askedFailed } : null,
      waiting: problem !== null || askedFailed,
      justChecked: false,
      wholeCheck: evaluation?.wholeCheck ?? false,
    },
    t,
    language,
  ) ?? {
    kind: "check",
    words: t("mindCheck.command"),
    count: null,
    short: null,
    title: t("mindCheck.command"),
    tone: "neutral",
    mark: "check",
    fresh: false,
    widest: t("checkButton.checking.uncounted"),
  };

  const runCheck = () => {
    setOpen(false);
    void pressCheck(item).then(() => {
      if (useItemChecks.getState().outcomes[key] && anchor.current) setOpen(true);
    });
  };
  const onPress = (from: HTMLElement) => {
    anchor.current = from;
    if (view.kind === "check" && !problem) runCheck();
    else setOpen((was) => !was);
  };
  const goTo = (page: number | null, quote: string) => {
    setOpen(false);
    void useAppStore
      .getState()
      .openDocument(
        { documentId: document.id, ...(page !== null && { pageFrom: page }), quote },
        { as: "here" },
      );
  };

  const health = evaluation?.health ?? null;
  const stage = health
    ? cardStageOf({
        progress,
        state: evaluation?.state ?? null,
        wholeCheck: evaluation?.wholeCheck ?? false,
        health,
        problem: problem !== null || askedFailed,
      })
    : null;
  const cardProblem: CardProblem | null = problem
    ? {
        text: problem.words,
        action:
          problem.next === "settings"
            ? {
                label: t("agents.ownCheck.openSettings"),
                testId: "file-check-open-settings",
                onClick: () => {
                  setOpen(false);
                  useAppStore.getState().openSettings("ai");
                },
              }
            : { label: t("checks.tryAgain"), testId: "file-check-try-again", onClick: runCheck },
        onClose: () => {
          dismissItemOutcome(item);
          setOpen(false);
        },
      }
    : askedFailed && asked
      ? {
          text: asked.words,
          action: {
            label: t("checks.tryAgain"),
            testId: "file-check-try-again",
            onClick: runCheck,
          },
          onClose: () => setOpen(false),
        }
      : null;
  const listKind = listKindOf(document);
  const running = progress !== null;
  const firstOf = (places: readonly number[]) => {
    const first = places[0];
    const claim = evaluation?.claims.find(
      (each) => first !== undefined && each.sentence.from <= first && first < each.sentence.to,
    );
    const mark = claim && counted.find((each) => each.checkId === claim.check.id);
    if (mark) goTo(mark.page, mark.text);
  };

  return (
    <span data-testid="file-check" data-document-id={document.id} className="file-check">
      <CheckButton
        view={view}
        open={open}
        place="strip"
        onPress={onPress}
        onStop={running ? () => void stopItemCheck(item) : null}
      />
      {open && anchor.current && (
        <Popover
          anchor={anchor.current}
          placement="bottom-end"
          onDismiss={() => setOpen(false)}
          aria-label={t("health.label")}
          data-testid="file-check-card"
          className="check-card"
        >
          <HealthCardBody
            testId="file"
            stage={stage}
            rows={health ? checkRows(health) : []}
            onRow={listKind ? null : (_row, places) => firstOf(places)}
            problem={cardProblem}
            everyResult={file && file.marks.length > 0 ? key : null}
            onAgain={!running && !cardProblem ? runCheck : null}
          >
            {listKind && file && (
              <FileCheckList kind={listKind} file={file} everyResult={everyResult} goTo={goTo} />
            )}
            {file && !running && (
              <FileAskAll file={file} documentId={document.id} onAsked={() => setOpen(false)} />
            )}
            {file && !running && (
              <ReferencesLine
                mindId={file.checkDoc.targetId}
                count={file.references.length}
                onShow={(blockId) => {
                  const reference = file.references.find((each) => each.blockId === blockId);
                  if (reference) goTo(file.verification?.pages[blockId] ?? null, reference.text);
                }}
              />
            )}
          </HealthCardBody>
        </Popover>
      )}
    </span>
  );
}
