import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Document, ItemVersion, Settings, VersionTarget } from "../../src/core/api";
import type { ViewerTarget } from "../../src/renderer/src/store";
import { errorForWindow } from "../../src/shared/errorWording";
import { translate } from "../../src/shared/i18n";

const ipcWithPath = (method: string, message: string, path: string) => {
  const raw = Object.assign(new Error(message), { path });
  return new Error(`Error invoking remote method '${method}': ${String(errorForWindow(raw))}`);
};

let readVersionContent = vi.fn<(...args: unknown[]) => Promise<unknown>>();
let compareVersionWithCurrent = vi.fn<(...args: unknown[]) => Promise<unknown>>();
let readVersionText = vi.fn<(...args: unknown[]) => Promise<unknown>>();
let root: { render(node: unknown): void; unmount(): void } | undefined;
let container: HTMLElement;

const sampleVersion: ItemVersion = {
  id: "v1",
  number: 1,
  name: "Draft",
  actor: { kind: "user" },
  createdAt: "2026-01-01T00:00:00.000Z",
  current: false,
  canPutBack: true,
  canRename: true,
  canCompare: true,
  autosave: false,
  check: null,
};

const sampleTarget: VersionTarget = { kind: "mind", id: "mind-1" };

const sampleDocument = {
  id: "doc-1",
  name: "Lease.pdf",
  kind: "pdf",
  path: "/tmp/Lease.pdf",
  contentHash: "hash-current",
} as unknown as Document;

beforeAll(() => {
  const document = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const window = document.defaultView;
  const bridge = new Proxy(
    {
      readVersionContent: (...args: unknown[]) => readVersionContent(...args),
      compareVersionWithCurrent: (...args: unknown[]) => compareVersionWithCurrent(...args),
      readVersionText: (...args: unknown[]) => readVersionText(...args),
      readCitedPage: async () => null,
      listConversations: async () => [],
      listFolders: async () => [],
      listDocuments: async () => [],
      on: () => () => undefined,
    },
    {
      get: (target, name) =>
        name in target ? target[name as keyof typeof target] : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(name, value);
});

afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  readVersionContent = vi.fn();
  compareVersionWithCurrent = vi.fn();
  readVersionText = vi.fn();
  vi.restoreAllMocks();
});

async function mount(element: ReturnType<typeof createElement>, language: "en" | "zh-CN" = "en") {
  const { createRoot } = await import("react-dom/client");
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language } as unknown as Settings } as never);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("version views strip IPC wrapping and path tags (#4802)", () => {
  test("ReadOnlyVersionView renders plain words without IPC wrapping or path tags on readVersionContent failure", async () => {
    const viewPath = "../../src/renderer/src/components/versions/ReadOnlyVersionView.tsx";
    const { ReadOnlyVersionView } = await import(viewPath);
    readVersionContent.mockRejectedValueOnce(
      ipcWithPath(
        "core:readVersionContent",
        "EACCES: permission denied, open '/tmp/data/incarnamind.db'",
        "/tmp/data/incarnamind.db",
      ),
    );

    await mount(
      createElement(ReadOnlyVersionView, {
        target: sampleTarget,
        version: sampleVersion,
        numbered: true,
        totalVersions: 2,
        comparing: false,
        onToggleCompare: () => undefined,
        onBack: () => undefined,
      }),
      "en",
    );

    const text = container.querySelector('[data-testid="version-readonly-error"]')?.textContent;
    expect(text).toBe(translate("en", "error.system.notAllowed"));
    expect(text).not.toContain("Error invoking remote method");
    expect(text).not.toContain("\u2063path:");
    expect(text).not.toContain("EACCES");
  });

  test("ReadOnlyVersionView renders plain Chinese words without path tags on compareVersionWithCurrent failure", async () => {
    const viewPath = "../../src/renderer/src/components/versions/ReadOnlyVersionView.tsx";
    const { ReadOnlyVersionView } = await import(viewPath);
    compareVersionWithCurrent.mockRejectedValueOnce(
      ipcWithPath(
        "core:compareVersionWithCurrent",
        "attempt to write a readonly database",
        "/tmp/data/incarnamind.db",
      ),
    );

    await mount(
      createElement(ReadOnlyVersionView, {
        target: sampleTarget,
        version: sampleVersion,
        numbered: true,
        totalVersions: 2,
        comparing: true,
        onToggleCompare: () => undefined,
        onBack: () => undefined,
      }),
      "zh-CN",
    );

    const text = container.querySelector('[data-testid="version-readonly-error"]')?.textContent;
    expect(text).toBe(translate("zh-CN", "error.system.notAllowed"));
    expect(text).not.toContain("\u2063path:");
  });

  test("CitedVersionView renders plain words without IPC wrapping or path tags on readVersionText failure", async () => {
    const citedPath = "../../src/renderer/src/viewer/CitedVersionView.tsx";
    const headerPath = "../../src/renderer/src/viewer/ViewerHeader.tsx";
    const handlesPath = "../../src/renderer/src/commands/handles.ts";
    const { CitedVersionView } = await import(citedPath);
    const { ViewerFrameContext } = await import(headerPath);
    const { ViewerTabContext } = await import(handlesPath);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    readVersionText.mockRejectedValueOnce(
      ipcWithPath(
        "core:readVersionText",
        "EACCES: permission denied, open '/tmp/data/incarnamind.db'",
        "/tmp/data/incarnamind.db",
      ),
    );

    const target: ViewerTarget = {
      documentId: sampleDocument.id,
      pageFrom: 1,
      pageTo: 1,
      request: 1,
      citation: {
        check: "found",
        contentHash: "old-hash",
        pageFrom: 1,
        pageTo: 1,
      },
    };
    const frame = {
      document: sampleDocument,
      target,
      tabId: "tab-1",
      preview: false,
      keep: () => undefined,
    };

    await mount(
      createElement(
        ViewerTabContext.Provider,
        { value: "tab-1" },
        createElement(
          ViewerFrameContext.Provider,
          { value: frame },
          createElement(CitedVersionView, { document: sampleDocument, target }),
        ),
      ),
      "en",
    );

    const text = container.querySelector('[data-testid="viewer-cited-failed"]')?.textContent;
    expect(text).toContain(
      translate("en", "viewer.failed", { message: translate("en", "error.system.notAllowed") }),
    );
    expect(text).not.toContain("Error invoking remote method");
    expect(text).not.toContain("\u2063path:");
  });
});
