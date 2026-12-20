/**
 * Per-connection workbook sheet delivery and unchanged-sheet reuse tracker (#3974, #4339).
 */
import type { SheetDeliveryStore } from "../answers/checks/judgedOutside";
import {
  buildSheetFramingPlan,
  flattenFramingSheets,
  orderFramingSheets,
  type SheetFramingInput,
  type SheetFramingPlan,
  type SheetLineEntry,
  sheetEntryKeys,
  sheetNameOfCellRef,
} from "./sheetParts";

export interface InheritedSheetDelivery {
  readonly sheetsKey: string;
  readonly framingSheets: readonly string[];
  readonly plan?: SheetFramingPlan;
  readonly requiredEnd: number;
  readonly totalEntries: number;
}

export function prioritySheetsFor(items: readonly { cell?: string }[]): string[] {
  const names: string[] = [];
  for (const item of items) {
    const name = sheetNameOfCellRef(item.cell);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function createWorkbookSheetTracker(sheetDelivery: SheetDeliveryStore, connection: string) {
  /** The workbook `sheets` text this connection last received, so unchanged sheets aren't resent. */
  let lastSheetsKey: string | null = null;
  /** Framing entry keys already delivered to this connection under `lastSheetsKey` (#3974). */
  let deliveredEntryKeys = new Set<string>();

  const recordDeliveredEntries = (
    sheetsKey: string,
    entries: readonly SheetLineEntry[],
    start: number,
    end: number,
  ) => {
    if (sheetsKey === "") return;
    if (sheetsKey !== lastSheetsKey) {
      lastSheetsKey = sheetsKey;
      deliveredEntryKeys = new Set();
    }
    const keys = sheetEntryKeys(entries);
    for (let i = Math.max(0, start); i < Math.min(end, keys.length); i++) {
      const key = keys[i];
      if (key !== undefined) deliveredEntryKeys.add(key);
    }
  };

  const recordContinuation = (
    sheetsKey: string,
    entries: readonly SheetLineEntry[],
    start: number,
    end: number,
  ) => {
    if (sheetsKey !== "" && sheetsKey === lastSheetsKey) {
      recordDeliveredEntries(sheetsKey, entries, start, end);
    }
  };

  const recordDelivery = (
    mindId: string,
    task: string,
    pairingId: string,
    framingSheets: readonly string[],
    plan: SheetFramingPlan | undefined,
    totalEntries: number,
    deliveredEnd: number,
    usedFraming: boolean,
    sheetsKey = "",
  ) => {
    const requiredEnd = plan ? plan.autoEnd : totalEntries;
    const covered: [number, number][] = deliveredEnd > 0 ? [[0, deliveredEnd]] : [];
    const entries = plan ? plan.entries : flattenFramingSheets(framingSheets);
    if (sheetsKey !== "") {
      recordDeliveredEntries(sheetsKey, entries, 0, usedFraming ? deliveredEnd : entries.length);
    }
    sheetDelivery.record({
      mindId,
      task,
      connection,
      pairingId,
      framingSheets,
      plan,
      sheetsKey,
      requiredEnd,
      totalEntries,
      covered,
      stale: false,
    });
  };

  const recordInherited = (
    mindId: string,
    task: string,
    pairingId: string,
    inherited: InheritedSheetDelivery,
  ) => {
    sheetDelivery.record({
      mindId,
      task,
      connection,
      pairingId,
      framingSheets: inherited.framingSheets,
      plan: inherited.plan,
      sheetsKey: inherited.sheetsKey,
      requiredEnd: inherited.requiredEnd,
      totalEntries: inherited.totalEntries,
      covered: inherited.requiredEnd > 0 ? [[0, inherited.requiredEnd]] : [],
      stale: false,
    });
  };

  const buildRequiredForOf = (
    sheets: readonly string[] | undefined,
    framingSheets: readonly string[] | undefined,
    sheetFraming: readonly SheetFramingInput[] | undefined,
  ) => {
    const buildRequiredFor = (sentencesToCheck: readonly { cell?: string }[]) => {
      if (!sheets || sheets.length === 0) return null;
      const priorities = prioritySheetsFor(sentencesToCheck);
      const orderedFraming = orderFramingSheets(framingSheets ?? sheets, priorities);
      if (sheetFraming && sheetFraming.length > 0) {
        const plan = buildSheetFramingPlan(sheetFraming, priorities);
        return {
          framingSheets: orderedFraming,
          plan,
          required: plan.entries.slice(0, plan.autoEnd),
          requiredEnd: plan.autoEnd,
          totalEntries: plan.entries.length,
        };
      }
      const entries = flattenFramingSheets(orderedFraming);
      return {
        framingSheets: orderedFraming,
        plan: undefined,
        required: entries,
        requiredEnd: entries.length,
        totalEntries: entries.length,
      };
    };
    const sheetsKey = sheets && sheets.length > 0 ? JSON.stringify(sheets) : null;
    const isCoveredUnderLastKey = (sentencesToCheck: readonly { cell?: string }[]): boolean => {
      if (sheetsKey === null || sheetsKey !== lastSheetsKey) return false;
      const req = buildRequiredFor(sentencesToCheck);
      if (!req || req.required.length === 0) return true;
      return sheetEntryKeys(req.required).every((key) => deliveredEntryKeys.has(key));
    };
    return { sheetsKey, buildRequiredFor, isCoveredUnderLastKey };
  };

  return {
    recordContinuation,
    recordDelivery,
    recordInherited,
    buildRequiredForOf,
  };
}
