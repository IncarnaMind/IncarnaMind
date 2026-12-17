/**
 * A tab whose content failed (#1732): showing another Document in that tab draws it again, and
 * Reload puts the focus back only once the content has drawn.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const page = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
const view = page.defaultView;
for (const [key, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Node: view.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

vi.mock("../../src/renderer/src/errorLog", () => ({ logPanelFailure: () => undefined }));
vi.mock("../../src/renderer/src/i18n", () => ({ translateNow: (key: string) => key }));

const { PanelBoundary } = await import("../../src/renderer/src/components/PanelBoundary");

/** The Document whose viewer fails while it draws. */
let broken: string | null = null;

function Viewer({ documentId }: { documentId: string }) {
  if (documentId === broken) throw new Error(`The viewer of ${documentId} failed.`);
  return createElement("p", { "data-testid": "viewer" }, documentId);
}

describe("a tab whose content failed", () => {
  let root: Root;
  let host: HTMLElement;
  let reloaded = 0;
  const show = (documentId: string) =>
    act(() =>
      root.render(
        createElement(
          PanelBoundary,
          {
            name: "tab",
            tabId: "tab-1",
            shows: documentId,
            onReloaded: () => {
              reloaded += 1;
            },
          },
          createElement(Viewer, { documentId }),
        ),
      ),
    );
  const shown = () =>
    host.querySelector("[data-testid=viewer]")?.textContent ??
    (host.querySelector("[data-testid=panel-failed]") ? "failed" : "");
  const reload = () =>
    act(() => (host.querySelector("[data-testid=panel-reload]") as HTMLElement).click());

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    host = page.createElement("div", {});
    page.body.append(host);
    root = createRoot(host);
    reloaded = 0;
    broken = null;
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  test("showing another Document in the tab draws it, not the failed line", () => {
    broken = "tides";
    show("tides");
    expect(shown()).toBe("failed");
    show("harbour");
    expect(shown()).toBe("harbour");
    expect(reloaded).toBe(0);
  });

  test("Reload puts the focus back only once the content has drawn", () => {
    broken = "tides";
    show("tides");
    reload();
    expect(shown()).toBe("failed");
    expect(reloaded).toBe(0);

    broken = null;
    reload();
    expect(shown()).toBe("tides");
    expect(reloaded).toBe(1);
  });
});
