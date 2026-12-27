import { DOMParser } from "linkedom";
import type { Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const response = vi.hoisted(() => ({ fail: true }));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    saveWebPage: async ({ address }: { address: string }) =>
      response.fail
        ? { outcome: "failed", address, failure: { reason: "needs-sign-in", message: "401" } }
        : { outcome: "saved", document: { id: "doc", name: "Page" }, existing: false },
  },
}));
vi.mock("../../src/renderer/src/i18n", () => ({ useT: () => (key: string) => key }));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: Object.assign(
    (select: (state: unknown) => unknown) => select({ settings: { user: {} }, library: null }),
    {
      getState: () => ({ reportError: vi.fn() }),
    },
  ),
}));
vi.mock("../../src/renderer/src/components/useModal", async () => {
  const { useRef } = await import("react");
  return { useModal: () => useRef(null) };
});

const doc = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.assign(doc, { oninput: null });
for (const [name, value] of Object.entries({
  document: doc,
  window: doc.defaultView,
  HTMLElement: doc.defaultView.HTMLElement,
  Element: doc.defaultView.Element,
  Event: doc.defaultView.Event,
  Node: doc.defaultView.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  vi.stubGlobal(name, value);
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useWebPages } = await import("../../src/renderer/src/webPages");
const { AddWebPageDialog } = await import("../../src/renderer/src/components/AddWebPageDialog");
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

test("a failed valid address is shown while invalid lines remain editable", async () => {
  response.fail = true;
  const container = doc.createElement("div", {});
  doc.body.append(container);
  root = createRoot(container);
  await act(async () => {
    useWebPages
      .getState()
      .openDialog({ addresses: ["https://example.test/members", "not an address"], folderId: "f" });
    root?.render(createElement(AddWebPageDialog));
  });
  const form = container.querySelector("form");
  expect(form).not.toBeNull();
  await act(async () => {
    form?.dispatchEvent(new doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));
  });
  expect((container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("not an address");
  expect(container.querySelector('[data-testid="add-web-page-invalid"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="add-web-page-problem"]')).not.toBeNull();
  expect(container.textContent).toContain("https://example.test/members");
  container.remove();
});

test("a page added successfully leaves the invalid line in the open box", async () => {
  response.fail = false;
  const container = doc.createElement("div", {});
  doc.body.append(container);
  root = createRoot(container);
  await act(async () => {
    useWebPages
      .getState()
      .openDialog({ addresses: ["https://example.test/members", "not an address"], folderId: "f" });
    root?.render(createElement(AddWebPageDialog));
  });
  await act(async () => {
    container
      .querySelector("form")
      ?.dispatchEvent(new doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));
  });
  expect((container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("not an address");
  expect(container.querySelector('[data-testid="add-web-page-invalid"]')).not.toBeNull();
  expect(container.textContent).toContain("webPages.add.added");
  expect(useWebPages.getState().dialogOpen).toBe(true);
  container.remove();
});
