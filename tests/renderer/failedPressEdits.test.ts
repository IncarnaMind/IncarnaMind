import { DOMParser } from "linkedom";
import { expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/components/usePopoverMenu", async () => {
  const { useRef, useState } = await import("react");
  return {
    usePopoverMenu: () => {
      const [open, setOpen] = useState(false);
      const ref = useRef<HTMLButtonElement>(null);
      return {
        open,
        show: () => setOpen(true),
        close: () => setOpen(false),
        buttonProps: { ref, onClick: () => setOpen(true) },
        menuProps: {},
      };
    },
  };
});

const document = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
) as unknown as Document;
Object.assign(document, { oninput: null });
const window = document.defaultView;
if (!window) throw new Error("No window");
const refused = vi.fn(async () => {
  throw new Error("ENOSPC: disk full");
});
const bridge = new Proxy(
  {
    on: () => () => undefined,
    setTranscriptSpeakers: refused,
    updateReference: refused,
    renameNoteConversation: refused,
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
  HTMLInputElement: window.HTMLInputElement,
  Element: window.Element,
  Event: window.Event,
  Node: window.Node,
  navigator: { languages: ["en-US"], userAgent: "node" },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  vi.stubGlobal(name, value);
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SpeakerMenu } = await import("../../src/renderer/src/components/meetings/SpeakerMenu");
const { CiteAsPanel } = await import("../../src/renderer/src/components/CiteAsPanel");
const { InlineName } = await import("../../src/renderer/src/components/InlineName");
const { useRename } = await import("../../src/renderer/src/useRename");
const { renameNoteConversation } = await import("../../src/renderer/src/noteConversations");
vi.stubGlobal("CSS", { escape: (x: string) => x });
const { emptyReferenceFields } = await import("../../src/shared/references");
(window.HTMLElement.prototype as unknown as { select(): void }).select = () => undefined;
const { useAppStore } = await import("../../src/renderer/src/store");
const { useNotices } = await import("../../src/renderer/src/notices");

test("a refused speaker name is lost when the menu closes", async () => {
  const item = { id: "transcript", speakers: null, meetingMindId: null };
  const line = { startMs: 0, label: "Them" };
  useAppStore.setState({ documents: [item], settings: { user: { language: "en" } } } as never);
  useNotices.setState({ errors: [], confirmation: null });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(SpeakerMenu, { document: item as never, lines: [line], turn: [line] }),
    ),
  );
  const press = async (id: string) =>
    act(async () => {
      const button = container.querySelector(`[data-testid="${id}"]`);
      if (!button) throw new Error(`Missing ${id}`);
      button.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
  await press("transcript-speaker");
  await press("speaker-new");
  const field = container.querySelector<HTMLInputElement>('[data-testid="speaker-name"]');
  if (!field) throw new Error("Missing name field");
  await act(async () => {
    const propKey = Object.keys(field).find((key) => key.startsWith("__reactProps$"));
    if (!propKey) throw new Error("Missing input props");
    const props = (field as unknown as Record<string, { onChange(e: unknown): void }>)[propKey];
    props?.onChange({ target: { value: "Morgan Lee" } });
  });
  expect(field.value).toBe("Morgan Lee");
  await act(async () => {
    const key = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(key, "key", { value: "Enter" });
    field.dispatchEvent(key);
  });
  expect(refused).toHaveBeenCalledOnce();
  expect(useNotices.getState().errors).toHaveLength(1);
  expect(useAppStore.getState().documents[0]?.speakers).toBeNull();
  expect(container.querySelector('[data-testid="speaker-name"]')).toBeNull();
  await press("transcript-speaker");
  await press("speaker-new");
  expect(container.querySelector<HTMLInputElement>('[data-testid="speaker-name"]')?.value).toBe(
    "Morgan Lee",
  );
  await act(async () => root.unmount());
  container.remove();
});

test("a refused reference edit closes and discards the typed title", async () => {
  refused.mockClear();
  const item = { id: "doc", name: "Paper.pdf", title: null };
  const record = {
    id: "r",
    fields: { ...emptyReferenceFields(), title: "Old title" },
    sources: {},
    lookedUpAt: null,
    updatedAt: "",
  };
  useAppStore.setState({ settings: { user: { language: "en" } } } as never);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(CiteAsPanel, {
        document: item as never,
        record,
        focusField: "title",
        onClose: () => undefined,
      }),
    ),
  );
  const field = container.querySelector<HTMLTextAreaElement>(
    '[data-testid="reference-title-input"]',
  );
  if (!field) throw new Error("Missing title field");
  await act(async () => {
    const propKey = Object.keys(field).find((key) => key.startsWith("__reactProps$"));
    if (!propKey) throw new Error("Missing textarea props");
    const props = (field as unknown as Record<string, { onChange(e: unknown): void }>)[propKey];
    props?.onChange({ target: { value: "New title" } });
  });
  await act(async () => {
    const key = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(key, "key", { value: "Enter" });
    field.dispatchEvent(key);
  });
  expect(refused).toHaveBeenCalledWith("doc", { title: "New title" });
  expect(container.querySelector('[data-testid="reference-problem"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="reference-title-input"]')).toBeNull();
  await act(async () =>
    container
      .querySelector('[data-testid="reference-title"]')
      ?.dispatchEvent(new window.Event("click", { bubbles: true })),
  );
  expect(
    container.querySelector<HTMLTextAreaElement>('[data-testid="reference-title-input"]')?.value,
  ).toBe("New title");
  await act(async () => root.unmount());
  container.remove();
});

