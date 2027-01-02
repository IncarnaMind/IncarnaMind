import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Mind, MindExportPreview } from "../../src/core/api";
import { type ExportResult, useExports } from "../../src/renderer/src/exports";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const state = vi.hoisted(() => ({
  language: "en" as "en" | "zh-CN",
  format: "docx" as "docx" | "pdf",
  topModal: null as HTMLDialogElement | null,
  preview: {
    fileName: "Memo.docx",
    pictures: [],
    citations: 0,
    citedDocuments: 0,
    numbered: true,
    unverifiedCitations: 0,
    questions: 0,
    hiddenColumns: 0,
    fromWord: true,
    theirChanges: 0,
    citationPlace: null,
    markAiText: true,
    othersFile: false,
    othersComments: false,
    myComments: 0,
    myCommentsOptional: 0,
    myCommentsLeftOut: 0,
    myCommentsIncluded: false,
    fromSomeoneElse: true,
    fileComments: 0,
  } as MindExportPreview,
}));

vi.mock("../../src/renderer/src/i18n", () => ({
  useLanguage: () => state.language,
  useT: () => (key: MessageKey, params?: MessageParams) => translate(state.language, key, params),
  translateNow: (key: MessageKey, params?: MessageParams) => translate(state.language, key, params),
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    previewMindExport: async () => state.preview,
    getExportMarks: async () => ({ pageNumbers: false, watermark: "none", watermarkText: "" }),
    getOutputSettings: async () => ({ location: null, defaultLocation: "/tmp/Exports" }),
    on: () => () => undefined,
  },
  files: {
    openSavedFile: async () => undefined,
    showSavedFile: async () => undefined,
  },
}));

vi.mock("../../src/renderer/src/commands/keymap", () => ({
  shortcutLabel: () => "⇧⌘E",
}));

const exportOptions = () => ({
  format: state.format,
  docx: {
    includeQuestions: false,
    trackChanges: true,
    markAiText: "mark" as const,
    commentFailedChecks: true,
  },
  pdf: { includeQuestions: false },
  html: { includeQuestions: false },
  markdown: { includeQuestions: false },
  citationPlace: "footnotes" as const,
});

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: Object.assign(
    (
      selector: (store: {
        minds: Mind[];
        settings: { author: string; user: { exportOptions: ReturnType<typeof exportOptions> } };
      }) => unknown,
    ) =>
      selector({
        minds: [],
        settings: { author: "Priya Raman", user: { exportOptions: exportOptions() } },
      }),
    {
      getState: () => ({
        minds: [],
        settings: {
          language: state.language,
          author: "Priya Raman",
          user: { exportOptions: exportOptions() },
        },
        reportError: () => undefined,
        openSettings: () => undefined,
        updateSettings: async () => undefined,
      }),
      subscribe: () => () => undefined,
    },
  ),
}));

vi.mock("../../src/renderer/src/citationStylePicker", () => ({
  useCitationStylePicker: () => () => undefined,
  useStyleLabel: () => "Numbered",
}));

vi.mock("../../src/renderer/src/home", () => ({
  useMindNoteStates: () => new Map(),
  ownMindsOf: () => [],
}));

vi.mock("../../src/renderer/src/motion", () => ({
  enter: () => undefined,
}));

vi.mock("../../src/renderer/src/useHeld", () => ({
  useHeld: () => false,
}));

vi.mock("../../src/renderer/src/components/useScrollFade", () => ({
  useScrollFade: () => undefined,
}));

vi.mock("../../src/renderer/src/components/useModal", () => ({
  useModal: () => undefined,
  useTopModal: () => state.topModal,
}));

vi.mock("../../src/renderer/src/escapeDismiss", () => ({
  useDismissOnEscape: () => undefined,
}));

const MIND: Mind = {
  id: "mind-1",
  title: "Memo",
  autoTitle: "",
  kind: "note",
  folderId: null,
  createdAt: "2026-10-02T09:00:00Z",
  updatedAt: "2026-10-02T09:00:00Z",
};

