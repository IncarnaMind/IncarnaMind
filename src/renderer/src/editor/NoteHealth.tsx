import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import { useEffect, useId, useRef, useState } from "react";
import type * as Y from "yjs";
import type { UnreadPlace } from "../../../shared/unreadPlaces";
import {
  type CheckProblem,
  checkSentences,
  dismissCheckProblem,
  setCheckCardOpen,
  useChecks,
} from "../checks";
import { type ProblemAction, ProblemLine } from "../components/ProblemLine";
import { UnreadFilesLine } from "../components/UnreadFilesLine";
import { useContradictionLine } from "../contradictions";
import { countItAction } from "../countIt";
import { errorMessage } from "../errors";
import { useLanguage, useT } from "../i18n";
import { focusNoteScope } from "../keptScope";
import { turnOffLocalMode } from "../localMode";
import { startMindCheck, useMindCheck, useMindCheckRun } from "../mindCheck";
import { allOutdated } from "../notCheckedWords";
import type { NoteState } from "../noteState";
import { useLocalModelSaved } from "../savedProviders";
import { useEmptyScopeLine } from "../scopeDocuments";
import { useAppStore } from "../store";
import { useCheckUnread } from "../unreadFiles";
import { unreadForCard } from "../unreadInChecks";
import { AddedDocumentsLine } from "./AddedDocumentsLine";
import { AnswerError } from "./AnswerView";
import { AskedCheckLine } from "./AskedCheckLine";
import { BlankAnswersRow } from "./BlankAnswersRow";
import { CheckCardHead, checkedByOf } from "./CheckCardHead";
import { CheckNotReady } from "./CheckNotReady";
import { Counted } from "./Counted";
import { askedAgain, type CardStage, readLess, rowShownAt } from "./checkCardStage";
import { useCardPlace } from "./checkPlace";
import { coverageOf, sameCoverage, shownClaims } from "./claimChecks";
import { OUTDATED_WORDS, ROW_WORDS, RowMark } from "./HealthCardBody";
import { type CheckRow, checkRows, type NoteHealth as Health } from "./healthCounts";
import { NoteLinkedPagesLine } from "./LinkedPagesLine";
import { goToSentence, scrollToPlace } from "./lookWalk";
import { MailThreadLine } from "./MailThreadLine";
import { CheckedMore } from "./MindCheckLine";
import { useRunModel } from "./ModelChip";
import { NotYetCitedRow } from "./NotYetCitedRow";
import { OpinionsLine } from "./OpinionsLine";
import { useOpinionChecks } from "./opinionChecks";
import { focusProposal } from "./ProposalBars";
import { pendingIn } from "./proposalReview";
import { useSignOffCounts } from "./signOffActions";
import { UncoveredLine } from "./UncoveredLine";
import { UnreadPlacesRow } from "./UnreadPlacesRow";

export { type CountedHealth, useHealth } from "./healthCache";

/**
 * The check badge's card for a Mind (#96, #909): where its check stands, said once at its top
 * (#3840); one row a state of its sentences (#2831), each moving to the next sentence in it, round
 * to the first; why a check gave nothing, with the one thing that helps; and the files the checks
 * couldn't read, if any.
 */
