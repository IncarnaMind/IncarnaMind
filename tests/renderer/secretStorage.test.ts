import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { SecretStorageStatus } from "../../src/core/api";
import { serviceAt } from "../../src/core/providers/service";
import { translate } from "../../src/shared/i18n";

const safe: SecretStorageStatus = { protection: "os", plainTextAccepted: false, canSave: true };
const plain: SecretStorageStatus = {
  protection: "plain-text",
  plainTextAccepted: false,
  canSave: false,
};
let load = vi.fn<() => Promise<SecretStorageStatus>>();
let accept = vi.fn<() => Promise<SecretStorageStatus>>();
let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLElement;

beforeAll(() => {
  const document = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const window = document.defaultView;
  const bridge = new Proxy(
    {
      getSecretStorage: () => load(),
      acceptPlainTextSecretStorage: () => accept(),
      on: () => () => undefined,
      getSettings: async () => ({ device: {} }),
      getAgents: async () => ({ pairings: [], disconnectedNames: [] }),
    },
    {
      get: (target, name) =>
        name in target ? target[name as keyof typeof target] : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  window.HTMLElement.prototype.scrollIntoView = () => undefined;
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
  load = vi.fn();
  accept = vi.fn();
  vi.restoreAllMocks();
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language: "en" } } as never);
});

async function render() {
  const path = "../../src/renderer/src/components/useSecretStorage.tsx";
  const { useSecretStorage, SecretStorageProblem } = await import(path);
  function Example() {
    const state = useSecretStorage();
    return createElement(
      "div",
      null,
      createElement(
        "span",
        { "data-testid": "state" },
        state.storage?.canSave ? "ready" : "not ready",
      ),
      createElement(SecretStorageProblem, { state }),
      createElement("button", { type: "button", onClick: state.accept }, "Accept"),
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(createElement(Example)));
  return container;
}

test("a failed storage read logs its reason once", async () => {
  const failure = new Error("read failed");
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  load.mockRejectedValue(failure);
  await render();
  expect(log).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith(failure);
});

test.each(["en", "zh-CN"] as const)(
  "key forms show the storage problem in %s",
  async (language) => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({ settings: { language } } as never);
    const { useCalendars } = await import("../../src/renderer/src/calendars");
    useCalendars.setState({ calendars: { services: ["google"], accounts: [], signingIn: null } });
    const cases: [string, string, Record<string, unknown>][] = [
      [
        "../../src/renderer/src/viewer/LockedPdf.tsx",
        "LockedPdf",
        { documentId: "example", onUnlocked: () => undefined },
      ],
      [
        "../../src/renderer/src/components/meetings/TranscriptionKeyForm.tsx",
        "TranscriptionKeyForm",
        {
          service: { route: "soniox", keyChecked: true, keyUrl: null, server: null },
          onSaved: () => undefined,
          onCancel: () => undefined,
        },
      ],
      [
        "../../src/renderer/src/components/agents/ConnectAgentFields.tsx",
        "ConnectAgentFields",
        {
          client: { id: "other", name: "", setup: "manual", skillPath: null },
          problem: null,
          actions: () => null,
        },
      ],
      ["../../src/renderer/src/components/meetings/CalendarSettings.tsx", "CalendarSettings", {}],
    ];
    for (const [path, name, props] of cases) {
      load.mockRejectedValue(new Error("read failed"));
      const component = (await import(path))[name];
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => root?.render(createElement(component, props)));
      expect(container.textContent, name).toContain(
        translate(language, "providers.secrets.readFailed"),
      );
      expect(container.textContent, name).toContain(
        translate(language, "remoteConnectors.storage.tryAgain"),
      );
      await act(() => root?.unmount());
      root = undefined;
      container.remove();
    }
  },
);

test("first run shows the storage problem at its key field", async () => {
  load.mockRejectedValue(new Error("read failed"));
  const path = "../../src/renderer/src/components/firstRun/StepKey.tsx";
  const { useStepKey, StepKeyField } = await import(path);
  function Step() {
    const step = useStepKey();
    return createElement(StepKeyField, {
      step,
      label: "Key",
      keyUrl: null,
      testId: "test-key",
      onEnter: () => undefined,
    });
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(createElement(Step)));
  expect(container.textContent).toContain("Couldn’t check key storage");
});