const BASE_SAVED: Extract<ExportResult, { state: "saved" }> = {
  mindId: MIND.id,
  state: "saved",
  format: "docx",
  path: "/tmp/Exports/Memo.docx",
  name: "Memo.docx",
  withCsv: false,
  failures: [],
  folder: "Exports",
  inDefaultFolder: true,
  at: Date.now(),
  unverified: 0,
  hiddenColumns: 0,
  othersFile: false,
  changedFile: null,
  checks: {
    contradicted: 0,
    notFound: 0,
    unsupported: 0,
    needsRecheck: 0,
    commented: false,
    comments: 0,
  },
  tracked: 0,
  editsTracked: false,
  kept: [],
  notKept: [],
  needsDetails: [],
  sentKept: true,
  defaulted: false,
  citations: 0,
  citedDocuments: 0,
  footnotes: 0,
  numbered: false,
  citationPlace: null,
  markAiText: true,
  myComments: 0,
  myCommentsLeftOut: 0,
  fileComments: 0,
};

let root: Root | null = null;
let container: HTMLElement;
let ExportDialog: ComponentType<{ mind: Mind | null; onClose(): void }>;
let ExportResultLine: ComponentType<{ mindId: string }>;

beforeEach(async () => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const globals: Record<string, unknown> = {
    document,
    window,
    navigator: { platform: "MacIntel" },
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
  state.language = "en";
  state.format = "docx";
  state.preview = {
    ...state.preview,
    myComments: 0,
    myCommentsOptional: 0,
    fileComments: 0,
  };
  useExports.setState({ result: null });
  const dialogPath = "../../src/renderer/src/components/ExportDialog.tsx";
  const resultPath = "../../src/renderer/src/components/ExportResultLine.tsx";
  ExportDialog = (await import(dialogPath)).ExportDialog;
  ExportResultLine = (await import(resultPath)).ExportResultLine;
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  useExports.setState({ result: null });
  vi.unstubAllGlobals();
});