export function HealthCard({
  editor,
  doc,
  mindId,
  health,
  state,
  stage,
}: {
  editor: Editor;
  doc: Y.Doc;
  mindId: string;
  health: Health;
  state: NoteState | null;
  /** Where the Note's check stands (`cardStageOf`). */
  stage: CardStage | null;
}) {
  const t = useT();
  const language = useLanguage();
  const place = useCardPlace(mindId);
  const checkedAll = useMindCheckRun(doc);
  const opinions = useOpinionChecks(editor, doc);
  const { unread, narrowUnread } = useCheckUnread(editor, doc);
  const asking = useMindCheck((state) => state.asking[mindId] !== undefined);
  const coverage = useEditorState({
    editor,
    selector: ({ editor: current }) => coverageOf(shownClaims(current.state)),
    equalityFn: sameCoverage,
  });
  const runModel = useRunModel(doc);
  const running = useChecks((state) => state.running[mindId]);
  // The opinions left out show once in the card: on the last check's line when it shows.
  const opinionsHere = opinions.length > 0 && (Boolean(running) || !checkedAll);
  const problem = useChecks((state) => state.problems[mindId]);
  const smallModel = useChecks((state) => state.smallModel[mindId] === true);
  const contradictions = useContradictionLine(doc, mindId);
  const openSettings = useAppStore((state) => state.openSettings);
  const localModel = useLocalModelSaved();
  const folderName = useAppStore((state) => {
    const folderId =
      problem?.kind === "no-documents" || problem?.kind === "only-cited" ? problem.folderId : null;
    if (folderId === null) return null;
    return state.library?.groups.find((group) => group.id === folderId)?.name ?? null;
  });
  const emptyScope = useEmptyScopeLine(
    problem?.kind === "no-documents" ? (problem.chosen ?? null) : null,
  );
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  // A sentence is kept as written, as its card's button says; a chart as the User's view (#3715).
  const kept = [
    health.kept.length > 0 &&
      t(health.kept.length === 1 ? "health.kept.one" : "health.kept", {
        count: format(health.kept.length),
      }),
    health.keptCharts.length > 0 &&
      t(health.keptCharts.length === 1 ? "health.keptCharts.one" : "health.keptCharts", {
        count: format(health.keptCharts.length),
      }),
  ].filter((words): words is string => typeof words === "string");
  const signedOff = useSignOffCounts(editor);

  const outdated = state !== null && allOutdated(state);
  const rowText = (row: CheckRow, count: number) => {
    const key = row === "toCheck" && outdated ? OUTDATED_WORDS[ROW_WORDS[row]] : ROW_WORDS[row];
    return t(count === 1 ? `${key}.one` : key, { count: format(count) });
  };
  const rows = checkRows(health);
  const blanks = health.blankAnswers ?? [];
  const placesOf = (row: CheckRow): readonly number[] =>
    rows.find((each) => each.row === row)?.places ?? [];
  // The card keeps the height it opened with while a check runs (#2313): what the check's end
  // brings can land below it, and is scrolled into view where it lands (#3019).
  const notYetCitedRow = useRef<HTMLDivElement>(null);
  // Only a sentence Supported, not yet cited keeps the Note from Checked: a ✓ that cites nothing yet
  // waits in the row without taking the body's scroll from the rows above it (#3358).
  const waitingShown = running === undefined && health.notYetCited.length > 0;
  // What the last whole check left, under the rows. The health is counted a moment after the
  // record lands: until no claim says it is being checked, the line would speak of a check a row
  // still says is running (#2313).
  const landed = running === undefined && health.checking.length === 0 ? checkedAll : null;
  useEffect(() => {
    if (waitingShown) notYetCitedRow.current?.scrollIntoView({ block: "nearest" });
  }, [waitingShown]);

  const rowsRef = useRef<HTMLDivElement>(null);
  const cardOver = () => rowsRef.current?.closest(".check-card") ?? null;
  const goToPlace = ({ at }: Pick<UnreadPlace, "at">) => {
    if (editor.isDestroyed) return;
    const { doc } = editor.state;
    const node = at < doc.content.size ? doc.nodeAt(at) : null;
    if (!node) return;
    scrollToPlace(
      editor,
      NodeSelection.isSelectable(node)
        ? NodeSelection.create(doc, at)
        : TextSelection.near(doc.resolve(at)),
      at,
      cardOver(),
    );
    setCheckCardOpen(place, false);
  };
  const lastNext = useRef(-1);
  /** Goes to the next such sentence after the cursor, round to the first. */
  const goToNext = (row: CheckRow, byKeyboard = false) => {
    if (editor.isDestroyed) return;
    // Under All supported the line counts every supported sentence, those that can still be cited
    // among them, which no supported row lists: its Next goes to each (#3840).
    const targets =
      row === "supported" && stage?.kind === "clean"
        ? [...placesOf("supported"), ...health.citable].sort((a, b) => a - b)
        : placesOf(row);
    const { selection } = editor.state;
    // A footnote's number is selected whole: the walk goes on from the sentence of it last gone to.
    const walked = lastNext.current;
    const head = walked > selection.from && walked < selection.to ? walked : selection.head;
    const next = targets.find((pos) => pos > head) ?? targets[0];
    if (next === undefined) return;
    lastNext.current = next;
    goToSentence({ editor, mindId, place }, next, {
      card: cardOver(),
      ...(row === "look" && { walk: byKeyboard ? "card" : "note" }),
    });
  };

  const close = {
    label: t("checks.close"),
    testId: "checks-problem-close",
    onClick: () => dismissCheckProblem(mindId),
  };
  const row = (part: CheckRow) => {
    const count = placesOf(part).length;
    const text = rowText(part, count);
    if (part === "notYetCited")
      return (
        <NotYetCitedRow
          key={part}
          editor={editor}
          count={count}
          label={t("health.next", { part: text })}
          testId={`health-${part}`}
          rowRef={notYetCitedRow}
          onNext={() => goToNext(part)}
        >
          <Counted text={text} count={format(count)} />
        </NotYetCitedRow>
      );
    return (
      <button
        key={part}
        type="button"
        data-testid={`health-${part}`}
        data-count={count}
        data-part={part}
        className={
          part === "ownNotes" && rowShownAt(stage, "supported")
            ? "check-row check-row--under"
            : "check-row"
        }
        aria-label={t("health.next", { part: text })}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => goToNext(part, event.detail === 0)}
      >
        <span className="check-row-mark">
          <RowMark row={part} outdated={outdated} />
        </span>
        <span className="check-row-text">
          <Counted text={text} count={format(count)} />
        </span>
        <span className="check-row-next" aria-hidden="true">
          {t("badge.next")}
        </span>
      </button>
    );
  };

  const waitingChanges = useEditorState({
    editor,
    selector: ({ editor: current }) => pendingIn(current.state).length,
  });
  const checkedBy = useEditorState({ editor, selector: checkedByOf });
  const onlyWaiting =
    !running &&
    waitingChanges > 0 &&
    problem?.kind !== "waiting" &&
    (state === null || problem?.kind === "no-claims");

  return (
    <>
      <CheckCardHead
        stage={stage}
        doc={doc}
        mindId={mindId}
        checkedBy={checkedBy}
        onNext={goToNext}
      />
      {state === null && health.skipped > 0 && !problem && !onlyWaiting && (
        <p data-testid="health-no-claims" className="mind-health-line">
          {t("checks.problem.no-claims")}
        </p>
      )}
      {onlyWaiting && (
        <ProblemLine
          testId="checks-decide-waiting"
          className="mind-health-line"
          action={{
            label: t(
              waitingChanges === 1 ? "checks.decideWaiting.go.one" : "checks.decideWaiting.go",
            ),
            testId: "checks-go-to-waiting",
            onClick: () => {
              dismissCheckProblem(mindId);
              setCheckCardOpen(place, false);
              const first = pendingIn(editor.state)[0];
              if (first) focusProposal(editor, first);
            },
          }}
        >
          {t(waitingChanges === 1 ? "checks.decideWaiting.one" : "checks.decideWaiting")}
        </ProblemLine>
      )}
      <MailThreadLine editor={editor} doc={doc} mindId={mindId} running={running !== undefined} />
      <AddedDocumentsLine doc={doc} mindId={mindId} />
      <NoteLinkedPagesLine editor={editor} mindId={mindId} />
      <div ref={rowsRef} className="check-rows" data-testid="mind-health">
        {rows
          .filter(({ row: part }) => rowShownAt(stage, part, readLess(checkedAll)))
          .map(({ row: part }) => row(part))}
        {stage?.kind !== "checking" && state?.unreadPlaces && (
          <UnreadPlacesRow
            places={state.unreadPlaces}
            testId="health-unread-places"
            onShow={goToPlace}
          />
        )}
        {stage?.kind !== "checking" && (health.checkedAt ?? health.lastCheckedAt) && (
          <BlankAnswersRow
            blanks={blanks}
            testId="health-blank-answers"
            onNext={() => {
              const { head } = editor.state.selection;
              const next = blanks.find(({ at }) => at > head) ?? blanks[0];
              if (next) goToPlace(next);
            }}
          />
        )}
      </div>
      {(kept.length > 0 || opinionsHere) && (
        <p data-testid="health-kept" className="mind-health-line">
          {kept.join(" · ")}
          {kept.length > 0 && opinionsHere && " · "}
          {opinionsHere && <OpinionsLine editor={editor} doc={doc} mindId={mindId} className="" />}
        </p>
      )}
      {health.tableCells.length > 0 && (
        <p data-testid="health-table-cells" className="mind-health-line">
          {t("health.tableCells", { count: format(health.tableCells.length) })}
        </p>
      )}
      {/* The User's own checks (#1933), on a line of their own: never a check result. */}
      {(signedOff.checked > 0 || signedOff.changed > 0) && (
        <p data-testid="health-sign-offs" className="mind-health-line">
          {signedOff.checked > 0 && t("signOff.count.mine", { count: format(signedOff.checked) })}
          {signedOff.checked > 0 && signedOff.changed > 0 && (
            <span className="mind-health-sep" aria-hidden="true">
              {" · "}
            </span>
          )}
          {signedOff.changed > 0 &&
            t("signOff.count.changed", { count: format(signedOff.changed) })}
        </p>
      )}
      {landed && (
        <CheckedMore
          run={landed}
          editor={editor}
          doc={doc}
          mindId={mindId}
          unexamined={health.unexamined.length}
        />
      )}
      {((smallModel && rows.length > 0) ||
        (contradictions?.kind !== "asking" && contradictions?.run.smallModel)) && (
        <p data-testid="checks-small-model" className="mind-health-line mind-health-note">
          {t("checks.smallModel")}
        </p>
      )}
      {!running && problem?.kind === "not-ready" && (
        <CheckNotReady mindId={mindId} readiness={problem.readiness} />
      )}
      {!running && (
        <AskedCheckLine
          mindId={mindId}
          waiting={
            stage?.kind === "partly-checked"
              ? "rest"
              : state?.notChecked === 0 && askedAgain(state) === 0
                ? "none"
                : null
          }
        />
      )}
      {!running && problem?.kind === "local-mode" && (
        <ProblemLine
          testId="checks-problem"
          className="mind-health-line"
          action={{
            label: t("localMode.turnOff"),
            onClick: () => {
              dismissCheckProblem(mindId);
              void turnOffLocalMode().catch((error: unknown) =>
                useAppStore.getState().reportError(error),
              );
            },
          }}
          {...(localModel && {
            also: {
              label: t("answer.error.chooseModel"),
              onClick: () => {
                dismissCheckProblem(mindId);
                openSettings("ai", "chat-model");
              },
            },
          })}
        >
          {t("checks.problem.local-mode")}
        </ProblemLine>
      )}
      {!running && !asking && !problem && coverage.mostlyUncovered && (
        <UncoveredLine
          className="mind-health-line"
          onCheckAll={
            !coverage.canWiden
              ? undefined
              : checkedAll
                ? () => void startMindCheck(mindId, "all", { allDocuments: true })
                : coverage.range && coverage.action
                  ? () =>
                      void checkSentences(
                        editor,
                        mindId,
                        doc,
                        coverage.action ?? "check-against-documents",
                        {
                          ...(coverage.range && { ranges: [coverage.range] }),
                          allDocuments: true,
                        },
                      )
                  : undefined
          }
        />
      )}
      {!running && problem?.kind === "no-documents" && emptyScope !== null && (
        <ProblemLine
          testId="checks-problem"
          className="mind-health-line"
          action={
            problem.checkAll && {
              label: t("checks.checkAll"),
              testId: "checks-check-all",
              onClick: () => {
                dismissCheckProblem(mindId);
                problem.checkAll?.();
              },
            }
          }
          also={{
            label: t("checks.changeScope"),
            testId: "checks-change-scope",
            onClick: () => {
              dismissCheckProblem(mindId);
              setCheckCardOpen(place, false);
              focusNoteScope(mindId);
            },
          }}
        >
          {emptyScope}
        </ProblemLine>
      )}
      {!running && problem?.kind === "no-documents" && emptyScope === null && (
        <ProblemLine
          testId="checks-problem"
          className="mind-health-line"
          action={
            problem.sharedText
              ? countItAction(problem.sharedText, t, () => dismissCheckProblem(mindId))
              : {
                  label: t("checks.addFiles"),
                  testId: "checks-add-files",
                  onClick: () => void useAppStore.getState().pickDocuments(),
                }
          }
          also={close}
        >
          {problem.sharedText
            ? t("checks.problem.no-documents.sharedText", { name: problem.sharedText.documentName })
            : problem.unsearchable
              ? t(`checks.problem.no-documents.${problem.unsearchable}`)
              : folderName
                ? t("checks.problem.no-documents.folder", { folder: folderName })
                : t("checks.problem.no-documents.all")}
        </ProblemLine>
      )}
      {!running && problem?.kind === "waiting" && (
        <ProblemLine
          testId="checks-waiting"
          className="mind-health-line"
          action={{
            label: t(
              problem.changeIds.length === 1
                ? "checks.decideWaiting.go.one"
                : "checks.decideWaiting.go",
            ),
            testId: "checks-go-to-waiting",
            onClick: () => {
              dismissCheckProblem(mindId);
              setCheckCardOpen(place, false);
              const target =
                pendingIn(editor.state).find((each) => problem.changeIds.includes(each.id)) ??
                pendingIn(editor.state)[0];
              if (target) focusProposal(editor, target);
            },
          }}
          also={close}
        >
          {t(problem.changeIds.length === 1 ? "checks.decideWaiting.one" : "checks.decideWaiting")}
        </ProblemLine>
      )}
      {!running && problem?.kind === "find-failed" && (
        <AnswerError
          kind={problem.error.kind}
          modelId={runModel.modelId}
          providerId={runModel.providerId}
          resetsAt={problem.error.resetsAt ?? null}
          signInRoute={problem.error.signInRoute ?? null}
          details={problem.error.message}
          failedAt={problem.failedAt}
          onRetry={problem.retry}
          onOpenSettings={openSettings}
        />
      )}
      {!running && problem?.kind === "failed" && (
        <FailedCheckProblem mindId={mindId} problem={problem} close={close} />
      )}
      {!running &&
        problem &&
        !(problem.kind === "no-claims" && onlyWaiting) &&
        problem.kind !== "not-ready" &&
        problem.kind !== "local-mode" &&
        problem.kind !== "no-documents" &&
        problem.kind !== "waiting" &&
        problem.kind !== "find-failed" &&
        problem.kind !== "failed" && (
          <ProblemLine testId="checks-problem" className="mind-health-line" action={close}>
            {problem.kind === "only-cited"
              ? t("checks.problem.only-cited.folder", { folder: folderName ?? "" })
              : problem.kind === "running"
                ? t("mindCheck.alreadyChecking")
                : t(`checks.problem.${problem.kind}`)}
          </ProblemLine>
        )}
      <UnreadFilesLine
        files={unreadForCard(unread, narrowUnread, state)}
        testId="checks-unread"
        className="mind-unread"
      />
    </>
  );
}

