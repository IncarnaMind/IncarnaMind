import { getSchema } from "@tiptap/core";
import { DOMSerializer, DOMParser as PmDOMParser } from "@tiptap/pm/model";
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import type { AgentPairing, LibraryGroup, Mind } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { translate } from "../../src/shared/i18n";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
const stubBridge = new Proxy(
  {},
  {
    get: (_target, prop) => {
      if (prop === "on") return () => () => {};
      return async () => [];
    },
  },
);
Object.assign(view, {
  incarnamind: stubBridge,
  incarnamindFiles: stubBridge,
  matchMedia: () => ({ matches: false }),
});

const globals: Record<string, unknown> = {
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  HTMLButtonElement: view.HTMLButtonElement,
  Element: view.Element,
  Node: view.Node,
  Text: view.Text,
  DocumentFragment: view.DocumentFragment,
  Event: view.Event,
  MouseEvent: view.MouseEvent,
  KeyboardEvent: view.KeyboardEvent,
  CustomEvent: view.CustomEvent,
  MutationObserver: view.MutationObserver,
  getComputedStyle: () => ({}),
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [k, v] of Object.entries(globals)) {
  Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}

describe("Point 1 (renderer): TipTap table cell schema preserves right alignment in DOM and copied HTML", () => {
  test("tableHeader and tableCell keep align='right' through schema, DOM render, and HTML parse", () => {
    const schema = getSchema(noteExtensions());
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Item" }] }],
                },
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1, align: "right" },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Amount" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Apples" }] }],
                },
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1, align: "right" },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "1,840" }] }],
                },
              ],
            },
          ],
        },
      ],
    });

    const headerRight = doc.child(0).child(0).child(1);
    const cellRight = doc.child(0).child(1).child(1);
    expect(headerRight.attrs.align).toBe("right");
    expect(cellRight.attrs.align).toBe("right");

    const host = page.createElement("div", {});
    host.append(
      DOMSerializer.fromSchema(schema).serializeFragment(doc.content, {
        document: page as unknown as Document,
      }),
    );
    expect(host.innerHTML).toContain("text-align: right");

    const parsed = PmDOMParser.fromSchema(schema).parse(host as unknown as HTMLElement);
    expect(parsed.child(0).child(0).child(1).attrs.align).toBe("right");
    expect(parsed.child(0).child(1).child(1).attrs.align).toBe("right");
  });
});

describe("Point 5: Note inside a kept-inside Folder offers Settings › AI before Move to…", () => {
  let act: typeof import("react").act;
  let createElement: typeof import("react").createElement;
  let createRoot: typeof import("react-dom/client").createRoot;
  let useAppStore: typeof import("../../src/renderer/src/store").useAppStore;
  let NoteCantReadLine: ComponentType<{
    mindId: string;
    connected: readonly AgentPairing[];
    testId: string;
  }>;
  let host: HTMLElement | null = null;
  let root: ReturnType<typeof import("react-dom/client").createRoot> | null = null;

  beforeAll(async () => {
    const react = await import("react");
    act = react.act;
    createElement = react.createElement;
    createRoot = (await import("react-dom/client")).createRoot;
    const storePath = "../../src/renderer/src/store";
    ({ useAppStore } = await import(storePath));
    const linePath = "../../src/renderer/src/components/noteAsk/NoteCantReadLine";
    ({ NoteCantReadLine } = await import(linePath));
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    host?.remove();
    host = null;
  });

  const makeAgent = (folderIds: string[]): AgentPairing =>
    ({
      id: "agent-1",
      name: "Claude Code",
      client: "claude-code",
      folderIds,
      propose: true,
      enabled: true,
      createdAt: "2026-12-27T00:00:00.000Z",
    }) as unknown as AgentPairing;

  const renderLine = async (mind: Mind, groups: LibraryGroup[], connected: AgentPairing[]) => {
    useAppStore.setState({
      minds: [mind],
      library: { documents: [], groups, assignments: [], tags: [], documentTags: [] } as never,
    });
    host = page.createElement("div", {}) as unknown as HTMLElement;
    page.body.append(host as unknown as Node);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        createElement(NoteCantReadLine, { mindId: mind.id, connected, testId: "note-ask-no-ai" }),
      );
    });
    return [...host.querySelectorAll("button")].map((b) => ({
      testId: b.getAttribute("data-testid"),
      text: b.textContent,
    }));
  };

  test("offers Settings › AI first and Move to… second when Note is inside a kept-inside Folder", async () => {
    const groups = [
      { id: "open", name: "Open", parentId: null, keepInside: false },
      { id: "vault", name: "Vault", parentId: null, keepInside: true },
      { id: "sub", name: "Sub", parentId: "vault", keepInside: false },
    ] as unknown as LibraryGroup[];
    const mind = { id: "m-1", title: "Secret", autoTitle: "", folderId: "sub" } as unknown as Mind;

    const buttons = await renderLine(mind, groups, [makeAgent(["open"])]);
    expect(buttons[0]?.testId).toBe("note-ask-settings");
    expect(buttons[0]?.text).toBe(translate("en", "meetings.notesAgent.settings"));
    expect(buttons[1]?.testId).toBe("note-ask-move");
    expect(buttons[1]?.text).toBe(translate("en", "mind.moveTo"));
  });

  test("keeps Move to… first when Note is outside any kept-inside Folder", async () => {
    const groups = [
      { id: "open", name: "Open", parentId: null, keepInside: false },
    ] as unknown as LibraryGroup[];
    const mind = { id: "m-2", title: "Draft", autoTitle: "", folderId: null } as unknown as Mind;

    const buttons = await renderLine(mind, groups, [makeAgent(["open"])]);
    expect(buttons[0]?.testId).toBe("note-ask-move");
    expect(buttons[1]?.testId).toBe("note-ask-settings");
  });
});