async function renderDialog(mind: Mind | null): Promise<void> {
  await act(async () => {
    root?.render(createElement(ExportDialog, { mind, onClose: () => {} }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Export dialog disclosure for original Word file comments (#3821)", () => {
  test("shows the disclosure under Include my comments when both file and user comments exist, in EN and zh-CN", async () => {
    state.preview = {
      ...state.preview,
      myComments: 1,
      myCommentsOptional: 1,
      fileComments: 2,
    };
    await renderDialog(MIND);

    const toggle = container.querySelector('[data-testid="export-include-my-comments"]');
    const note = container.querySelector('[data-testid="export-file-comments"]');
    expect(toggle).not.toBeNull();
    expect(note?.textContent).toBe("2 comments from the Word file stay in the exported file.");

    state.language = "zh-CN";
    await renderDialog(null);
    await renderDialog(MIND);
    expect(container.querySelector('[data-testid="export-file-comments"]')?.textContent).toBe(
      "原 Word 文件中的 2 条批注会保留在导出文件中。",
    );
  });

  test("still shows the disclosure in Word options when the User added no comments of their own", async () => {
    state.preview = {
      ...state.preview,
      myComments: 0,
      myCommentsOptional: 0,
      fileComments: 1,
    };
    await renderDialog(MIND);

    expect(container.querySelector('[data-testid="export-include-my-comments"]')).toBeNull();
    expect(container.querySelector('[data-testid="export-file-comments"]')?.textContent).toBe(
      "1 comment from the Word file stays in the exported file.",
    );
  });

  test("omits the disclosure when fileComments is zero or the chosen format is not Word", async () => {
    state.preview = { ...state.preview, myComments: 1, myCommentsOptional: 1, fileComments: 0 };
    await renderDialog(MIND);
    expect(container.querySelector('[data-testid="export-file-comments"]')).toBeNull();

    state.format = "pdf";
    state.preview = { ...state.preview, fileComments: 2 };
    await renderDialog(null);
    await renderDialog(MIND);
    expect(container.querySelector('[data-testid="export-file-comments"]')).toBeNull();
  });
});

describe("Saved line on the sources a file doesn't name", () => {
  test.each([
    ["en", { count: 1, folders: ["Client A"] }, "1 source not named: kept inside Client A"],
    [
      "en",
      { count: 3, folders: ["Client A", "Client B"] },
      "3 sources not named: kept inside Client A, Client B",
    ],
    ["en", { count: 1, folders: [] }, "1 source not named: kept inside its Folder"],
    ["zh-CN", { count: 1, folders: ["客户甲"] }, "有 1 个来源未写出名称：仅在“客户甲”内使用"],
    [
      "zh-CN",
      { count: 3, folders: ["客户甲", "客户乙"] },
      "有 3 个来源未写出名称：仅在“客户甲”、“客户乙”内使用",
    ],
  ] as const)("%s: %o", async (language, { count, folders }, said) => {
    state.language = language;
    await act(() => {
      useExports.setState({
        result: {
          ...BASE_SAVED,
          at: Date.now(),
          unnamedSources: { count, folders: [...folders] },
        },
      });
      root?.render(createElement(ExportResultLine, { mindId: BASE_SAVED.mindId }));
    });
    expect(container.querySelector('[data-testid="export-unnamed-sources"]')?.textContent).toBe(
      said,
    );
  });
});

describe("Saved line on corrected figures a Word file still says elsewhere", () => {
  test.each([
    [
      "en",
      { figures: ["4.2 million"], places: ["textBox", "header"] },
      "4.2 million is still in the page header and a text box. Change it in Word.",
    ],
    [
      "en",
      { figures: ["4.2 million", "7%"], places: ["title", "chart", "footer", "footnote"] },
      "4.2 million and 7% are still in the page footer, a chart, and other places. Change them in Word.",
    ],
    [
      "en",
      { figures: ["1.1", "2.2", "3.3", "4.4"], places: ["table"] },
      "4 corrected figures are still in a table inside a table. Change them in Word.",
    ],
    [
      "zh-CN",
      { figures: ["4.2亿元"], places: ["textBox", "header"] },
      "页眉和一个文本框里仍是 4.2亿元，请在 Word 中修改。",
    ],
    [
      "zh-CN",
      { figures: ["4.2亿元", "7%"], places: ["title"] },
      "文件属性的标题里仍有 4.2亿元和 7%，请在 Word 中修改。",
    ],
    [
      "en",
      { figures: ["4.2 million"], places: ["comments"] },
      "4.2 million is still in the comments in the file’s properties. Change it in Word.",
    ],
    [
      "zh-CN",
      { figures: ["4.2亿元"], places: ["keywords", "subject"] },
      "文件属性的主题和文件属性的关键词里仍是 4.2亿元，请在 Word 中修改。",
    ],
  ] as const)("%s: %o", async (language, { figures, places }, said) => {
    state.language = language;
    await act(() => {
      useExports.setState({
        result: {
          ...BASE_SAVED,
          at: Date.now() - 60_000,
          leftFigures: { figures: [...figures], places: [...places] },
        },
      });
      root?.render(createElement(ExportResultLine, { mindId: BASE_SAVED.mindId }));
    });
    expect(container.querySelector('[data-testid="export-left-figures"]')?.textContent).toBe(said);
    expect(said.length).toBeLessThanOrEqual(100);
  });
});

describe("Saved line disclosure for original Word file comments (#3821)", () => {
  test("shows kept file comments alongside left-out user comments in EN and zh-CN", async () => {
    await act(() => {
      useExports.setState({
        result: {
          ...BASE_SAVED,
          at: Date.now(),
          myComments: 1,
          myCommentsLeftOut: 1,
          fileComments: 1,
        },
      });
      root?.render(createElement(ExportResultLine, { mindId: MIND.id }));
    });
    expect(container.querySelector('[data-testid="export-my-comments"]')?.textContent).toContain(
      "Your comment was left out",
    );
    expect(container.querySelector('[data-testid="export-file-comments"]')?.textContent).toBe(
      "Kept 1 comment from the Word file",
    );

    state.language = "zh-CN";
    await act(() => {
      useExports.setState({
        result: {
          ...BASE_SAVED,
          at: Date.now(),
          myComments: 0,
          myCommentsLeftOut: 0,
          fileComments: 3,
        },
      });
      root?.render(createElement(ExportResultLine, { mindId: MIND.id }));
    });
    expect(container.querySelector('[data-testid="export-file-comments"]')?.textContent).toBe(
      "已保留原文件中的 3 条批注",
    );
  });

  // protects=#4956: the Saved line says the User's edits went in as tracked changes, in EN and zh-CN, and nothing when none did
  test("says the User's edits are tracked, only when the file holds some", async () => {
    const said = async (language: typeof state.language, editsTracked: boolean) => {
      state.language = language;
      await act(() => {
        useExports.setState({ result: { ...BASE_SAVED, at: Date.now(), editsTracked } });
        root?.render(createElement(ExportResultLine, { mindId: MIND.id }));
      });
      return container.querySelector('[data-testid="export-edits-tracked"]')?.textContent ?? null;
    };
    expect(await said("en", true)).toBe("Your edits tracked");
    expect(await said("zh-CN", true)).toBe("你的修改已显示为修订");
    expect(await said("en", false)).toBeNull();
  });

  test("omits the part when fileComments is zero or the saved format is not Word", async () => {
    await act(() => {
      useExports.setState({
        result: { ...BASE_SAVED, at: Date.now(), fileComments: 0 },
      });
      root?.render(createElement(ExportResultLine, { mindId: MIND.id }));
    });
    expect(container.querySelector('[data-testid="export-file-comments"]')).toBeNull();

    await act(() => {
      useExports.setState({
        result: { ...BASE_SAVED, at: Date.now(), format: "pdf", fileComments: 2 },
      });
      root?.render(createElement(ExportResultLine, { mindId: MIND.id }));
    });
    expect(container.querySelector('[data-testid="export-file-comments"]')).toBeNull();
  });
});

describe("An export that fails", () => {
  // protects=an export of a file another app holds offers Try again, as another folder wouldn't help, and any other failure still offers another folder; fails_when=the held file's line offers to change the output location; no_claim=the words of the core's error.
  test.each(["en", "zh-CN"] as const)("offers what helps (%s)", async (language) => {
    state.language = language;
    const failed: ExportResult = {
      mindId: MIND.id,
      state: "failed",
      format: "docx",
      message: "…",
    };
    const offered = async (result: ExportResult) => {
      await act(() => {
        useExports.setState({ result });
        root?.render(createElement(ExportResultLine, { mindId: MIND.id }));
      });
      return ["export-try-again", "export-change-location"].filter((id) =>
        container.querySelector(`[data-testid="${id}"]`),
      );
    };
    expect(await offered({ ...failed, sourceHeld: true })).toEqual(["export-try-again"]);
    expect(await offered(failed)).toEqual(["export-change-location"]);
  });
});

describe("Export dialog Include questions visibility (#4303)", () => {
  for (const language of ["en", "zh-CN"] as const) {
    test(`hides Include questions when the Note has no Question blocks, and shows it when it has one (${language})`, async () => {
      state.language = language;
      state.format = "pdf";
      state.preview = { ...state.preview, questions: 0 };
      await renderDialog(MIND);
      expect(container.querySelector('[data-testid="export-include-questions"]')).toBeNull();

      state.preview = { ...state.preview, questions: 2 };
      await renderDialog(null);
      await renderDialog(MIND);
      expect(container.querySelector('[data-testid="export-include-questions"]')).not.toBeNull();
    });
  }
});

describe("ExportResultLine behind a modal dialog", () => {
  afterEach(() => {
    state.topModal = null;
    vi.useRealTimers();
  });

  // protects=an export that finishes while a modal dialog (such as Settings) is open does not draw unreachable buttons behind the modal or expire its 10s dismiss timer unseen, and shows once the modal closes; fails_when=export-result renders while a modal is open or disappears before the modal closes
  test("waits until a modal dialog closes before showing and starting its dismiss timer", async () => {
    vi.useFakeTimers();
    state.language = "en";
    state.topModal = document.createElement("dialog") as unknown as HTMLDialogElement;

    await act(() => {
      useExports.setState({ result: { ...BASE_SAVED, at: Date.now() } });
      root?.render(createElement(ExportResultLine, { mindId: MIND.id }));
    });
    expect(container.querySelector('[data-testid="export-result"]')).toBeNull();

    await act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(useExports.getState().result).not.toBeNull();

    state.topModal = null;
    await act(() => {
      root?.render(createElement(ExportResultLine, { mindId: MIND.id }));
    });
    expect(container.querySelector('[data-testid="export-result"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="export-open"]')).not.toBeNull();
  });
});
