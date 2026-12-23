import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeCodeInstallAvailability, ClaudeCodeInstallState } from "../../src/core/api";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type Listener = (payload: unknown) => void;

interface FakeCore {
  listeners: Map<string, Set<Listener>>;
  emit(event: string, payload: unknown): void;
  getClaudeCodeInstallAvailability: ReturnType<
    typeof vi.fn<() => Promise<ClaudeCodeInstallAvailability>>
  >;
  getClaudeCodeInstallState: ReturnType<typeof vi.fn<() => Promise<ClaudeCodeInstallState>>>;
  installClaudeCode: ReturnType<typeof vi.fn<() => Promise<ClaudeCodeInstallState>>>;
  openClaudeCodeSignIn: ReturnType<typeof vi.fn<() => Promise<ClaudeCodeInstallState>>>;
  checkClaudeCodeAuth: ReturnType<typeof vi.fn<() => Promise<ClaudeCodeInstallState>>>;
  cancelClaudeCodeInstall: ReturnType<typeof vi.fn<() => Promise<ClaudeCodeInstallState>>>;
  resetClaudeCodeInstall: ReturnType<typeof vi.fn<() => Promise<ClaudeCodeInstallState>>>;
  on(event: string, listener: Listener): () => void;
}

const DEFAULT_AVAILABILITY: ClaudeCodeInstallAvailability = {
  supported: true,
  installed: false,
  updatable: false,
  cliAgentPresent: false,
  directory: "~/.local/bin",
};

function createFakeCore(): FakeCore {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
    emit(event, payload) {
      for (const listener of listeners.get(event) ?? []) listener(payload);
    },
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    getClaudeCodeInstallAvailability: vi.fn(async () => DEFAULT_AVAILABILITY),
    getClaudeCodeInstallState: vi.fn(async () => ({ kind: "idle" as const })),
    installClaudeCode: vi.fn(async () => ({
      kind: "installing" as const,
      stage: "downloading" as const,
      directory: "~/.local/bin",
    })),
    openClaudeCodeSignIn: vi.fn(async () => ({ kind: "awaiting-sign-in" as const })),
    checkClaudeCodeAuth: vi.fn(async () => ({ kind: "awaiting-sign-in" as const, notYet: true })),
    cancelClaudeCodeInstall: vi.fn(async () => ({ kind: "idle" as const })),
    resetClaudeCodeInstall: vi.fn(async () => ({ kind: "idle" as const })),
  };
}

let fakeCore: FakeCore = createFakeCore();

vi.mock("../../src/renderer/src/core", () => ({
  get core() {
    return fakeCore;
  },
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: {
    getState: () => ({
      reportError: vi.fn(),
      openSettings: vi.fn(),
    }),
  },
}));

const dom = new DOMParser().parseFromString("<html><head></head><body></body></html>", "text/html");
Object.assign(globalThis, {
  document: dom,
  window: dom.defaultView,
  HTMLElement: dom.defaultView.HTMLElement,
  Element: dom.defaultView.Element,
  Node: dom.defaultView.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
});

