/**
 * A save that failed offers Change output location…; cancelling its folder picker leaves the
 * failure and its action as they were, with nothing saved and no retry (#1258), for each kind of
 * file the line saves. Choosing a folder after a cancel saves once.
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  COMPARISON_CSV,
  COMPARISON_EXCEL,
  type ExportResult,
  exportAgain,
  FIGURE_SCHEDULE_EXCEL,
  useExports,
} from "../../src/renderer/src/exports";

const saves = vi.hoisted(() => ({ count: 0 }));

const saved = () => {
  saves.count += 1;
  return {
    status: "saved",
    file: {
      path: "/tmp/Exports/Memo.docx",
      name: "Memo.docx",
      folder: "/tmp/Exports",
      inDefaultFolder: true,
      defaulted: false,
    },
  };
};

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    saveMindExport: async () => saved(),
    saveCheckRecord: async () => saved(),
    saveComparisonExport: async () => saved(),
    saveComparisonCsvExport: async () => saved(),
    saveFigureScheduleExport: async () => saved(),
    on: () => () => undefined,
  },
  files: {},
}));

vi.mock("../../src/renderer/src/store", () => {
  const store = {
    settings: null,
    minds: [],
    updateSettings: async () => undefined,
    updateGettingStarted: () => undefined,
  };
  return { useAppStore: Object.assign(() => store, { getState: () => store }) };
});

const failed = (format: ExportResult["format"]): ExportResult => ({
  mindId: "mind-1",
  format,
  state: "failed",
  message: "Couldn’t save: the folder is read-only",
  ...((format === COMPARISON_CSV || format === COMPARISON_EXCEL) && { tableId: "table-1" }),
});

describe("cancelling Change output location… keeps the failure (#1258)", () => {
  beforeEach(() => {
    saves.count = 0;
    useExports.setState({ result: null });
  });

  test.each([
    "docx",
    "check-record",
    COMPARISON_EXCEL,
    COMPARISON_CSV,
    FIGURE_SCHEDULE_EXCEL,
  ] as const)(
    "%s: the failure stays, nothing is saved, and choosing a folder then saves once",
    async (format) => {
      const failure = failed(format);
      useExports.setState({ result: failure });

      await exportAgain(failure, async () => false);
      expect(useExports.getState().result).toEqual(failure);
      expect(saves.count).toBe(0);

      await exportAgain(failure, async () => true);
      expect(useExports.getState().result?.state).toBe("saved");
      expect(saves.count).toBe(1);
    },
  );
});