test("a refused conversation rename closes and discards the typed name", async () => {
  refused.mockClear();
  useNotices.setState({ errors: [], confirmation: null });
  function Row() {
    const rename = useRename<HTMLButtonElement>("sidebar-conversation:old");
    return rename.renaming
      ? createElement(InlineName, {
          value: "Old name",
          label: "Rename",
          testId: "rename-input",
          ...rename.field((value: string) => renameNoteConversation("old", value)),
        })
      : createElement(
          "button",
          { "data-testid": "rename-start", onClick: rename.start },
          "Old name",
        );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(Row)));
  const press = async () =>
    act(async () =>
      container
        .querySelector('[data-testid="rename-start"]')
        ?.dispatchEvent(new window.Event("click", { bubbles: true })),
    );
  await press();
  const field = container.querySelector<HTMLInputElement>('[data-testid="rename-input"]');
  if (!field) throw new Error("Missing rename field");
  await act(async () => {
    const propKey = Object.keys(field).find((key) => key.startsWith("__reactProps$"));
    if (!propKey) throw new Error("Missing input props");
    const props = (field as unknown as Record<string, { onChange(e: unknown): void }>)[propKey];
    props?.onChange({ target: { value: "New name" } });
  });
  await act(async () => {
    const key = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(key, "key", { value: "Enter" });
    field.dispatchEvent(key);
  });
  expect(refused).toHaveBeenCalledWith("old", "New name");
  expect(useNotices.getState().errors).toHaveLength(1);
  expect(container.querySelector('[data-testid="rename-input"]')).toBeNull();
  await press();
  const reopened = container.querySelector<HTMLInputElement>('[data-testid="rename-input"]');
  expect(reopened?.value).toBe("New name");
  await act(async () => {
    const escapeKey = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(escapeKey, "key", { value: "Escape" });
    reopened?.dispatchEvent(escapeKey);
  });
  await press();
  expect(container.querySelector<HTMLInputElement>('[data-testid="rename-input"]')?.value).toBe(
    "Old name",
  );
  await act(async () => root.unmount());
  container.remove();
});

