import type { CoreAdapters } from "../../adapters";
import type { createChecks } from "./index";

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

/** Bridges outside-check task operations and page-cap adapter overrides into `createAgentAccess` (#4232, #4036). */
export function outsideCheckAccess(
  checks: OutsideChecks,
  adapters: Pick<
    CoreAdapters,
    "workbookCellPageCap" | "checkFirstDraw" | "checkFirstDrawFirstSessionOnly"
  >,
) {
  return {
    checkTask: (...args: Parameters<OutsideChecks["checkTaskOutside"]>) =>
      checks.checkTaskOutside(...args),
    checkSheets: (...args: Parameters<OutsideChecks["checkSheetsOutside"]>) =>
      checks.checkSheetsOutside(...args),
    sheetDelivery: checks.sheetDeliveryOutside,
    landJudged: (...args: Parameters<OutsideChecks["landJudgedOutside"]>) =>
      checks.landJudgedOutside(...args),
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
