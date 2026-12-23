/**
 * The one Check of a file's or a Canvas's version (#4170), at the right of its tab's header: the
 * Note's button, its one press and its card. The check is kept with the version shown; a press
 * checks it, its results fill in as they land, and Stop keeps what is done. Where there is no text
 * to draw marks beside (a deck, a workbook, a Canvas), the card lists what needs a look.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CanvasPageText } from "../../../core/api";
import { useAskedAgent } from "../askedAgent";
import { useChecks } from "../checks";
import { UnreadFilesLine } from "../components/UnreadFilesLine";
import { buttonStyle } from "../components/ui";
import {
  addedChecksOf,
  DocumentsSinceLine,
  useWatchDocumentsSince,
} from "../editor/AddedDocumentsLine";
import { checkCardPlacing } from "../editor/CheckBadge";
import { CheckButton } from "../editor/CheckButton";
import { checkButtonOf } from "../editor/checkButtonState";
import { askedAgain, cardStageOf } from "../editor/checkCardStage";
import { useCardPlace } from "../editor/checkPlace";
import { coverageOf } from "../editor/claimChecks";
import { HealthCardBody } from "../editor/HealthCardBody";
import { type CheckRow, checkRows } from "../editor/healthCounts";
import { Popover } from "../editor/Popover";
import { ReferencesLine } from "../editor/ReferencesLine";
import { UncoveredLine } from "../editor/UncoveredLine";
import { UnreadPlacesRow } from "../editor/UnreadPlacesRow";
import { useEveryCheckResult } from "../editor/useEveryCheckResult";
import type { FileCheckView } from "../fileCheck";
import {
  type CheckedItem,
  readCheckDocNow,
  readWaitingCheckDoc,
  useCheckDocUnreadable,
  useItemTarget,
} from "../fileCheckStore";
import { useLanguage, useT } from "../i18n";
import { cardAfterPress, cardShown, pressCheckFrom, useCardWanted } from "../itemCard";
import { itemKey, lastAskedOf, stopItemCheck, useItemChecks } from "../itemCheck";
import { allOutdated } from "../notCheckedWords";
import { differsOf } from "../noteState";
import { useAppStore } from "../store";
import type { CheckPlace } from "./checkEditor";
import { FileAskAll } from "./FileAskAll";
import { FileCheckList, type ListKind } from "./FileCheckList";
import { FixedSinceLine } from "./FixedSinceLine";
import { fileCheckProblem, itemCheckButtonView } from "./fileCheckProblem";
import { showClaim } from "./fileClaims";
import { lookOrder, nextPlace, rememberLooked } from "./lookOrder";
import { marksBesideText, opensInPlace } from "./opensInPlace";
import { forgetFileChanged, useEditAsNote, useFileChanged } from "./useEditAsNote";
import { useItemCardProblem } from "./useItemCardProblem";

export function ItemCheckButton({
  place,
  version,
  file,
  wordFile = null,
  listKind,
  goTo,
  readPage,
  note,
  more,
}: {
  place: CheckPlace;
  /** The file's current content hash; ignores any cached outcome recorded for an older version. */
  version?: string;
  file: FileCheckView | null;
  /** A Word file's name: one that can be edited as a Note once checked. */
  wordFile?: string | null;
  /** What the card lists. */
  listKind: ListKind;
  /** Shows the item at a page, at the words `quote` there; without them, at the page itself. */
  goTo(page: number | null, quote: string | null): void;
  /** A Canvas's text as its page shows it now, for its first check; null when it can't be read. */
  readPage?: () => Promise<CanvasPageText | null>;
  /** A line under the card's counts. */
  note?: ReactNode;
  /** The result card's ⋯ menu (e.g. Word export with comments); omitted when none applies. */
  more?: (close: () => void) => ReactNode;
}) {
  const t = useT();
  const language = useLanguage();
  const { item } = place;
  const versionedItem: CheckedItem =
    item.kind === "file" && !item.contentHash && version ? { ...item, contentHash: version } : item;
  const key = itemKey(item);
  const appRunning = useItemChecks((state) => state.running[key] === true);
  const rawOutcome = useItemChecks((state) => state.outcomes[key]);
  const outcomeHash = useItemChecks((state) => state.outcomeHashes[key]);
  const outcome = version && outcomeHash && outcomeHash !== version ? undefined : rawOutcome;
  const knownTargetId = useItemTarget(versionedItem);
  const unreadable = useCheckDocUnreadable(versionedItem);
  const targetId = file?.checkDoc.targetId ?? knownTargetId;
  const asked = useAskedAgent(targetId ? { kind: "check", mindId: targetId } : null, {
    item: true,
  });
  const everyResult = useEveryCheckResult(key);
  const [open, setOpen] = useState(false);
  const tab = useCardPlace(targetId ?? key);
  const sentenceCard = useChecks((state) => state.openClaim[tab] ?? null);
  const cardOpen = open ? key : sentenceCard;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read each time another card opens, not for each new object of the same item
  useEffect(() => {
    if (cardOpen !== null) readWaitingCheckDoc(versionedItem);
  }, [cardOpen]);
  const [retryingRead, setRetryingRead] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);
  const lastShown = useRef<{ row: CheckRow; place: number } | null>(null);

  const evaluation = file?.evaluation ?? null;
  const backgroundRun = asked?.asked.background === true && asked.asked.state === "working";
  const askedFailed = asked?.asked.state === "failed";
  const counted = file?.marks ?? [];
  const progress = retryingRead
    ? { words: t("checkButton.checking.uncounted"), done: 0, total: 0 }
    : appRunning
      ? {
          words: t("checkButton.checking.uncounted"),
          done: counted.filter((each) => each.state !== "checking").length,
          total: counted.length,
        }
      : backgroundRun && asked
        ? { words: asked.words, done: 0, total: 0, ...asked.asked.progress }
        : null;
  const readProblem = unreadable && progress === null;
  const problem = readProblem
    ? { words: t("checks.resultsUnreadable"), next: "again" as const }
    : outcome && !appRunning
      ? fileCheckProblem(outcome, t, language)
      : null;
  const shownAsked = asked !== null && !backgroundRun;
  const asNote = useEditAsNote(
    item,
    wordFile !== null &&
      counted.length > 0 &&
      !progress &&
      !unreadable &&
      (!shownAsked || askedFailed)
      ? (version ?? null)
      : null,
    { name: wordFile ?? "", onOpened: () => setOpen(false) },
  );
  const changed = useFileChanged(key) && !progress;
  const normalView = itemCheckButtonView(
    {
      state: evaluation?.state ?? null,
      wholeCheck: evaluation?.wholeCheck ?? false,
      ranToEnd: evaluation?.checkRun?.stop === null,
      hasCheckDoc: file !== null,
      referenceCount: file?.references.length ?? 0,
      referencesLeftOut: file?.referencesLeftOut ?? 0,
      unreadPlaces: evaluation?.health.unreadPlaces ?? [],
      running: progress,
      asked: shownAsked ? { short: asked.short, words: asked.words, failed: askedFailed } : null,
      outcome,
      appRunning,
    },
    t,
    language,
  );
  const failedView = readProblem
    ? checkButtonOf(
        {
          state: null,
          running: null,
          asked: null,
          failed: problem?.words,
          waiting: true,
          justChecked: false,
          wholeCheck: false,
        },
        t,
        language,
      )
    : null;
  const view = failedView ?? normalView;

  const retryRead = () => {
    setRetryingRead(true);
    void readCheckDocNow(versionedItem, targetId ?? undefined).finally(() =>
      setRetryingRead(false),
    );
  };

  const health = evaluation?.health ?? null;
  // Stopped, or some sentences left unreported: the next check goes on with those.
  const unfinished =
    health !== null && health.toCheck.length > health.failed.length + health.recheck.length;

  const again = askedAgain(evaluation?.state ?? null);
  const nothingWaits = health !== null && health.toCheck.length === 0 && again === 0;
  /** Asks what the check that gave nothing was asked for; one not pressed in this window, by what waits. */
  const tryAgain = (pairingId?: string) => {
    const last = lastAskedOf(item) ?? { again: askedFailed, added: false };
    runCheck(last.again && nothingWaits, pairingId, last.added);
  };

  useWatchDocumentsSince(
    file ? targetId : null,
    evaluation ? addedChecksOf(evaluation, evaluation.claims) : "",
    progress !== null,
  );

  const runCheck = (again = false, pairingId?: string, added = false) => {
    setOpen(false);
    void (async () => {
      const page = file === null && readPage ? await readPage() : undefined;
      if (page !== null)
        await pressCheckFrom(item, page, {
          again,
          ...(added && { added }),
          ...(pairingId !== undefined && { pairingId }),
        });
    })();
  };
  const checkNewVersion = () => {
    forgetFileChanged(key);
    if (item.kind !== "file" || !item.contentHash) return runCheck();
    setOpen(false);
    const current = { kind: "file", documentId: item.documentId } as const;
    void useAppStore
      .getState()
      .openDocument({ documentId: item.documentId }, { as: "here" })
      .then(() => pressCheckFrom(current));
  };
  const onPress = (from: HTMLElement) => {
    anchor.current = from;
    if (view.kind === "check" && outcome?.kind !== "nothing") runCheck();
    else setOpen((was) => !was);
  };
  const pill = useRef<HTMLButtonElement>(null);
  const cardWanted = useCardWanted(key);
  useEffect(() => {
    if (!cardWanted || !pill.current) return;
    cardShown(key);
    if (cardWanted === "outcome" && !cardAfterPress(item) && !changed) return;
    anchor.current = pill.current;
    setOpen(true);
  }, [cardWanted, changed, key, item]);
  const shownAt = (page: number | null, quote: string | null) => {
    setOpen(false);
    goTo(page, quote);
  };

  const stage =
    health && !unreadable
      ? cardStageOf({
          progress,
          state: evaluation?.state ?? null,
          wholeCheck: (evaluation?.wholeCheck ?? false) && !unfinished,
          health,
          problem: problem !== null || askedFailed,
        })
      : null;
  const cardProblem = useItemCardProblem({
    item,
    version,
    wordFile,
    targetId,
    outcome,
    problem,
    asked: askedFailed ? asked : null,
    rest: stage?.kind === "partly-checked",
    onTryAgain: readProblem ? retryRead : () => tryAgain(),
    onCheckWith: ({ id }) => tryAgain(id),
    changed: changed
      ? { text: t("checks.file.changed", { name: wordFile ?? "" }), onCheck: checkNewVersion }
      : null,
    onClose: () => setOpen(false),
  });
  const running = progress !== null;
  const itemState = evaluation?.state ?? null;
  const markAt = (place: number) => {
    const claim = evaluation?.claims.find(
      (each) => each.sentence.from <= place && place < each.sentence.to,
    );
    return claim && counted.find((each) => each.checkId === claim.check.id);
  };
  const toLook = file && !unreadable ? lookOrder(file, t, language) : [];
  const openNext = () => {
    const next = file && nextPlace(file, toLook, tab);
    if (!next) return;
    if (!opensInPlace(listKind, file)) {
      rememberLooked(tab, next);
      return shownAt(next.page, next.words);
    }
    setOpen(false);
    showClaim(tab, next.checkId);
  };
  const goToNext = (row: CheckRow, places: readonly number[]) => {
    if (row === "look") return openNext();
    const last = lastShown.current?.row === row ? lastShown.current.place : -1;
    const marked = places.filter((place) => markAt(place) !== undefined);
    const next = marked.find((place) => place > last) ?? marked[0];
    const mark = next === undefined ? undefined : markAt(next);
    if (next === undefined || !mark) return;
    lastShown.current = { row, place: next };
    shownAt(mark.page, mark.text);
  };

  return (
    <>
      <CheckButton
        of={key}
        view={view}
        open={open}
        place="strip"
        pill={pill}
        onPress={onPress}
        onStop={running && !retryingRead ? () => void stopItemCheck(item) : null}
      />
      {open && anchor.current && (
        <Popover
          anchor={anchor.current}
          placement="bottom-end"
          middleware={checkCardPlacing}
          onDismiss={() => setOpen(false)}
          aria-label={t("health.label")}
          data-testid="file-check-card"
          className="check-card"
        >
          <HealthCardBody
            testId="file"
            stage={stage}
            more={!running && more ? more(() => setOpen(false)) : undefined}
            rows={health && !unreadable ? checkRows(health) : []}
            formulasToLook={unreadable ? 0 : differsOf(file?.verification ?? null)}
            neutralCount={listKind === "workbook"}
            onRow={goToNext}
            canGo={(places, row) =>
              row === "look"
                ? toLook.length > 0
                : marksBesideText(listKind) && places.some((place) => markAt(place) !== undefined)
            }
            problem={cardProblem}
            silent={asked?.silent}
            everyResult={!unreadable && file && file.marks.length > 0 ? key : null}
            outdated={itemState !== null && allOutdated(itemState)}
            again={again}
            onAgain={!running && !cardProblem ? () => runCheck(!unfinished && again === 0) : null}
          >
            {!unreadable && !running && file && (
              <DocumentsSinceLine
                targetId={file.checkDoc.targetId}
                closed={file.checkDoc.targetId}
                onCheck={() => runCheck(false, undefined, true)}
              />
            )}
            {!unreadable &&
              !running &&
              !cardProblem &&
              coverageOf(evaluation?.claims ?? []).mostlyUncovered && (
                <UncoveredLine className="mind-health-line" />
              )}
            {!unreadable && !running && file && <FixedSinceLine file={file} />}
            {!unreadable && !running && health && (
              <div className="check-rows">
                <UnreadPlacesRow
                  places={health.unreadPlaces ?? []}
                  pictures={file?.verification?.unread?.pictures}
                  testId="file-unread-places"
                  onShow={({ page, words }) => shownAt(page ?? null, words || null)}
                />
              </div>
            )}
            {!unreadable && !running && (
              <UnreadFilesLine
                files={evaluation?.unread ?? []}
                testId="file-unread"
                className="mind-unread"
              />
            )}
            {!unreadable && note}
            {!unreadable && file && file.referencesLeftOut > 0 && (
              <p data-testid="file-check-references-left-out" className="check-card-note">
                {t(file.referencesLeftOut === 1 ? "references.leftOut.one" : "references.leftOut", {
                  count: new Intl.NumberFormat(language).format(file.referencesLeftOut),
                })}
              </p>
            )}
            {!unreadable && file && (
              <FileCheckList
                kind={listKind}
                file={file}
                everyResult={everyResult}
                goTo={shownAt}
                onShown={() => setOpen(false)}
              />
            )}
            {!unreadable && file && !running && (
              <FileAskAll
                file={file}
                place={place}
                neutralCount={listKind === "workbook"}
                last={
                  asNote && (
                    <button
                      type="button"
                      data-testid="file-check-edit-as-note"
                      disabled={asNote.working}
                      className={buttonStyle("secondary", "sm")}
                      onClick={asNote.run}
                    >
                      {t("checks.file.editAsNote")}
                    </button>
                  )
                }
                onAsked={() => setOpen(false)}
              />
            )}
            {!unreadable && file && (
              <ReferencesLine
                mindId={file.checkDoc.targetId}
                count={file.references.length}
                withheld={file.referencesWithheld}
                waiting={running}
                onShow={(blockId) => {
                  const reference = file.references.find((each) => each.blockId === blockId);
                  if (reference) shownAt(file.verification?.pages[blockId] ?? null, reference.text);
                }}
              />
            )}
          </HealthCardBody>
        </Popover>
      )}
    </>
  );
}
