/**
 * Renderer behaviour for earlier check Notes and non-mark file kinds (#4170):
 * - FileCheckMenu exports an earlier check Note with `checkComments: true`, leaves the User's
 *   default export format unchanged, and disables the Note "Change" toggle;
 * - `pressCheck` on an earlier check Note routes app failures/problems into `useChecks.problems`
 *   so `MindBadge` / `NoteHealth` shows them;
 * - `FileCheckButton` passes `listKind="file"` for `.md`, `.txt`, `.html`, `.rtf` and `.csv`.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CheckItemStart, Document, ExportMindOptions } from "../../src/core/api";

const mocks = vi.hoisted(() => ({
  saveMindExport: vi.fn(async (_mindId: string, _options: ExportMindOptions) => ({
    status: "cancelled" as const,
  })),
  updateSettings: vi.fn(async () => undefined),
  checkItem: vi.fn(
    async (): Promise<CheckItemStart> => ({
      kind: "app",
      targetId: "note-1",
      result: { kind: "no-documents", folderId: null },
    }),
  ),
  itemCheckProps: [] as { listKind: string | null }[],
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    saveMindExport: mocks.saveMindExport,
    previewMindExport: vi.fn(),
    checkItem: mocks.checkItem,
    stopItemCheck: vi.fn(),
    cancelCheck: vi.fn(),
    on: () => () => undefined,
  },
  files: { openSavedFile: vi.fn(), showSavedFile: vi.fn() },
}));

vi.mock("../../src/renderer/src/i18n", () => ({
  useLanguage: () => "en",
  useT: () => (key: string) => key,
  translateNow: (key: string) => key,
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: Object.assign(
    (selector: (s: unknown) => unknown) =>
      selector({
        status: { kind: "ready" },
        settings: {
          user: {
            exportOptions: {
              format: "pdf",
              docx: {
                includeQuestions: false,
                trackChanges: true,
                markAiText: null,
                commentFailedChecks: true,
              },
              pdf: { includeQuestions: false },
              html: { includeQuestions: false },
              markdown: { includeQuestions: false },
              "share-page": { includeQuestions: false, citationCards: true, checkedLine: false },
            },
          },
        },
        minds: [],
        updateSettings: mocks.updateSettings,
        reportError: vi.fn(),
      }),
    {
      getState: () => ({
        status: { kind: "ready" },
        settings: {
          user: {
            exportOptions: {
              format: "pdf",
              docx: {
                includeQuestions: false,
                trackChanges: true,
                markAiText: null,
                commentFailedChecks: true,
              },
              pdf: { includeQuestions: false },
              html: { includeQuestions: false },
              markdown: { includeQuestions: false },
              "share-page": { includeQuestions: false, citationCards: true, checkedLine: false },
            },
          },
        },
        minds: [],
        updateSettings: mocks.updateSettings,
        reportError: vi.fn(),
        openDocument: vi.fn(),
      }),
      subscribe: () => () => undefined,
    },
  ),
}));

vi.mock("../../src/renderer/src/fileCheck", () => ({
  useFileCheck: () => null,
}));

vi.mock("../../src/renderer/src/viewer/checkEditor", () => ({
  useDocumentFolder: () => null,
}));

vi.mock("../../src/renderer/src/viewer/ItemCheckButton", () => ({
  ItemCheckButton: (props: { listKind: string | null }) => {
    mocks.itemCheckProps.push({ listKind: props.listKind });
    return null;
  },
}));

describe("earlier check Notes and non-mark file check UI (#4170)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    mocks.saveMindExport.mockClear();
    mocks.updateSettings.mockClear();
    mocks.checkItem.mockClear();
    mocks.itemCheckProps.length = 0;
    const dom = new DOMParser().parseFromString(
      "<!doctype html><html><body></body></html>",
      "text/html",
    );
    const win = dom.defaultView as unknown as typeof globalThis;
    Object.assign(globalThis, {
      window: win,
      document: dom,
      HTMLElement: win.HTMLElement,
      Node: win.Node,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(() => root?.unmount());
      root = null;
    }
    container = null;
  });

  // protects=exporting an earlier Word check Note from the result card menu always passes checkComments: true, leaves the User's default export format untouched, and hides Change (#4170); fails_when=checkComments is omitted, default format is overwritten to docx, or Change stays enabled
  test("checked Word export of an earlier Note passes checkComments: true and keeps saved default format", async () => {
    const { canChangeExport, exportMind } = await import("../../src/renderer/src/exports");
    await exportMind("earlier-note-uuid", "docx", undefined, "checked");

    expect(mocks.saveMindExport).toHaveBeenCalledWith("earlier-note-uuid", {
      format: "docx",
      commentFailedChecks: true,
      checkComments: true,
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    expect(canChangeExport("docx", "earlier-note-uuid")).toBe(false);
  });

  // protects=pressCheck on an earlier check Note writes non-null app failures into useChecks.problems so NoteHealth shows them instead of leaving them unread in useItemChecks.outcomes (#4170); fails_when=problem stays in useItemChecks.outcomes or useChecks.problems is empty
  test("pressCheck routes an earlier check Note's problem into useChecks.problems", async () => {
    const { useChecks } = await import("../../src/renderer/src/checks");
    const { pressCheck, useItemChecks } = await import("../../src/renderer/src/itemCheck");

    await pressCheck({ kind: "note", mindId: "earlier-note-uuid" });

    expect(useChecks.getState().problems["earlier-note-uuid"]).toMatchObject({
      kind: "no-documents",
      folderId: null,
    });
    expect(useItemChecks.getState().outcomes["earlier-note-uuid"]).toBeUndefined();
  });

  // protects=the card of every kind of file lists the places that need a look, a PDF's and a web page's too, whose text also has marks (#4170, #5040); fails_when=a kind gets no list or another kind's
  test("the check card of every kind of file has a list of its places", async () => {
    const { FileCheckButton } = await import("../../src/renderer/src/viewer/FileCheckButton");
    const docOf = (kind: Document["kind"]) =>
      ({
        id: `doc-${kind}`,
        name: `Sample.${kind}`,
        kind,
        status: "ready",
        contentHash: "hash-1",
      }) as Document;

    for (const kind of ["markdown", "text", "html", "rtf", "csv"] as const) {
      mocks.itemCheckProps.length = 0;
      await act(() =>
        root?.render(createElement(FileCheckButton, { document: docOf(kind), contentHash: null })),
      );
      expect(mocks.itemCheckProps.at(-1)?.listKind).toBe("file");
    }

    for (const [kind, expected] of [
      ["pdf", "pdf"],
      ["docx", "word"],
      ["web", "web"],
      ["pptx", "deck"],
      ["xlsx", "workbook"],
    ] as const) {
      mocks.itemCheckProps.length = 0;
      await act(() =>
        root?.render(createElement(FileCheckButton, { document: docOf(kind), contentHash: null })),
      );
      expect(mocks.itemCheckProps.at(-1)?.listKind).toBe(expected);
    }
  });
});