describe("claudeCodeInstall renderer store", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    vi.resetModules();
    fakeCore = createFakeCore();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("keeps a fast failure event when installClaudeCode() resolves later with its initial installing state", async () => {
    const mod = await import("../../src/renderer/src/claudeCodeInstall");
    const installReply = deferred<ClaudeCodeInstallState>();
    fakeCore.installClaudeCode.mockImplementation(() => {
      fakeCore.emit("claudeCodeInstall.changed", {
        kind: "installing",
        stage: "downloading",
        directory: "~/.local/bin",
      });
      fakeCore.emit("claudeCodeInstall.changed", {
        kind: "failed",
        reason: "network",
      });
      return installReply.promise;
    });

    function Probe() {
      const state = mod.useClaudeCodeInstallState();
      return createElement("div", {
        "data-testid": "state",
        "data-kind": state.kind,
        "data-reason": state.kind === "failed" ? state.reason : "",
      });
    }

    await act(async () => {
      root.render(createElement(Probe));
    });

    let call: Promise<void>;
    await act(async () => {
      call = mod.startClaudeCodeInstall();
    });

    const node = container.querySelector('[data-testid="state"]');
    expect(node?.getAttribute("data-kind")).toBe("failed");
    expect(node?.getAttribute("data-reason")).toBe("network");

    await act(async () => {
      installReply.resolve({
        kind: "installing",
        stage: "downloading",
        directory: "~/.local/bin",
      });
      await call;
    });

    expect(node?.getAttribute("data-kind")).toBe("failed");
    expect(node?.getAttribute("data-reason")).toBe("network");
  });

  it("keeps a fast awaiting-sign-in event when installClaudeCode() resolves later with installing", async () => {
    const mod = await import("../../src/renderer/src/claudeCodeInstall");
    const installReply = deferred<ClaudeCodeInstallState>();
    fakeCore.installClaudeCode.mockImplementation(() => {
      fakeCore.emit("claudeCodeInstall.changed", {
        kind: "installing",
        stage: "downloading",
        directory: "~/.local/bin",
      });
      fakeCore.emit("claudeCodeInstall.changed", { kind: "awaiting-sign-in" });
      return installReply.promise;
    });

    function Probe() {
      const state = mod.useClaudeCodeInstallState();
      return createElement("div", { "data-testid": "state", "data-kind": state.kind });
    }

    await act(async () => {
      root.render(createElement(Probe));
    });

    let call: Promise<void>;
    await act(async () => {
      call = mod.startClaudeCodeInstall();
    });
    await act(async () => {
      installReply.resolve({
        kind: "installing",
        stage: "downloading",
        directory: "~/.local/bin",
      });
      await call;
    });

    expect(container.querySelector('[data-testid="state"]')?.getAttribute("data-kind")).toBe(
      "awaiting-sign-in",
    );
  });

  it("keeps a fast sign-in outcome when openClaudeCodeSignIn() resolves later with awaiting-sign-in", async () => {
    const mod = await import("../../src/renderer/src/claudeCodeInstall");
    const signInReply = deferred<ClaudeCodeInstallState>();
    fakeCore.openClaudeCodeSignIn.mockImplementation(() => {
      fakeCore.emit("claudeCodeInstall.changed", { kind: "awaiting-sign-in" });
      fakeCore.emit("claudeCodeInstall.changed", { kind: "failed", reason: "sign-in-failed" });
      return signInReply.promise;
    });

    function Probe() {
      const state = mod.useClaudeCodeInstallState();
      return createElement("div", {
        "data-testid": "state",
        "data-kind": state.kind,
        "data-reason": state.kind === "failed" ? state.reason : "",
      });
    }

    await act(async () => {
      root.render(createElement(Probe));
    });

    let call: Promise<void>;
    await act(async () => {
      call = mod.openClaudeCodeSignIn();
    });
    await act(async () => {
      signInReply.resolve({ kind: "awaiting-sign-in" });
      await call;
    });

    const node = container.querySelector('[data-testid="state"]');
    expect(node?.getAttribute("data-kind")).toBe("failed");
    expect(node?.getAttribute("data-reason")).toBe("sign-in-failed");
  });

  it("does not let a slow initial getClaudeCodeInstallState() overwrite a newer event", async () => {
    const mod = await import("../../src/renderer/src/claudeCodeInstall");
    const initialRead = deferred<ClaudeCodeInstallState>();
    fakeCore.getClaudeCodeInstallState.mockImplementation(() => initialRead.promise);

    function Probe() {
      const state = mod.useClaudeCodeInstallState();
      return createElement("div", { "data-testid": "state", "data-kind": state.kind });
    }

    await act(async () => {
      root.render(createElement(Probe));
    });

    await act(async () => {
      fakeCore.emit("claudeCodeInstall.changed", {
        kind: "installing",
        stage: "downloading",
        directory: "~/.local/bin",
      });
    });
    await act(async () => {
      initialRead.resolve({ kind: "idle" });
      await initialRead.promise;
    });

    expect(container.querySelector('[data-testid="state"]')?.getAttribute("data-kind")).toBe(
      "installing",
    );
  });

  it("still applies the returned state when no event arrived during the call", async () => {
    const mod = await import("../../src/renderer/src/claudeCodeInstall");

    function Probe() {
      const state = mod.useClaudeCodeInstallState();
      return createElement("div", { "data-testid": "state", "data-kind": state.kind });
    }

    await act(async () => {
      root.render(createElement(Probe));
    });
    await act(async () => {
      await mod.startClaudeCodeInstall();
    });

    expect(container.querySelector('[data-testid="state"]')?.getAttribute("data-kind")).toBe(
      "installing",
    );
  });

  it("ignores an older overlapping availability read that finishes after a newer one", async () => {
    const mod = await import("../../src/renderer/src/claudeCodeInstall");
    const first = deferred<ClaudeCodeInstallAvailability>();
    const second = deferred<ClaudeCodeInstallAvailability>();
    fakeCore.getClaudeCodeInstallAvailability
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    function Probe() {
      const availability = mod.useClaudeCodeInstallAvailability();
      return createElement("div", {
        "data-testid": "avail",
        "data-installed": String(availability?.installed ?? "null"),
      });
    }

    await act(async () => {
      root.render(createElement(Probe));
    });

    await act(async () => {
      mod.refreshClaudeCodeInstallAvailability();
      second.resolve({ ...DEFAULT_AVAILABILITY, installed: true, cliAgentPresent: true });
      await second.promise;
    });
    await act(async () => {
      first.resolve(DEFAULT_AVAILABILITY);
      await first.promise;
    });

    expect(container.querySelector('[data-testid="avail"]')?.getAttribute("data-installed")).toBe(
      "true",
    );
  });

  it("ignores stale replies on checkClaudeCodeAuth, cancelClaudeCodeInstall, and resetClaudeCodeInstall when a newer event arrives", async () => {
    const mod = await import("../../src/renderer/src/claudeCodeInstall");
    function Probe() {
      const state = mod.useClaudeCodeInstallState();
      return createElement("div", { "data-testid": "state", "data-kind": state.kind });
    }
    await act(async () => {
      root.render(createElement(Probe));
    });

    const authReply = deferred<ClaudeCodeInstallState>();
    fakeCore.checkClaudeCodeAuth.mockImplementationOnce(() => {
      fakeCore.emit("claudeCodeInstall.changed", { kind: "signed-in" });
      return authReply.promise;
    });
    let call: Promise<void>;
    await act(async () => {
      call = mod.checkClaudeCodeAuth();
    });
    await act(async () => {
      authReply.resolve({ kind: "awaiting-sign-in", notYet: true });
      await call;
    });
    expect(container.querySelector('[data-testid="state"]')?.getAttribute("data-kind")).toBe(
      "signed-in",
    );

    const cancelReply = deferred<ClaudeCodeInstallState>();
    fakeCore.cancelClaudeCodeInstall.mockImplementationOnce(() => {
      fakeCore.emit("claudeCodeInstall.changed", { kind: "failed", reason: "local-mode" });
      return cancelReply.promise;
    });
    await act(async () => {
      call = mod.cancelClaudeCodeInstall();
    });
    await act(async () => {
      cancelReply.resolve({ kind: "idle" });
      await call;
    });
    expect(container.querySelector('[data-testid="state"]')?.getAttribute("data-kind")).toBe(
      "failed",
    );

    const resetReply = deferred<ClaudeCodeInstallState>();
    fakeCore.resetClaudeCodeInstall.mockImplementationOnce(() => {
      fakeCore.emit("claudeCodeInstall.changed", {
        kind: "installing",
        stage: "downloading",
        directory: "~/.local/bin",
      });
      return resetReply.promise;
    });
    await act(async () => {
      call = mod.resetClaudeCodeInstall();
    });
    await act(async () => {
      resetReply.resolve({ kind: "idle" });
      await call;
    });
    expect(container.querySelector('[data-testid="state"]')?.getAttribute("data-kind")).toBe(
      "installing",
    );
  });
});
