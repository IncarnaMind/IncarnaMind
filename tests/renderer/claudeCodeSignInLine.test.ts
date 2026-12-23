import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeCodeInstallState } from "../../src/core/api";
import { messages } from "../../src/shared/i18n/en/agents/install";
import { messages as setup } from "../../src/shared/i18n/en/setupPage";

let changed: (state: ClaudeCodeInstallState) => void = () => undefined;
let already: ClaudeCodeInstallState = { kind: "idle" };
const openClaudeCodeSignIn = vi.fn(async () => ({ kind: "awaiting-sign-in" as const }));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: (event: string, listener: (state: ClaudeCodeInstallState) => void) => {
      if (event === "claudeCodeInstall.changed") changed = listener;
      return () => undefined;
    },
    getClaudeCodeInstallState: async () => already,
    getClaudeCodeInstallAvailability: async () => ({
      supported: true,
      installed: true,
      cliAgentPresent: true,
      directory: "",
    }),
    openClaudeCodeSignIn: () => openClaudeCodeSignIn(),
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

const PROBLEM_AT = "2026-12-23T10:00:00.000Z";

describe("the line that says Claude Code isn't signed in", () => {
  let container: HTMLElement;
  let root: Root;

  const show = async (at: string) => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const { useClaudeCodeSignIn } = await import("../../src/renderer/src/useClaudeCodeSignIn");
    function Line() {
      const signIn = useClaudeCodeSignIn(true, "sign-in", PROBLEM_AT);
      return createElement("p", null, `${signIn?.words ?? "-"}|${signIn?.action?.label ?? "-"}`);
    }
    await act(async () => root.render(createElement(Line)));
  };

  beforeEach(async () => {
    already = { kind: "idle" };
    await show("2026-12-23T09:00:00.000Z");
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const becomes = async (at: string, state: ClaudeCodeInstallState) => {
    vi.setSystemTime(at);
    await act(async () => changed(state));
    return container.textContent;
  };

  it("says where the sign-in stands, and what to do next at each step", async () => {
    expect(container.textContent).toBe("-|Sign in");
    expect(await becomes("2026-12-23T10:01:00.000Z", { kind: "awaiting-sign-in" })).toBe(
      `${setup["setupPage.ai.install.signIn"]}|${messages["agents.install.signIn.reopen"]}`,
    );
    expect(
      await becomes("2026-12-23T10:02:00.000Z", { kind: "failed", reason: "sign-in-failed" }),
    ).toBe(
      `${messages["agents.install.failed.signIn"]}|${messages["agents.install.signIn.reopen"]}`,
    );
    expect(await becomes("2026-12-23T10:03:00.000Z", { kind: "no-plan" })).toBe(
      `${messages["agents.install.noPlan.title"]}|${messages["agents.install.noPlan.tryOther"]}`,
    );
    expect(await becomes("2026-12-23T10:04:00.000Z", { kind: "signed-in" })).toBe(
      `${messages["agents.install.signIn.signedIn"]}|-`,
    );
  });

  it("offers Sign in when the last sign-in ended before the problem came", async () => {
    expect(await becomes("2026-12-23T09:30:00.000Z", { kind: "signed-in" })).toBe("-|Sign in");
    expect(await becomes("2026-12-23T09:40:00.000Z", { kind: "no-plan" })).toBe("-|Sign in");
  });

  it("offers Sign in when the window opens after an earlier sign-in", async () => {
    await act(async () => root.unmount());
    container.remove();
    already = { kind: "signed-in" };
    await show("2026-12-23T11:00:00.000Z");
    expect(container.textContent).toBe("-|Sign in");
  });
});
