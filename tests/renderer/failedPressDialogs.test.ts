import { DOMParser } from "linkedom";
import { expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/components/useModal", async () => {
  const { useRef } = await import("react");
  return { useModal: () => useRef(null) };
});
const document = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
) as unknown as Document;
const window = document.defaultView;
if (!window) throw new Error("No window");
const question = {
  kind: "linked-folder",
  requestId: "question",
  linkedFolderId: "folder",
  linkedFolderPath: "/work/folder",
  fileName: "Lease.docx",
};
const refused = vi.fn(async () => {
  throw new Error("ENOSPC: disk full");
});
const linkedFailure = vi.fn(() => {
  const failing = Promise.reject(new Error("SQLITE_BUSY"));
  const originalThen = failing.then.bind(failing);
  vi.spyOn(failing, "then").mockImplementation(((...args: Parameters<typeof failing.then>) => {
    const result = originalThen(...args);
    result.catch(() => undefined);
    return result;
  }) as typeof failing.then);
  return failing;
});
const listeners = new Map<string, (event: unknown) => void>();
let questions = [question];
const bridge = new Proxy(
  {
    on: (name: string, listener: (event: unknown) => void) => {
      listeners.set(name, listener);
      return () => undefined;
    },
    listFileWriteRequests: async () => questions,
    respondToFileWrite: refused,
    setLinkedFolderWriting: linkedFailure,
  },
  {
    get: (target, name: string) =>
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
  navigator: { languages: ["en-US"], userAgent: "node", platform: "MacIntel" },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  vi.stubGlobal(name, value);
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { FileWriteDialog } = await import("../../src/renderer/src/components/FileWriteDialog");
const { TemplateExportStatus } = await import(
  "../../src/renderer/src/components/MeetingTemplateTransfer"
);
const { useAppStore } = await import("../../src/renderer/src/store");
const { useNotices } = await import("../../src/renderer/src/notices");

test.each([
  ["file-write-allow", true],
  ["file-write-deny", false],
])("a failed answer brings the question back only when it was Yes: %s", async (testId, accept) => {
  useAppStore.setState({ settings: { user: { language: "en" } } } as never);
  useNotices.setState({ errors: [], confirmation: null });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(FileWriteDialog)));
  refused.mockClear();
  const button = container.querySelector(`[data-testid="${testId}"]`);
  expect(button).not.toBeNull();
  await act(async () => button?.dispatchEvent(new window.Event("click", { bubbles: true })));
  expect(refused).toHaveBeenCalledWith("question", accept);
  expect(container.querySelector('[data-testid="file-write-problem"]') !== null).toBe(accept);
  expect(container.querySelector('[data-testid="file-write-allow"]') !== null).toBe(accept);
  expect(useNotices.getState().errors).toHaveLength(accept ? 0 : 1);
  await act(async () => root.unmount());
  container.remove();
});

const askedTwice = async () => {
  useAppStore.setState({ settings: { user: { language: "en" } } } as never);
  useNotices.setState({ errors: [], confirmation: null });
  questions = [question, { ...question, requestId: "another" }];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(FileWriteDialog)));
  questions = [question];
  const allow = () =>
    act(async () => {
      container
        .querySelector('[data-testid="file-write-allow"]')
        ?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
  const resolve = (requestId: string) => listeners.get("fileWrite.resolved")?.({ requestId });
  const problem = () => container.querySelector('[data-testid="file-write-problem"]');
  const end = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return { container, allow, resolve, problem, end };
};

test("another question answered elsewhere leaves a failed one its problem", async () => {
  const { allow, resolve, problem, end } = await askedTwice();
  await allow();
  expect(problem()).not.toBeNull();
  await act(async () => resolve("another"));
  expect(problem()).not.toBeNull();
  await end();
});

test("a Yes that was kept before something after it failed isn't asked again", async () => {
  const { container, allow, resolve, problem, end } = await askedTwice();
  await act(async () => resolve("another"));
  refused.mockImplementationOnce(async () => {
    resolve("question");
    throw new Error("ENOSPC: disk full");
  });
  await allow();
  expect(problem()).toBeNull();
  expect(container.querySelector('[data-testid="file-write-allow"]')).toBeNull();
  expect(useNotices.getState().errors).toHaveLength(1);
  await end();
});

test("a rejected allow and export action says nothing new", async () => {
  useNotices.setState({ errors: [], confirmation: null });
  const exported = {
    kind: "not-allowed",
    linkedFolderId: "folder",
    folder: "/work/folder",
    skill: { id: "skill" },
  } as const;
  const onExport = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(createElement(TemplateExportStatus, { exported: exported as never, onExport })),
  );
  const before = container.textContent;
  const button = container.querySelector("button");
  expect(button).not.toBeNull();
  await act(async () => button?.dispatchEvent(new window.Event("click", { bubbles: true })));
  expect(linkedFailure).toHaveBeenCalledOnce();
  expect(onExport).not.toHaveBeenCalled();
  expect(useNotices.getState().errors).toHaveLength(0);
  expect(container.textContent).not.toBe(before);
  await act(async () => root.unmount());
  container.remove();
});

test("a question closes at once, returns after refusal, then accepts an answer", async () => {
  let fail: (error: Error) => void = () => undefined;
  refused.mockImplementationOnce(
    () =>
      new Promise<never>((_, reject) => {
        fail = reject;
      }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(FileWriteDialog)));
  await act(async () =>
    container
      .querySelector('[data-testid="file-write-allow"]')
      ?.dispatchEvent(new window.Event("click", { bubbles: true })),
  );
  expect(container.querySelector('[data-testid="file-write-allow"]')).toBeNull();
  await act(async () => {
    fail(new Error("ENOSPC: disk full"));
  });
  expect(container.querySelector('[data-testid="file-write-problem"]')).not.toBeNull();
  refused.mockResolvedValueOnce(undefined as never);
  await act(async () =>
    container
      .querySelector('[data-testid="file-write-allow"]')
      ?.dispatchEvent(new window.Event("click", { bubbles: true })),
  );
  expect(container.querySelector('[data-testid="file-write-allow"]')).toBeNull();
  await act(async () => root.unmount());
  container.remove();
});
