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
import { buttonStyle } from "../components/ui";
import { useLanguage, useT } from "../i18n";
import { checkAgainWords } from "../notCheckedWords";
import { ConnectAiLine } from "./ConnectAiLine";
import { Counted } from "./Counted";
import { type CardStage, cardHeadWords, onlyEdited } from "./checkCardStage";
import { EveryResultSwitch } from "./EveryResultSwitch";
import type { CheckRow } from "./healthCounts";

export const ROW_WORDS = {
  look: "checks.row.look",
  supported: "checks.row.supported",
  ownNotes: "checks.row.ownNotes",
  notYetCited: "checks.row.canBeCited",
  worksOut: "checks.row.worksOut",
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
  worksOut: "checks.row.item.worksOut",
  ownViews: "checks.row.item.ownViews",
  checking: "checks.row.item.checking",
  toCheck: "checks.row.item.notChecked",
  cantCheck: "checks.row.item.cantCheck",
} as const satisfies Record<CheckRow, MessageKey>;

/** The not-checked row's words where every result in it is out of date. */
export const OUTDATED_WORDS = {
  "checks.row.notChecked": "checks.row.outdated",
  "checks.row.item.notChecked": "checks.row.item.outdated",
} as const satisfies Partial<Record<MessageKey, MessageKey>>;

export function RowMark({ row, outdated = false }: { row: CheckRow; outdated?: boolean }) {
  switch (row) {
    case "look":
      return <ClaimMarkIcon state="unsupported" className="mind-health-icon" />;
    case "supported":
      return <ClaimMarkIcon state="supported" className="mind-health-icon" />;
    case "ownNotes":
      return <ClaimMarkIcon state="supported" ownNoteOnly className="mind-health-icon" />;
    case "notYetCited":
      return <NotYetCitedIcon className="mind-health-icon mind-health-icon--wide" />;
    case "worksOut":
      return <ClaimMarkIcon state="works-out" className="mind-health-icon" />;
    case "ownViews":
      return <ClaimMarkIcon state="own-view" className="mind-health-icon" />;
    case "checking":
      return <ClaimMarkIcon state="checking" className="mind-health-icon" />;
    case "toCheck":
      return (
        <ClaimMarkIcon
          state={outdated ? "needs-recheck" : "not-checked"}
          className="mind-health-icon"
        />
      );
    case "cantCheck":
      return <ClaimMarkIcon state="not-checked" className="mind-health-icon" />;
  }
}

/** The mark beside the head's words; none beside Check done, whose rows carry their own. */
export function CardHeadMark({ stage }: { stage: CardStage }) {
  switch (stage.kind) {
    case "checking":
      return <span className="check-card-head-dot" />;
    case "clean":
      return <ClaimMarkIcon state="supported" />;
    case "not-checked":
      return <ClaimMarkIcon state="not-checked" />;
    case "partly-checked":
      return onlyEdited(stage) ? null : <ClaimMarkIcon state="not-checked" />;
    case "done":
      return null;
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
        <CardHeadMark stage={stage} />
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
  /** The program's own sentence, on a line of its own (#4995). */
  said?: string;
  before?: ProblemAction;
  /** None where nothing here helps. */
  action?: ProblemAction;
  /** Another program to check with (`CheckWithOther`). */
  other?: ReactNode;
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
  silent = null,
  everyResult,
  outdated = false,
  again = 0,
  rest = false,
  onAgain,
  actions,
  afterActions,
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
  /** That nothing comes from the program checking it (#4995). */
  silent?: string | null | undefined;
  /** Where the every-result switch is kept; null: no switch. */
  everyResult: Y.Doc | string | null;
  /** Whether the not-checked row counts only results out of date (`allOutdated`). */
  outdated?: boolean;
  /** How many Check again asks about; 0, all of them. */
  again?: number;
  /** Whether sentences are still unchecked, which that press asks about alone: the card's main button. */
  rest?: boolean;
  /** Check again; null while a check runs, or a problem holds the next step. */
  onAgain: (() => void) | null;
  /** Card action buttons, rendered under the every-result switch with `againButton` last (or first when `rest`). */
  actions?: (againButton: ReactNode, restLeads: boolean) => ReactNode;
  /** Quiet footer lines below the action buttons (e.g. References). */
  afterActions?: ReactNode;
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
      {silent && (
        <p role="status" data-testid={`${testId}-check-silent`} className="mind-health-line">
          {silent}
        </p>
      )}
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
            other={problem.other}
            also={{ label: t("checks.close"), onClick: problem.onClose }}
            {...(problem.said !== undefined && {
              disclosure: { panel: <p data-testid={`${testId}-check-said`}>{problem.said}</p> },
            })}
          >
            {problem.text}
          </ProblemLine>
        ))}
      {rows.length > 0 && (
        <div className="check-rows" data-testid={`${testId}-check-rows`}>
          {rows.map(({ row, places }) => {
            const count = places.length + (row === "look" ? formulasToLook : 0);
            const table = neutralCount ? ITEM_ROW_WORDS : ROW_WORDS;
            const key = row === "toCheck" && outdated ? OUTDATED_WORDS[table[row]] : table[row];
            const words = t(count === 1 ? `${key}.one` : key, {
              count: format(count),
            });
            return (
              <button
                key={row}
                type="button"
                data-testid={`${testId}-health-${row}`}
                data-count={count}
                data-part={row}
                disabled={onRow === null || !canGo(places, row)}
                className="check-row"
                onClick={() => onRow?.(row, places)}
              >
                <span className="check-row-mark">
                  <RowMark row={row} outdated={outdated} />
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
      {(() => {
        const againButton = onAgain ? (
          <button
            type="button"
            data-testid={`${testId}-check-again`}
            className={rest ? buttonStyle("primary", "sm") : "check-card-again"}
            onClick={onAgain}
          >
            {rest
              ? t("steps.check.checkTheRest")
              : stage?.kind === "not-checked"
                ? t("claim.checkNow")
                : checkAgainWords(again, t, language, neutralCount)}
          </button>
        ) : null;
        if (actions) return actions(againButton, rest);
        return againButton ? <div className="check-card-actions">{againButton}</div> : null;
      })()}
      {afterActions}
    </>
  );
}
