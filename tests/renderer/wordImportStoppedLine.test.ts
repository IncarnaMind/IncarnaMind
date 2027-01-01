import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { MIND_WORD_FIELD } from "../../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { startWordImport } from "../../src/shared/wordFiles";

const state = vi.hoisted(() => ({ language: "en" as "en" | "zh-CN" }));
const core = vi.hoisted(() => ({
  retryWordImport: vi.fn(async () => {}),
  removeWordImport: vi.fn(async () => {}),
}));
vi.mock("../../src/renderer/src/core", () => ({ core }));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => ({ reportError: vi.fn() }) },
}));
vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: MessageKey, params?: MessageParams) => translate(state.language, key, params),
}));
vi.mock("../../src/renderer/src/documentBeside", () => ({ openDocumentBeside: vi.fn() }));
vi.mock("../../src/renderer/src/wordImport", () => ({ useWordImport: vi.fn() }));
vi.mock("../../src/renderer/src/editor/WordAtomView", () => ({ wordAtomName: () => "field" }));

afterEach(() => vi.unstubAllGlobals());

const REPORT = {
  paragraphs: 3,
  headings: 0,
  listItems: 0,
  tables: 0,
  images: 0,
  links: 0,
  kept: {},
  changes: 0,
  comments: 0,
  sections: 1,
};

async function shown(name: string, progress: { done: number; total: number; stopped?: true }) {
  const dom = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const window = dom.defaultView;
  const document = dom as unknown as Document;
  for (const [key, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(key, value);
  const { WordImportProgress } = await import("../../src/renderer/src/editor/WordOrigin");
  const doc = new Y.Doc();
  const file = { name, sha256: "a", size: 1, part: "word/document.xml" };
  startWordImport(doc, file, "own", REPORT, progress.total);
  doc.getMap(MIND_WORD_FIELD).set("import", progress);
  const place = document.createElement("div");
  document.body.appendChild(place);
  const root = createRoot(place);
  await act(async () => root.render(createElement(WordImportProgress, { mindId: "note", doc })));
  return {
    text: () => place.textContent,
    buttons: () => [...place.querySelectorAll("button")].map((each) => each.textContent),
    press: (testId: string) =>
      act(async () => {
        place
          .querySelector(`[data-testid="${testId}"]`)
          ?.dispatchEvent(new window.Event("click", { bubbles: true }));
      }),
    goesOn: () =>
      act(async () => {
        doc.getMap(MIND_WORD_FIELD).set("import", { done: progress.done, total: progress.total });
      }),
  };
}

describe("the line of a Word import that has stopped (#5195)", () => {
  // protects=a Note whose Word file couldn't be brought in says so in place of how far it got, with Retry and Remove, in both languages; fails_when=it still says the import goes on, or a button does the other's work
  test.each([
    {
      language: "en" as const,
      name: "Lease.docx",
      says: "couldn’t be imported",
      buttons: ["Retry", "Remove"],
    },
    {
      language: "zh-CN" as const,
      name: "租约.docx",
      says: "无法导入“租约.docx”",
      buttons: ["重试", "移除"],
    },
  ])("says so, with two ways on: $language", async ({ language, name, says, buttons }) => {
    state.language = language;
    const line = await shown(name, { done: 200, total: 260, stopped: true });
    expect(line.text()).toContain(says);
    expect(line.text()).toContain(name);
    expect(line.text()).not.toContain("%");
    expect(line.buttons()).toEqual(buttons);
    core.retryWordImport.mockClear();
    core.removeWordImport.mockClear();
    await line.press("mind-word-retry");
    expect(core.retryWordImport).toHaveBeenCalledWith("note");
    expect(core.removeWordImport).not.toHaveBeenCalled();
    await line.press("mind-word-remove");
    expect(core.removeWordImport).toHaveBeenCalledWith("note");
    await line.goesOn();
    expect(line.text()).toContain("76%");
    expect(line.buttons()).toEqual([]);
  });
});
