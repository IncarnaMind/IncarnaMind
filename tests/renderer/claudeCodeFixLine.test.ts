import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeCodeInstallState } from "../../src/core/api";
import { messages } from "../../src/shared/i18n/en/agents/install";
import { messages as setup } from "../../src/shared/i18n/en/setupPage";

let changed: (state: ClaudeCodeInstallState) => void = () => undefined;
let already: ClaudeCodeInstallState = { kind: "idle" };
let updatable = true;
const openClaudeCodeSignIn = vi.fn(async () => ({ kind: "awaiting-sign-in" as const }));

const installClaudeCode = vi.fn(async (_options: unknown) => ({
  kind: "installing" as const,
  stage: "downloading" as const,
  directory: "",
}));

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
      updatable,
      cliAgentPresent: true,
      directory: "",
    }),
    openClaudeCodeSignIn: () => openClaudeCodeSignIn(),
    installClaudeCode: (options: unknown) => installClaudeCode(options),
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

describe("the line that says what Claude Code needs", () => {
  let container: HTMLElement;
  let root: Root;
  let press: (() => void) | undefined;

  const show = async (at: string, need: "sign-in" | "update" = "sign-in") => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const { useClaudeCodeFix } = await import("../../src/renderer/src/useClaudeCodeFix");
    function Line() {
      const fix = useClaudeCodeFix(need, "line", PROBLEM_AT);
      press = fix?.action?.onClick as (() => void) | undefined;
      const instead = fix?.instead ? `|${fix.instead.label}` : "";
      return createElement(
        "p",
        null,
        `${fix?.words ?? "-"}|${fix?.action?.label ?? "-"}${instead}`,
      );
    }
    await act(async () => root.render(createElement(Line)));
  };

  beforeEach(async () => {
    already = { kind: "idle" };
    updatable = true;
    vi.stubGlobal("navigator", { onLine: true, languages: ["en"] });
    await show("2026-12-23T09:00:00.000Z");
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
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
      `${messages["agents.install.failed.noPlan"]}|${messages["agents.install.noPlan.tryOther"]}|${messages["agents.install.useAnother"]}`,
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

  // protects=a check refused as signed out after an earlier sign-in in the same open window still offers Sign in (#5055); fails_when=a problem without a time counts from when its line was first drawn
  it("offers Sign in when the problem comes after a sign-in this window saw", async () => {
    await act(async () => root.unmount());
    const { useClaudeCodeFix } = await import("../../src/renderer/src/useClaudeCodeFix");
    function Line({ need }: { need: "sign-in" | null }) {
      const fix = useClaudeCodeFix(need, "line");
      return createElement("p", null, `${fix?.words ?? "-"}|${fix?.action?.label ?? "-"}`);
    }
    root = createRoot(container);
    await act(async () => root.render(createElement(Line, { need: null })));
    await becomes("2026-12-23T12:00:00.000Z", { kind: "signed-in" });
    vi.setSystemTime("2026-12-23T12:05:00.000Z");
    await act(async () => root.render(createElement(Line, { need: "sign-in" })));
    expect(container.textContent).toBe("-|Sign in");
  });

  const reopenFor = async (need: "sign-in" | "update") => {
    await act(async () => root.unmount());
    container.remove();
    await show("2026-12-23T10:00:30.000Z", need);
  };

  it("updates a copy that is too old, and says how that goes", async () => {
    await reopenFor("update");
    expect(container.textContent).toBe(`-|${messages["agents.install.update"]}`);
    vi.setSystemTime("2026-12-23T10:01:00.000Z");
    await act(async () => press?.());
    expect(installClaudeCode).toHaveBeenCalledWith({ update: true });
    expect(container.textContent).toBe(
      `${messages["agents.install.update.running"]}|${messages["agents.install.progress.cancel"]}`,
    );
    expect(await becomes("2026-12-23T10:02:00.000Z", { kind: "signed-in" })).toBe(
      `${messages["agents.install.update.done"]}|-`,
    );
  });

  it("offers no update of a copy its installer didn't put there", async () => {
    updatable = false;
    await reopenFor("update");
    expect(container.textContent).toBe("-|-");
  });

  it("blames the User's connection only when there is none", async () => {
    await reopenFor("update");
    const failed = { kind: "failed", reason: "network" } as const;
    const next = `${messages["agents.install.failed.retry"]}|${messages["agents.install.useAnother"]}`;
    expect(await becomes("2026-12-23T10:01:00.000Z", failed)).toBe(
      `${messages["agents.install.failed.blocked"]}|${next}`,
    );
    vi.stubGlobal("navigator", { onLine: false, languages: ["en"] });
    expect(await becomes("2026-12-23T10:02:00.000Z", { ...failed })).toBe(
      `${messages["agents.install.failed.network"]}|${next}`,
    );
  });

  it("offers Git for Windows and Try again when missing Git Bash stops sign-in or update", async () => {
    const { messages: zhInstall } = await import("../../src/shared/i18n/zh-CN/agents/install");
    await reopenFor("sign-in");
    expect(await becomes("2026-12-23T10:01:00.000Z", { kind: "failed", reason: "git-bash" })).toBe(
      `${messages["agents.install.failed.gitBash"]}|${messages["agents.install.failed.retry"]}|${messages["agents.install.failed.gitBashLink"]}`,
    );
    expect(zhInstall["agents.install.failed.gitBash"]).toBe(
      "Claude Code 需要先安装 Git for Windows。安装后再试一次。",
    );
  });
});