/** A check that failed: what it said under Details, and Try again where it can run again. */
function FailedCheckProblem({
  mindId,
  problem,
  close,
}: {
  mindId: string;
  problem: Extract<CheckProblem, { kind: "failed" }>;
  close: ProblemAction;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const cause = errorMessage(problem.error, t);
  return (
    <ProblemLine
      testId="checks-problem"
      title={cause}
      className="mind-health-line"
      action={
        problem.retry
          ? {
              label: t("checks.tryAgain"),
              testId: "checks-try-again",
              onClick: () => {
                dismissCheckProblem(mindId);
                problem.retry?.();
              },
            }
          : close
      }
      also={problem.retry ? close : undefined}
      disclosure={
        cause === ""
          ? undefined
          : {
              toggle: (
                <button
                  type="button"
                  data-testid="checks-problem-details"
                  aria-expanded={open}
                  aria-controls={panel}
                  onClick={() => setOpen(!open)}
                  className="rounded-sm text-accent underline-offset-2 hover:underline"
                >
                  {t("details.label")}
                </button>
              ),
              panel: open ? (
                <p
                  id={panel}
                  data-testid="checks-problem-details-text"
                  className="mt-1 break-words"
                >
                  {cause}
                </p>
              ) : null,
            }
      }
    >
      {t("checks.problem.failed")}
    </ProblemLine>
  );
}
