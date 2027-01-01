import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Document, Settings } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const bridge = new Proxy(
  {},
  {
    get: (_target, name) => {
      if (name === "officeConverter") return async () => ({ available: false });
      if (name === "listJoinedMeetings") return async () => [];
      if (name === "listMeetingsLeftApart") return async () => [];
      if (name === "getAiUseStatus") return async () => ({ entries: 0 });
      if (name === "on") return () => () => undefined;
      return async () => undefined;
    },
  },
);

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  const dom = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body><div id='root'></div></body></html>",
    "text/html",
  );
  const win = dom.defaultView as unknown as Record<string, unknown>;
  win.incarnamind = bridge;
  win.incarnamindFiles = {
    showPathInFolder: vi.fn(async () => {}),
    runsWithoutSandbox: async () => false,
  };
  win.reportError = () => undefined;
  Object.assign(globalThis, {
    window: win,
    document: dom,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    Element: win.Element,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    MutationObserver: win.MutationObserver,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (fn: () => void) => {
      fn();
      return 0;
    },
    cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  container = dom.getElementById("root") as HTMLElement;
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

const sidebarControl = (hidden: boolean) => ({
  hidden,
  peeking: false,
  toggle: () => undefined,
  takeRefocus: () => false,
});

describe("Skipped and already-added notices when the sidebar is hidden", () => {
  test("UndoPill shows skipped and already-added notices while the sidebar is hidden, without duplicating them in SidebarStatus", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { SidebarControlContext } = await import(
      "../../src/renderer/src/components/SidebarToggle"
    );
    const { SidebarStatus } = await import("../../src/renderer/src/components/SidebarStatus");
    const { UndoPill } = await import("../../src/renderer/src/components/UndoPill");

    useAppStore.setState({
      settings: { language: "en", device: { modelSource: "auto" } } as unknown as Settings,
      skippedFiles: [
        { name: "Report.pages", path: "/tmp/Report.pages", reason: "unsupported-type" },
      ],
      alreadyAdded: ["Facts"],
    });

    const renderBoth = (hidden: boolean) => {
      act(() => {
        root.render(
          createElement(
            SidebarControlContext.Provider,
            { value: sidebarControl(hidden) },
            createElement(
              "div",
              null,
              createElement("div", { "data-testid": "sidebar-host" }, createElement(SidebarStatus)),
              createElement("div", { "data-testid": "card-host" }, createElement(UndoPill)),
            ),
          ),
        );
      });
    };

    renderBoth(true);
    const cardHost = container.querySelector('[data-testid="card-host"]');
    const sidebarHost = container.querySelector('[data-testid="sidebar-host"]');
    expect(cardHost?.querySelector('[data-testid="skipped-files"]')?.textContent).toContain(
      translate("en", "skipped.count.one"),
    );
    expect(cardHost?.querySelector('[data-testid="already-added"]')?.textContent).toContain(
      translate("en", "status.alreadyAdded.one"),
    );
    expect(sidebarHost?.querySelector('[data-testid="skipped-files"]')).toBeNull();
    expect(sidebarHost?.querySelector('[data-testid="already-added"]')).toBeNull();

    act(() => {
      useAppStore.setState({
        settings: { language: "zh-CN", device: { modelSource: "auto" } } as unknown as Settings,
      });
    });
    expect(cardHost?.querySelector('[data-testid="skipped-files"]')?.textContent).toContain(
      translate("zh-CN", "skipped.count.one"),
    );
    expect(cardHost?.querySelector('[data-testid="already-added"]')?.textContent).toContain(
      translate("zh-CN", "status.alreadyAdded.one"),
    );

    renderBoth(false);
    expect(sidebarHost?.querySelector('[data-testid="skipped-files"]')).not.toBeNull();
    expect(cardHost?.querySelector('[data-testid="skipped-files"]')).toBeNull();
    expect(cardHost?.querySelector('[data-testid="already-added"]')).toBeNull();

    act(() => {
      useAppStore.setState({ skippedFiles: [], alreadyAdded: [] });
    });
  });

  test("DocumentStatusLines and DocumentStatusLabel omit raw English reader internals for empty and password-protected files", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { DocumentStatusLines } = await import(
      "../../src/renderer/src/components/DocumentStatusLines"
    );
    const { DocumentStatusLabel } = await import(
      "../../src/renderer/src/components/DocumentLabels"
    );

    useAppStore.setState({ settings: { language: "zh-CN" } as unknown as Settings });
    const emptyDocx = {
      id: "doc-empty-docx",
      name: "Empty",
      kind: "docx",
      status: "failed",
      fileStatus: "available",
      size: 0,
      failure: { reason: "unreadable", message: "Not a ZIP package: no end record." },
      unreadParts: null,
      unreadPartsUnknown: false,
      linkedFolderId: null,
    } as unknown as Document;
    const lockedDocx = {
      ...emptyDocx,
      id: "doc-locked-docx",
      size: 4096,
      failure: { reason: "password-protected", message: "The file is encrypted with a password." },
    } as unknown as Document;

    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(DocumentStatusLines, { document: emptyDocx, status: "失败：文件是空的" }),
          createElement(DocumentStatusLines, {
            document: lockedDocx,
            status: "失败：此文件需要密码",
          }),
          createElement(DocumentStatusLabel, { item: emptyDocx }),
        ),
      );
    });
    expect(container.textContent).not.toContain("Not a ZIP package");
    expect(container.textContent).not.toContain("The file is encrypted");
    const statusLabel = container.querySelector('[data-testid="document-status"]');
    expect(statusLabel?.getAttribute("title")).toBe("失败：文件是空的");
  });
});