test("a successful rename closes and returns focus before its save answers", async () => {
  let finish: (value: never) => void = () => undefined;
  refused.mockImplementationOnce(
    () =>
      new Promise<never>((resolve) => {
        finish = resolve;
      }),
  );
  const beforeActive = Object.getOwnPropertyDescriptor(document, "activeElement");
  Object.defineProperty(document, "activeElement", {
    configurable: true,
    get: () => document.body,
  });
  const focus = vi.spyOn(window.HTMLElement.prototype, "focus");
  function Row() {
    const rename = useRename<HTMLButtonElement>("sidebar-conversation:pending");
    return rename.renaming
      ? createElement(InlineName, {
          value: "Old",
          label: "Rename",
          testId: "pending-input",
          ...rename.field((value: string) => renameNoteConversation("pending", value)),
        })
      : createElement(
          "button",
          { ...rename.nameProps, "data-testid": "pending-start", onClick: rename.start },
          "Old",
        );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(Row)));
  await act(async () =>
    container
      .querySelector('[data-testid="pending-start"]')
      ?.dispatchEvent(new window.Event("click", { bubbles: true })),
  );
  const field = container.querySelector<HTMLInputElement>('[data-testid="pending-input"]');
  if (!field) throw new Error("Missing input");
  await act(async () => {
    const key = Object.keys(field).find((name) => name.startsWith("__reactProps$"));
    if (!key) throw new Error("Missing props");
    (field as unknown as Record<string, { onChange(e: unknown): void }>)[key]?.onChange({
      target: { value: "New" },
    });
  });
  focus.mockClear();
  await act(async () => {
    const key = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(key, "key", { value: "Enter" });
    field.dispatchEvent(key);
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(container.querySelector('[data-testid="pending-input"]')).toBeNull();
  expect(focus.mock.contexts).toContain(container.querySelector('[data-testid="pending-start"]'));
  await act(async () => finish(undefined as never));
  focus.mockRestore();
  if (beforeActive) Object.defineProperty(document, "activeElement", beforeActive);
  else Reflect.deleteProperty(document, "activeElement");
  await act(async () => root.unmount());
  container.remove();
});

test("a refused rename on blur preserves the draft without taking focus back", async () => {
  refused.mockClear();
  function Row() {
    const rename = useRename<HTMLButtonElement>("sidebar-conversation:blur");
    return rename.renaming
      ? createElement(InlineName, {
          value: "Old",
          label: "Rename",
          testId: "blur-input",
          ...rename.field((value: string) => renameNoteConversation("blur", value)),
        })
      : createElement(
          "button",
          { ...rename.nameProps, "data-testid": "blur-start", onClick: rename.start },
          "Old",
        );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const other = document.createElement("button");
  container.append(other);
  const mount = document.createElement("div");
  container.append(mount);
  const row = createRoot(mount);
  await act(async () => row.render(createElement(Row)));
  const press = async () =>
    act(async () =>
      mount
        .querySelector('[data-testid="blur-start"]')
        ?.dispatchEvent(new window.Event("click", { bubbles: true })),
    );
  await press();
  const field = mount.querySelector<HTMLInputElement>('[data-testid="blur-input"]');
  if (!field) throw new Error("Missing input");
  const key = Object.keys(field).find((name) => name.startsWith("__reactProps$"));
  if (!key) throw new Error("Missing input props");
  const props = () =>
    (field as unknown as Record<string, { onChange(e: unknown): void; onBlur(): void }>)[key];
  await act(async () => props()?.onChange({ target: { value: "New" } }));
  const beforeActive = Object.getOwnPropertyDescriptor(document, "activeElement");
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => other });
  const focus = vi.spyOn(window.HTMLElement.prototype, "focus");
  await act(async () => {
    props()?.onBlur();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(focus).not.toHaveBeenCalled();
  await press();
  expect(mount.querySelector<HTMLInputElement>('[data-testid="blur-input"]')?.value).toBe("New");
  focus.mockRestore();
  if (beforeActive) Object.defineProperty(document, "activeElement", beforeActive);
  else Reflect.deleteProperty(document, "activeElement");
  await act(async () => row.unmount());
  container.remove();
});
