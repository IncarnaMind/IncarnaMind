/**
 * An empty text file tells the User it is empty in its viewer instead of showing a blank page (#4853).
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Document, Settings } from "../../src/core/api";
import type { ViewerTarget } from "../../src/renderer/src/store";
import { translate } from "../../src/shared/i18n";
import { mountViewerDom } from "../helpers/viewerDom";

const EMPTY_DOC = {
  id: "doc-empty",
  name: "Empty",
  title: "Empty",
  path: "/tmp/Empty.txt",
  kind: "text",
  status: "no-text",
  contentHash: "hash-empty",
  failure: null,
  speakers: null,
  tags: [],
  web: null,
} as unknown as Document;

let mounted: ReturnType<typeof mountViewerDom>;

function setUp(contents: string) {
  mounted = mountViewerDom(() => ({ status: 200, bytes: new TextEncoder().encode(contents) }));
  const dom = mounted.container.ownerDocument;
  Object.defineProperty(dom, "styleSheets", { value: [] });
  Object.assign(Element.prototype, { scrollIntoView: () => undefined });
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("getComputedStyle", () => ({
    fontStyle: "",
    fontWeight: "",
    fontSize: "",
    fontFamily: "",
  }));
}

afterEach(async () => {
  await mounted.unmount();
});

const settled = () =>
  act(async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  });

describe("Empty text file viewer (#4853)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // protects=#4853 item 9: an empty or whitespace-only text file shows a clear "This file is empty." / "这个文件是空的。" message in TextView instead of a blank viewer; fails_when=TextView renders blank TextContent with no empty message
  test.each([
    ["en", ""],
    ["zh-CN", ""],
    ["en", "   \n\t\n"],
  ] as const)("shows empty message for %s (%j)", async (language, contents) => {
    setUp(contents);
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { TextView } = await import("../../src/renderer/src/viewer/TextView");
    useAppStore.setState({
      settings: { language } as unknown as Settings,
    });
    const target: ViewerTarget = { documentId: EMPTY_DOC.id, request: 1 };
    act(() => {
      mounted.root.render(createElement(TextView, { document: EMPTY_DOC, target }));
    });
    await settled();
    expect(mounted.container.textContent).toContain(translate(language, "viewer.textEmpty"));
    expect(mounted.container.querySelector('[data-testid="viewer-text"]')).toBeNull();
  });

  test("an available empty text file offers Retry in the viewer, in English and Chinese", async () => {
    setUp("");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { TextView } = await import("../../src/renderer/src/viewer/TextView");
    const availableDoc = { ...EMPTY_DOC, fileStatus: "available" } as unknown as Document;
    const missingDoc = { ...EMPTY_DOC, fileStatus: "missing" } as unknown as Document;
    const target: ViewerTarget = { documentId: EMPTY_DOC.id, request: 1 };

    for (const language of ["en", "zh-CN"] as const) {
      useAppStore.setState({ settings: { language } as unknown as Settings });
      act(() => {
        mounted.root.render(createElement(TextView, { document: availableDoc, target }));
      });
      await settled();
      const retry = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="viewer-retry"]',
      );
      expect(retry?.textContent).toBe(translate(language, "library.fix.retry"));
    }

    act(() => {
      mounted.root.render(createElement(TextView, { document: missingDoc, target }));
    });
    await settled();
    expect(mounted.container.querySelector('[data-testid="viewer-retry"]')).toBeNull();
  });

  // protects=#4863: an empty text file reports failure to CitedAreaContext immediately instead of waiting 30s for timeout; fails_when=capture.failed is not called
  test("tells cited-page capture immediately when a text file is empty", async () => {
    setUp("   \n");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { TextView } = await import("../../src/renderer/src/viewer/TextView");
    const { CitedAreaContext } = await import("../../src/renderer/src/viewer/citedArea");
    useAppStore.setState({ settings: { language: "en" } as unknown as Settings });
    const drawn = vi.fn();
    const failed = vi.fn();
    const target: ViewerTarget = { documentId: EMPTY_DOC.id, request: 1 };
    act(() => {
      mounted.root.render(
        createElement(
          CitedAreaContext.Provider,
          { value: { area: { kind: "lines" }, drawn, failed } },
          createElement(TextView, { document: EMPTY_DOC, target }),
        ),
      );
    });
    await settled();
    expect(failed).toHaveBeenCalledWith("empty");
    expect(drawn).not.toHaveBeenCalled();
  });
});
