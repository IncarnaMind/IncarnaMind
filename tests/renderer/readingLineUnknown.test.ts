import { DOMParser } from "linkedom";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { NoteTurnReading } from "../../src/core/api";
import { hasUnreadDocuments, shouldShowReadingLine } from "../../src/shared/readingCoverage";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const bridge = new Proxy(
  {
    on: () => () => undefined,
    listApprovalRequests: () => Promise.resolve([]),
    listUserQuestions: () => Promise.resolve([]),
  },
  {
    get: (target, prop) =>
      prop in target ? target[prop as keyof typeof target] : () => Promise.resolve(undefined),
  },
);
vi.stubGlobal("window", Object.assign(page.defaultView ?? {}, { incarnamind: bridge }));
vi.stubGlobal("document", page);

const UNKNOWN_READING: NoteTurnReading = {
  kind: "unknown",
  total: null,
  read: 0,
  readThisTurn: 0,
  readEarlier: 0,
  partial: 0,
  searched: 0,
  untouched: 0,
  searchedSet: false,
  documents: [],
};

describe("ReadingLine unknown state (#4392)", () => {
  it("shows a non-expandable cannot-tell line in English and Simplified Chinese", async () => {
    expect(shouldShowReadingLine(UNKNOWN_READING)).toBe(true);
    expect(hasUnreadDocuments(UNKNOWN_READING)).toBe(false);

    const { ReadingLine } = await import("../../src/renderer/src/components/noteAsk/ReadingLine");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const prevSettings = useAppStore.getState().settings;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      useAppStore.setState({ settings: { ...(prevSettings as object), language: "en" } as never });
      flushSync(() => {
        root.render(createElement(ReadingLine, { reading: UNKNOWN_READING }));
      });
      expect(host.innerHTML).toContain("Couldn’t tell which Documents were read");
      expect(host.innerHTML).not.toContain("<button");
      expect(host.innerHTML).not.toContain("data-incomplete");

      useAppStore.setState({
        settings: { ...(prevSettings as object), language: "zh-CN" } as never,
      });
      flushSync(() => {
        root.render(createElement(ReadingLine, { reading: UNKNOWN_READING }));
      });
      expect(host.innerHTML).toContain("无法确定读取了哪些文档");
      expect(host.innerHTML).not.toContain("<button");
      expect(host.innerHTML).not.toContain("data-incomplete");
    } finally {
      flushSync(() => {
        root.unmount();
      });
      host.remove();
      useAppStore.setState({ settings: prevSettings });
    }
  });

  it("renders a plain files-unavailable problem line in English and Simplified Chinese without keptLine prefix (Item 6)", async () => {
    const { translate } = await import("../../src/shared/i18n");
    const { keptLine } = await import("../../src/renderer/src/components/noteAsk/NoteAskPill");
    const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);
    const tZh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("zh-CN", key, params);

    expect(keptLine(tEn, "files-unavailable", "Claude Code")).toBeNull();
    expect(keptLine(tZh, "files-unavailable", "Claude Code")).toBeNull();
    expect(tEn("noteAsk.problem.files-unavailable", { agent: "Claude Code" })).toContain(
      "couldn’t place your Documents",
    );
    expect(tZh("noteAsk.problem.files-unavailable", { agent: "Claude Code" })).toContain(
      "无法将你的文档放入这个对话的文件夹",
    );
  });
});
