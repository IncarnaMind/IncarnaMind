/**
 * The one check card's body (#4170): where a check stands, said once at its top; one row a state of
 * its sentences; why a check gave nothing, with the one thing that helps; what the check lists
 * (a deck's slides, a workbook's cells); every result; and Check again. A Note's card (`HealthCard`)
 * draws its rows the same way, and a reply's and a file's card is this, read from the check's
 * document.
 */
import type { ReactNode } from "react";
import type * as Y from "yjs";
import type { MessageKey } from "../../../shared/i18n";
import { ClaimMarkIcon, NotYetCitedIcon } from "../components/icons";
import { type ProblemAction, ProblemLine } from "../components/ProblemLine";
import { useLanguage, useT } from "../i18n";
import { ConnectAiLine } from "./ConnectAiLine";
import { Counted } from "./Counted";
import { type CardStage, cardHeadWords } from "./checkCardStage";
import { EveryResultSwitch } from "./EveryResultSwitch";
import type { CheckRow } from "./healthCounts";

export const ROW_WORDS = {
  look: "checks.row.look",
  supported: "checks.row.supported",
  ownNotes: "checks.row.ownNotes",
  notYetCited: "checks.row.canBeCited",
  ownViews: "checks.row.ownViews",
  checking: "checks.row.checking",
  toCheck: "checks.row.notChecked",
  cantCheck: "checks.row.cantCheck",
} as const satisfies Record<CheckRow, MessageKey>;

export const ITEM_ROW_WORDS = {
  look: "checks.row.item.look",
  supported: "checks.row.item.supported",
  ownNotes: "checks.row.item.ownNotes",
  notYetCited: "checks.row.item.canBeCited",
  ownViews: "checks.row.item.ownViews",
  checking: "checks.row.item.checking",
  toCheck: "checks.row.item.notChecked",
  cantCheck: "checks.row.item.cantCheck",
} as const satisfies Record<CheckRow, MessageKey>;

export function RowMark({ row }: { row: CheckRow }) {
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

/** The card's head: where the check stands, said once (#3840), as a Note's card says it. */
function CheckCardTitle({ stage, more }: { stage: CardStage | null; more?: ReactNode }) {
  const t = useT();
  const language = useLanguage();
  const head = stage ? cardHeadWords(stage, t, language) : null;
  if (!head || !stage) return null;
  return (
    <div
      className={more ? "check-card-head check-card-head--more" : "check-card-head"}
      data-testid="check-card-head"
      data-stage={stage.kind}
    >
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
      {more}
    </div>
  );
}

export interface CardProblem {
  text: string;
  before?: ProblemAction;
  action: ProblemAction;
  onClose: () => void;
}

/** No AI is connected: said, and answered, as on a Note's card. */
export interface CardNeedsAi {
  needsAi: true;
  onLeave: () => void;
  onClose: () => void;
}

export function HealthCardBody({
  testId,
  stage,
  more,
  rows: counted,
  formulasToLook = 0,
  neutralCount = false,
  onRow,
  canGo = (places) => places.length > 0,
  problem,
  everyResult,
  onAgain,
  children,
}: {
  /** Names the card's parts for tests: "reply", "file". */
  testId: string;
  stage: CardStage | null;
  /** The ⋯ menu at the head's right end (e.g. Word export with comments); omitted when none applies. */
  more?: ReactNode;
  rows: readonly { row: CheckRow; places: readonly number[] }[];
  /** A workbook's formulas that need a look, counted with its cells; `children` lists them. */
  formulasToLook?: number;
  /** Use neutral item counts rather than "sentences" (for workbooks in Chinese, #4853). */
  neutralCount?: boolean;
  /** Goes to the row's next sentence; none: the rows only count. */
  onRow: ((row: CheckRow, places: readonly number[]) => void) | null;
  /** Whether a row has somewhere to go; by default, any place. */
  canGo?: (places: readonly number[], row: CheckRow) => boolean;
  problem: CardProblem | CardNeedsAi | null;
  /** Where the every-result switch is kept; null: no switch. */
  everyResult: Y.Doc | string | null;
  /** Check again; null while a check runs, or a problem holds the next step. */
  onAgain: (() => void) | null;
  /** What the check lists below its rows. */
  children?: ReactNode;
}) {
  const t = useT();
  const language = useLanguage();
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  const rows =
    formulasToLook > 0 && !counted.some(({ row }) => row === "look")
      ? [{ row: "look" as const, places: [] }, ...counted]
      : counted;
  return (
    <>
      <CheckCardTitle stage={stage} more={more} />
      {problem &&
        ("needsAi" in problem ? (
          <ConnectAiLine
            testId={`${testId}-check-problem`}
            onLeave={problem.onLeave}
            also={{ label: t("checks.close"), onClick: problem.onClose }}
          />
        ) : (
          <ProblemLine
            testId={`${testId}-check-problem`}
            className="mind-health-line"
            before={problem.before}
            action={problem.action}
            also={{ label: t("checks.close"), onClick: problem.onClose }}
          >
            {problem.text}
          </ProblemLine>
        ))}
      {rows.length > 0 && (
        <div className="check-rows" data-testid={`${testId}-check-rows`}>
          {rows.map(({ row, places }) => {
            const count = places.length + (row === "look" ? formulasToLook : 0);
            const table = neutralCount ? ITEM_ROW_WORDS : ROW_WORDS;
            const words = t(count === 1 ? `${table[row]}.one` : table[row], {
              count: format(count),
            });
            return (
              <button
                key={row}
                type="button"
                data-testid={`${testId}-health-${row}`}
                data-count={count}
                disabled={onRow === null || !canGo(places, row)}
                className="check-row"
                onClick={() => onRow?.(row, places)}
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
      {children}
      {everyResult !== null && (
        <EveryResultSwitch source={everyResult} testId={`${testId}-every-result`} />
      )}
      {onAgain && (
        <div className="check-card-foot">
          <button
            type="button"
            data-testid={`${testId}-check-again`}
            className="check-card-again"
            onClick={onAgain}
          >
            {t("claim.checkAgain")}
          </button>
        </div>
      )}
    </>
  );
}
