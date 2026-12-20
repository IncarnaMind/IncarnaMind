import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  exportCheckRecord,
  exportComparison,
  exportComparisonCsv,
  exportFigureSchedule,
  exportMind,
  useExports,
} from "../../src/renderer/src/exports";
import { savedFileFailure } from "../../src/renderer/src/outputFiles";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const nextOutcome = vi.hoisted(() => ({
  saveMindExport: async (): Promise<unknown> => {
    throw new Error("unexpected");
  },
  saveCheckRecord: async (): Promise<unknown> => {
    throw new Error("unexpected");
  },
  saveComparisonExport: async (): Promise<unknown> => {
    throw new Error("unexpected");
  },
  saveComparisonCsvExport: async (): Promise<unknown> => {
    throw new Error("unexpected");
  },
  saveFigureScheduleExport: async (): Promise<unknown> => {
    throw new Error("unexpected");
  },
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    saveMindExport: () => nextOutcome.saveMindExport(),
    saveCheckRecord: () => nextOutcome.saveCheckRecord(),
    saveComparisonExport: () => nextOutcome.saveComparisonExport(),
    saveComparisonCsvExport: () => nextOutcome.saveComparisonCsvExport(),
    saveFigureScheduleExport: () => nextOutcome.saveFigureScheduleExport(),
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

const ipc = (method: string, text: string) =>
  new Error(`Error invoking remote method '${method}': Error: ${text}`);

const english = (key: MessageKey, params?: MessageParams) => translate("en", key, params);

describe("export and saved-file failure reasons", () => {
  beforeEach(() => {
    useExports.setState({ result: null });
  });

  test("every export path stores the short save reason for a system failure", async () => {
    const gone = ipc(
      "core:saveMindExport",
      "ENOENT: no such file or directory, open '/gone/Tides.pdf'",
    );
    const readOnly = ipc("core:saveMindExport", "EACCES: permission denied, open '/ro/Tides.docx'");

    nextOutcome.saveMindExport = async () => {
      throw gone;
    };
    await exportMind("mind-1", "pdf");
    expect(useExports.getState().result).toEqual({
      mindId: "mind-1",
      state: "failed",
      format: "pdf",
      message: "the folder isn’t there any more",
    });

    nextOutcome.saveCheckRecord = async () => {
      throw readOnly;
    };
    await exportCheckRecord("mind-1");
    expect(useExports.getState().result).toEqual({
      mindId: "mind-1",
      state: "failed",
      format: "check-record",
      message: "the folder is read-only",
    });

    nextOutcome.saveComparisonExport = async () => {
      throw readOnly;
    };
    await exportComparison("mind-1", "table-1");
    expect(useExports.getState().result).toMatchObject({
      state: "failed",
      message: "the folder is read-only",
    });

    nextOutcome.saveComparisonCsvExport = async () => {
      throw gone;
    };
    await exportComparisonCsv("mind-1", "table-1");
    expect(useExports.getState().result).toMatchObject({
      state: "failed",
      message: "the folder isn’t there any more",
    });

    nextOutcome.saveFigureScheduleExport = async () => {
      throw readOnly;
    };
    await exportFigureSchedule("mind-1");
    expect(useExports.getState().result).toMatchObject({
      state: "failed",
      message: "the folder is read-only",
    });
  });

  test("partial check-record failures keep the short save reason", async () => {
    nextOutcome.saveCheckRecord = async () => ({
      status: "saved",
      file: {
        path: "/tmp/Exports/Tides.pdf",
        name: "Tides.pdf",
        folder: "/tmp/Exports",
        inDefaultFolder: true,
        defaulted: false,
      },
      withCsv: false,
      failures: [
        {
          format: "csv",
          message: "EBUSY: resource busy or locked, open '/Exports/Tides.csv'",
          wording: null,
        },
      ],
    });
    await exportCheckRecord("mind-1");
    const result = useExports.getState().result;
    expect(result?.state).toBe("saved");
    if (result?.state === "saved") {
      expect(result.failures).toEqual([
        {
          format: "csv",
          reason: "“Tides.csv” is open in another program, so close it and try again",
        },
      ]);
    }
  });

  test("savedFileFailure uses the short save reason instead of the system sentence", () => {
    const gone = ipc(
      "files:openSavedFile",
      "ENOENT: no such file or directory, open '/gone/Tides.pdf'",
    );
    expect(savedFileFailure(gone, "export.failed.open", english)).toBe(
      "Couldn’t open it: the folder isn’t there any more",
    );
    const readOnly = ipc("files:showSavedFile", "EACCES: permission denied, open '/ro/Tides.pdf'");
    expect(savedFileFailure(readOnly, "export.failed.show", english)).toBe(
      "Couldn’t show it: the folder is read-only",
    );
  });
});