test("sign-in waits while storage cannot be checked", async () => {
  load.mockRejectedValue(new Error("read failed"));
  const path = "../../src/renderer/src/components/providers/ChatGptSignIn.tsx";
  const { useChatGptStorage, ChatGptStorageNotice } = await import(path);
  function SignIn() {
    const storage = useChatGptStorage();
    return createElement(
      "div",
      null,
      createElement(ChatGptStorageNotice, { storage }),
      createElement("button", { type: "button", disabled: !storage.canSave }, "Sign in"),
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(createElement(SignIn)));
  expect(container.textContent).toContain("Couldn’t check key storage");
  expect(
    [...container.querySelectorAll("button")].find((button) => button.textContent === "Sign in")
      ?.disabled,
  ).toBe(true);
});

test("sign-in waits for plain-text acceptance and stays disabled when storage is unavailable", async () => {
  const accepted: SecretStorageStatus = {
    protection: "plain-text",
    plainTextAccepted: true,
    canSave: true,
  };
  const unavailable: SecretStorageStatus = {
    protection: "unavailable",
    plainTextAccepted: false,
    canSave: false,
  };
  const path = "../../src/renderer/src/components/providers/ChatGptSignIn.tsx";
  const { useChatGptStorage, ChatGptStorageNotice } = await import(path);
  function SignIn() {
    const storage = useChatGptStorage();
    return createElement(
      "div",
      null,
      createElement(ChatGptStorageNotice, { storage }),
      createElement("button", { type: "button", disabled: !storage.canSave }, "Sign in"),
    );
  }
  const signInButton = () =>
    [...container.querySelectorAll("button")].find((button) => button.textContent === "Sign in");

  load.mockResolvedValue(plain);
  accept.mockResolvedValue(accepted);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(createElement(SignIn)));
  expect(container.querySelector('[data-testid="plain-text-secrets"]')).not.toBeNull();
  expect(signInButton()?.disabled).toBe(true);
  await act(async () => {
    container
      .querySelector('[data-testid="plain-text-secrets"] input')
      ?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  expect(accept).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[data-testid="plain-text-secrets"]')).toBeNull();
  expect(signInButton()?.disabled).toBe(false);

  await act(() => root?.unmount());
  root = undefined;
  container.remove();

  load.mockResolvedValue(unavailable);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(createElement(SignIn)));
  expect(container.textContent).toContain(translate("en", "chatgpt.signIn.error.secret-storage"));
  expect(signInButton()?.disabled).toBe(true);
});

test.each([
  ["127.0.0.2", true],
  ["[::1]", true],
  ["LOCALHOST", true],
  ["localhost.", false],
  ["localhost.example", false],
])("the window and core agree about %s", async (host, local) => {
  const path = "../../src/renderer/src/components/providers/EmbeddingSettings.tsx";
  const { cloudServiceOf } = await import(path);
  const url = `http://${host}:1234`;
  expect(cloudServiceOf("openai-compatible", url, () => "") === null).toBe(local);
  expect(serviceAt(url, "Server") === null).toBe(local);
});

test("a failed load is shown and Try again reads the state again", async () => {
  load.mockRejectedValueOnce(new Error("read failed")).mockResolvedValueOnce(safe);
  const view = await render();
  expect(view.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t check key storage");
  await act(async () => view.querySelector<HTMLButtonElement>('[role="alert"] button')?.click());
  expect(view.querySelector('[role="alert"]')).toBeNull();
  expect(view.querySelector('[data-testid="state"]')?.textContent).toBe("ready");
});

test("a failed acceptance is shown where the key is entered", async () => {
  load.mockResolvedValue(plain);
  accept.mockRejectedValue(new Error("Acceptance failed"));
  const view = await render();
  await act(async () =>
    [...view.querySelectorAll("button")].find((button) => button.textContent === "Accept")?.click(),
  );
  expect(view.querySelector('[role="alert"]')?.textContent).toContain("Acceptance failed");
});

test("a read failing after the form closes does not report an error", async () => {
  let reject: (error: Error) => void = () => undefined;
  load.mockReturnValue(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  await render();
  await act(() => root?.unmount());
  root = undefined;
  await act(async () => reject(new Error("late failure")));
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("a read succeeding after the form closes does not update it", async () => {
  let resolve: (value: SecretStorageStatus) => void = () => undefined;
  load.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await render();
  await act(() => root?.unmount());
  root = undefined;
  await act(async () => resolve(safe));
  expect(container.textContent).toBe("");
});
