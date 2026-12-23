import type { CoreAdapters } from "../../adapters";
import type { CheckedVersion } from "../../api";
import type { createChecks } from "./index";
import { createSearchedTranscripts } from "./searchedTranscripts";

type OutsideChecks = Pick<
  ReturnType<typeof createChecks>,
  | "checkTaskOutside"
  | "checkSheetsOutside"
  | "sheetDeliveryOutside"
  | "landJudgedOutside"
  | "finalizeUnkeptOutside"
  | "clearOutsideRun"
  | "giveBackOutside"
  | "trimOutside"
  | "keepTaskOnlyOutside"
  | "onlyCheckOutside"
  | "markTooLongOutside"
>;

/**
 * Bridges outside-check task operations and page-cap adapter overrides into `createAgentAccess` (#4232, #4036).
 * `transcriptsOf`: a Note's own Transcripts as they are now.
 */
export function outsideCheckAccess(
  checks: OutsideChecks,
  adapters: Pick<
    CoreAdapters,
    "workbookCellPageCap" | "checkFirstDraw" | "checkFirstDrawFirstSessionOnly"
  >,
  transcriptsOf: (mindId: string) => CheckedVersion[],
) {
  const transcripts = createSearchedTranscripts(transcriptsOf);
  return {
    checkTask: (...args: Parameters<OutsideChecks["checkTaskOutside"]>) =>
      checks.checkTaskOutside(...args),
    checkSheets: (...args: Parameters<OutsideChecks["checkSheetsOutside"]>) =>
      checks.checkSheetsOutside(...args),
    sheetDelivery: checks.sheetDeliveryOutside,
    passagesGiven: transcripts.searched,
    landJudged: (...args: Parameters<OutsideChecks["landJudgedOutside"]>) => {
      const [mindId, documentIds, agent, task, judged, ...rest] = args;
      const withSearched = transcripts.withSearched(mindId, task, judged);
      return checks.landJudgedOutside(mindId, documentIds, agent, task, withSearched, ...rest);
    },
    finalizeUnkept: (...args: Parameters<OutsideChecks["finalizeUnkeptOutside"]>) =>
      checks.finalizeUnkeptOutside(...args),
    clearOutsideRun: (...args: Parameters<OutsideChecks["clearOutsideRun"]>) =>
      checks.clearOutsideRun(...args),
    giveBack: (...args: Parameters<OutsideChecks["giveBackOutside"]>) =>
      checks.giveBackOutside(...args),
    trim: (...args: Parameters<OutsideChecks["trimOutside"]>) => checks.trimOutside(...args),
    keepTaskOnly: (...args: Parameters<OutsideChecks["keepTaskOnlyOutside"]>) =>
      checks.keepTaskOnlyOutside(...args),
    onlyCheck: checks.onlyCheckOutside,
    markTooLong: (...args: Parameters<OutsideChecks["markTooLongOutside"]>) =>
      checks.markTooLongOutside(...args),
    workbookCellPageCap: adapters.workbookCellPageCap,
    checkFirstDraw: adapters.checkFirstDraw,
    checkFirstDrawFirstSessionOnly: adapters.checkFirstDrawFirstSessionOnly,
  };
}
