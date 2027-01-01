import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement, type RefObject, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiClient, OwnAiModel, OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent } from "../../src/core/api";
import { errorForWindow } from "../../src/shared/errorWording";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";

const dirs: string[] = [];
const cores: ReturnType<typeof startCore>[] = [];
let root: Root | null = null;
let container: HTMLElement | null = null;
let savedGlobals: Record<string, unknown> = {};

const CLAUDE_MODELS: OwnAiModel[] = [
  {
    value: "sonnet",
    resolvedModel: "claude-sonnet-5-5",
    displayName: "Sonnet 5.5",
    description: "Balanced",
  },
  {
    value: "haiku",
    resolvedModel: "claude-haiku-5-5",
    displayName: "Haiku 5.5",
    description: "Fast",
  },
];

const CODEX_MODELS: OwnAiModel[] = [
  {
    value: "gpt-6.2-sol",
    resolvedModel: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    description: "Default",
  },
  {
    value: "gpt-6-luna",
    resolvedModel: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    description: "Fast",
  },
];

function restoreGlobals() {
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    }
  }
  savedGlobals = {};
}

function installDom(core: ReturnType<typeof startCore>) {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const view = document.defaultView;
  const openPopovers = new WeakSet<Element>();
  const origMatches = view.Element.prototype.matches;
  Object.assign(view.Element.prototype, {
    matches(this: Element, selector: string) {
      if (selector === ":popover-open") return openPopovers.has(this);
      return origMatches.call(this, selector);
    },
  });
  Object.assign(view.HTMLElement.prototype, {
    getClientRects: () => [{ width: 100, height: 20 }],
    setSelectionRange: () => undefined,
    showPopover(this: HTMLElement) {
      if (openPopovers.has(this)) return;
      openPopovers.add(this);
      const before = Object.assign(new view.Event("beforetoggle"), {
        newState: "open",
        oldState: "closed",
      });
      this.dispatchEvent(before);
    },
    hidePopover(this: HTMLElement) {
      openPopovers.delete(this);
    },
    togglePopover(this: HTMLElement) {
      if (openPopovers.has(this)) (this as HTMLElement & { hidePopover(): void }).hidePopover();
      else (this as HTMLElement & { showPopover(): void }).showPopover();
    },
  });
  const openMenu = (testId: string) => {
    const menu = document.querySelector(`[data-testid="${testId}"]`) as
      | (HTMLElement & { showPopover(): void })
      | null;
    menu?.showPopover();
  };
  const bridge = new Proxy(core, {
    get: (target, prop) => {
      if (prop in target) {
        const value = target[prop as keyof typeof target];
        return typeof value === "function" ? value.bind(target) : value;
      }
      return () => Promise.resolve(undefined);
    },
  });
  Object.assign(view, {
    incarnamind: bridge,
    incarnamindFiles: bridge,
    reportError: () => undefined,
  });
  const nextGlobals: Record<string, unknown> = {
    document,
    window: view,
    HTMLElement: view.HTMLElement,
    HTMLTextAreaElement: view.HTMLTextAreaElement,
    Element: view.Element,
    Event: view.Event,
    CustomEvent: view.CustomEvent,
    Node: view.Node,
    MutationObserver: view.MutationObserver,
    getComputedStyle: () => ({
      paddingTop: "0px",
      paddingBottom: "0px",
      paddingLeft: "0px",
      paddingRight: "0px",
      gap: "0px",
      columnGap: "0px",
      rowGap: "0px",
      maxHeight: "none",
      display: "",
    }),
    navigator: { languages: ["en-US"], language: "en-US", userAgent: "mac" },
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    CSS: { escape: (value: string) => value },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  restoreGlobals();
  for (const [key, value] of Object.entries(nextGlobals)) {
    savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  const host = document.createElement("div", undefined) as HTMLElement;
  container = host;
  document.body.appendChild(host);
  return { document, view, openMenu };
}

function makeRunner() {
  const runs: { client: OwnAiClient; model?: string; mode?: string }[] = [];
  let onRun:
    | ((
        request: Parameters<OwnAiRunner["run"]>[0],
      ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>)
    | null = null;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    run: async (request) => {
      runs.push({
        client: request.client,
        ...(request.model !== undefined && { model: request.model }),
        ...(request.modes?.start !== undefined && { mode: request.modes.start }),
      });
      if (onRun) return onRun(request);
      if (request.client === "claude-code") {
        if (request.listModels) request.progress?.({ kind: "models", models: CLAUDE_MODELS });
        request.progress?.({ kind: "mode", mode: request.modes?.start ?? "default" });
        request.progress?.({
          kind: "model",
          model: request.model === "haiku" ? "claude-haiku-5-5" : "claude-sonnet-5-5",
        });
      } else {
        if (request.listModels) request.progress?.({ kind: "models", models: CODEX_MODELS });
        request.progress?.({ kind: "model", model: request.model ?? "gpt-6.2-sol" });
      }
      return { kind: "finished", reply: `Reply from ${request.client}.` };
    },
    purge: async () => true,
  };
  return {
    adapter,
    runs,
    setOnRun: (fn: typeof onRun) => {
      onRun = fn;
    },
  };
}

async function flush(rounds = 5) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function createEnv() {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  dirs.push(dataDir, home, applications, commands, tempDir);
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(join(home, ".claude.json"), "{}\n");
  await writeFile(join(home, ".codex", "config.toml"), "\n");
  const shim = await buildAgentShim();
  const run = makeRunner();

  const startHost = async () => {
    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: run.adapter,
      agents: {
        ...(await agentsAdapter(dataDir)),
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });
    cores.push(core);
    const turns: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => {
      if (event.state !== "working") turns.push(event);
    });
    const waitForTurns = async (count: number) => {
      const deadline = Date.now() + 5_000;
      while (turns.length < count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(turns.length).toBeGreaterThanOrEqual(count);
    };

    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    vi.resetModules();
    const { openMenu } = installDom(core);
    const noteAskInputPath = "../../src/renderer/src/components/noteAsk/NoteAskInput";
    const { NoteAskInput } = (await import(noteAskInputPath)) as {
      NoteAskInput: ComponentType<{
        mindId: string;
        conversationId: string | null;
        noteTitle: string;
        workingMindId?: string | null;
        workingNoteTitle?: string;
        words: string;
        onWords(words: string): void;
        quote: string;
        onWholeNote(): void;
        working: boolean;
        onSend(): void;
        onStop(): void;
        onKeyDown(): void;
        carry: RefObject<null>;
      }>;
    };
    const { askInNote, listen, useActiveConversation } = await import(
      "../../src/renderer/src/ownAiInNote"
    );
    const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");
    const { useAppStore } = await import("../../src/renderer/src/store");
    listen();

    function Harness({
      mindId,
      noteTitle = "Test note",
      forcedWorking,
      forcedWorkingMindId,
    }: {
      mindId: string;
      noteTitle?: string;
      forcedWorking?: boolean;
      forcedWorkingMindId?: string | null;
    }) {
      const active = useActiveConversation(mindId);
      const carry = useRef(null);
      const working = forcedWorking ?? active.ask?.state === "working";
      const workingMindId =
        forcedWorkingMindId !== undefined
          ? forcedWorkingMindId
          : working
            ? (active.ask?.mindId ?? null)
            : null;
      return createElement(NoteAskInput, {
        mindId,
        conversationId: active.conversationId,
        noteTitle,
        workingMindId,
        workingNoteTitle: "First note",
        words: "Ask from box",
        onWords: () => undefined,
        quote: "",
        onWholeNote: () => undefined,
        working,
        onSend: () => {
          void askInNote(
            mindId,
            { words: "Ask from box", quote: "", caret: "", selection: null },
            { conversationId: active.conversationId },
          );
        },
        onStop: () => undefined,
        onKeyDown: () => undefined,
        carry,
      });
    }

    return {
      core,
      run,
      turns,
      waitForTurns,
      Harness,
      preloadAgentsToAsk,
      askInNote,
      openMenu,
      useAppStore,
    };
  };

  return { run, startHost };
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  restoreGlobals();
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("NoteAskInput AI program control and persisted models (#4442)", () => {
  // protects=zero programs shows no AI label; one program shows plain text alone when never run, shows the saved model and a mode picker on Your setting immediately after restart, and keeps both visible in en and zh-CN (#4442, #4392); fails_when=plain text renders as a button, never-run program shows model/mode, restart hides the saved model or the mode picker, or shows the saved mode as if it were live
  it("renders zero and one connected program across never-run, live, restart, and en/zh-CN", async () => {
    const env = await createEnv();
    const first = await env.startHost();
    const note = await first.core.createMind({ title: "Single AI note" });
    await first.preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing container");
    root = createRoot(container);

    // 0 connected programs: no AI name, no model, no mode.
    await act(async () => {
      root?.render(createElement(first.Harness, { mindId: note.id }));
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-agent-only"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-ask-agent"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-ask-model"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-ask-mode-choice"]')).toBeNull();

    // 1 connected program, never run: plain text AI name alone.
    await first.core.setOwnAiProgram("claude-code", true);
    await act(async () => {
      await first.preloadAgentsToAsk(note.id);
    });
    await flush();
    const plain = container.querySelector('[data-testid="note-ask-agent-only"]') as HTMLElement;
    expect(plain).not.toBeNull();
    expect(plain.tagName).toBe("SPAN");
    expect(plain.textContent).toBe("Claude Code");
    expect(plain.getAttribute("title")).toBe("AI for this note’s conversation: Claude Code");
    expect(plain.querySelector(".note-ask-agent-mark")).not.toBeNull();
    expect(plain.querySelector(".note-ask-agent-chevron--hidden")).not.toBeNull();
    expect(container.querySelector('[data-testid="note-ask-agent"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-ask-model"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-ask-mode-choice"]')).toBeNull();

    // Run once, choose Haiku 5.5, then restart core + renderer.
    const sendBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await first.waitForTurns(1);
    await flush();
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toBe(
      "Sonnet 5.5",
    );
    expect(container.querySelector('[data-testid="note-ask-mode-choice"]')?.textContent).toBe(
      "Asks first",
    );

    await act(async () => {
      first.openMenu("note-ask-models");
    });
    await flush(2);
    const haiku = [...container.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Haiku 5.5"),
    ) as HTMLElement;
    await act(async () => {
      haiku.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toBe(
      "Haiku 5.5",
    );

    first.core.close();

    // Restart: before any request runs, AI plain text and saved model (Haiku 5.5) show; the mode says
    // Your setting, as the saved one may be out of date (#4392).
    const second = await env.startHost();
    await second.preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing container after restart");
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(second.Harness, { mindId: note.id }));
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-agent-only"]')?.textContent).toBe(
      "Claude Code",
    );
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toBe(
      "Haiku 5.5",
    );
    expect(container.querySelector('[data-testid="note-ask-mode-choice"]')?.textContent).toBe(
      "Your setting",
    );
    await act(async () => {
      second.openMenu("note-ask-modes");
    });
    await flush(2);
    const ticked = [
      ...container.querySelectorAll('[data-testid="note-ask-modes"] [role="menuitemradio"]'),
    ].filter((row) => row.getAttribute("aria-checked") === "true");
    expect(ticked.map((row) => row.getAttribute("data-testid"))).toEqual(["note-ask-mode-yours"]);
    await act(async () => {
      (ticked[0] as HTMLElement).click();
    });
    await flush();
    expect(await second.core.noteModels(note.id, null)).toMatchObject({
      mode: null,
      chosen: false,
      yours: true,
    });

    // Simplified Chinese strings.
    const zhSettings = { ...(await second.core.getSettings()), language: "zh-CN" as const };
    await act(async () => {
      second.useAppStore.setState({ settings: zhSettings });
    });
    await flush();
    expect(
      container.querySelector('[data-testid="note-ask-agent-only"]')?.getAttribute("title"),
    ).toBe("这篇笔记的对话所用的 AI：Claude Code");
    expect(container.querySelector('[data-testid="note-ask-mode-choice"]')?.textContent).toBe(
      "你的设置",
    );
  });

  // protects=two connected programs render a popover button switching the Note, models, and sends; folder restrictions and disconnecting a chosen program fall back to plain text; while a request runs here name and model are disabled while another Note can switch programs (#4442); fails_when=switcher fails to switch sends/models, shows an unreadable program, or blocks switching on another Note while one runs elsewhere
  it("switches between two connected programs, handles folder limits, removal, and busy states in en and zh-CN", async () => {
    const env = await createEnv();
    const host = await env.startHost();
    const sharedFolder = await host.core.createLibraryGroup({ name: "Shared", description: "" });
    const privateFolder = await host.core.createLibraryGroup({ name: "Private", description: "" });
    const note1 = await host.core.createMind({ title: "First note", folderId: sharedFolder.id });
    const note2 = await host.core.createMind({ title: "Second note", folderId: sharedFolder.id });
    const privateNote = await host.core.createMind({
      title: "Private note",
      folderId: privateFolder.id,
    });

    await host.core.setOwnAiProgram("codex", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await host.core.setOwnAiProgram("claude-code", true);
    const pairings = (await host.core.getAgents()).pairings;
    const claudeId = pairings.find((p) => p.client === "claude-code")?.id ?? "";
    const codexId = pairings.find((p) => p.client === "codex")?.id ?? "";
    // Restrict Codex to Shared folder only.
    await host.core.updateAgent(codexId, { folderIds: [sharedFolder.id] });

    // Warm Claude only; Codex has never run.
    await host.core.askInNote({ mindId: note1.id, pairingId: claudeId, words: "Warm Claude" });
    await host.waitForTurns(1);

    await host.preloadAgentsToAsk(note1.id);
    await host.preloadAgentsToAsk(note2.id);
    await host.preloadAgentsToAsk(privateNote.id);

    if (!container) throw new Error("Missing container");
    root = createRoot(container);

    // Private note can only be read by Claude: plain text, no switcher button.
    await act(async () => {
      root?.render(createElement(host.Harness, { mindId: privateNote.id, noteTitle: "Private" }));
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-agent-only"]')?.textContent).toBe(
      "Claude Code",
    );
    expect(container.querySelector('[data-testid="note-ask-agent"]')).toBeNull();

    // Shared note1: both Claude and Codex can read it -> switcher button with popover menu.
    await act(async () => {
      root?.render(createElement(host.Harness, { mindId: note1.id, noteTitle: "First note" }));
    });
    await flush();
    const agentBtn = container.querySelector('[data-testid="note-ask-agent"]') as HTMLButtonElement;
    expect(agentBtn).not.toBeNull();
    expect(agentBtn.getAttribute("aria-haspopup")).toBe("menu");
    expect(agentBtn.getAttribute("aria-label")).toBe(
      "AI for this note’s conversation: Claude Code",
    );
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toBe(
      "Sonnet 5.5",
    );

    // Open switcher popover and pick Codex (which has never run): name switches, model/mode hide.
    await act(async () => {
      host.openMenu("note-ask-agents");
    });
    await flush(2);
    const menu = container.querySelector('[data-testid="note-ask-agents"]') as HTMLElement;
    expect(menu.getAttribute("role")).toBe("menu");
    expect(menu.getAttribute("aria-label")).toBe("AI for this note’s conversation");
    const codexOpt = [...menu.querySelectorAll('[data-testid="note-ask-agent-option"]')].find(
      (el) => el.getAttribute("data-pairing-id") === codexId,
    ) as HTMLButtonElement;
    expect(codexOpt).toBeDefined();
    expect(codexOpt.getAttribute("role")).toBe("menuitemradio");
    expect(codexOpt.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      codexOpt.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-agent"]')?.textContent).toBe("Codex");
    expect(container.querySelector('[data-testid="note-ask-model"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-ask-mode-choice"]')).toBeNull();

    // Sending from note1 runs on Codex (the chosen AI, not the default).
    const sendBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await host.waitForTurns(2);
    await flush();
    expect(host.run.runs.at(-1)?.client).toBe("codex");
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toBe(
      "gpt-6.2-sol",
    );

    // While a request runs on note1, both AI button and model button show and are disabled.
    await act(async () => {
      root?.render(
        createElement(host.Harness, {
          mindId: note1.id,
          noteTitle: "First note",
          forcedWorking: true,
          forcedWorkingMindId: note1.id,
        }),
      );
    });
    await flush();
    const busyAgent = container.querySelector(
      '[data-testid="note-ask-agent"]',
    ) as HTMLButtonElement;
    const busyModel = container.querySelector(
      '[data-testid="note-ask-model"]',
    ) as HTMLButtonElement;
    expect(busyAgent.disabled).toBe(false);
    expect(busyAgent.getAttribute("aria-disabled")).toBe("true");
    expect(busyAgent.getAttribute("popovertarget")).toBeNull();
    expect(busyAgent.getAttribute("title")).toBe("The AI can be changed once this request ends");
    const enDescId = busyAgent.getAttribute("aria-describedby") ?? "";
    expect(enDescId).not.toBe("");
    expect(document.getElementById(enDescId)?.textContent).toBe(
      "The AI can be changed once this request ends",
    );
    expect(busyModel.disabled).toBe(true);

    // Simplified Chinese busy title, accessible description, and menu label.
    const zhSettings = { ...(await host.core.getSettings()), language: "zh-CN" as const };
    await act(async () => {
      host.useAppStore.setState({ settings: zhSettings });
    });
    await flush();
    expect(busyAgent.getAttribute("title")).toBe("这次请求结束后可以换 AI");
    const zhDescId = busyAgent.getAttribute("aria-describedby") ?? "";
    expect(zhDescId).not.toBe("");
    expect(document.getElementById(zhDescId)?.textContent).toBe("这次请求结束后可以换 AI");
    expect(
      container.querySelector('[data-testid="note-ask-agents"]')?.getAttribute("aria-label"),
    ).toBe("这篇笔记的对话所用的 AI");

    // While a request runs elsewhere (note1), viewing note2 lets the user switch note2's program.
    await act(async () => {
      root?.render(
        createElement(host.Harness, {
          mindId: note2.id,
          noteTitle: "Second note",
          forcedWorking: true,
          forcedWorkingMindId: note1.id,
        }),
      );
    });
    await flush();
    const note2Agent = container.querySelector(
      '[data-testid="note-ask-agent"]',
    ) as HTMLButtonElement;
    const note2Model = container.querySelector(
      '[data-testid="note-ask-model"]',
    ) as HTMLButtonElement;
    expect(note2Agent.disabled).toBe(false);
    expect(note2Agent.getAttribute("aria-disabled")).toBeNull();
    expect(note2Agent.getAttribute("aria-describedby")).toBeNull();
    expect(note2Model.disabled).toBe(true);

    // Removing the chosen program (Codex) while selected on note1 falls back to plain text Claude Code.
    await act(async () => {
      root?.render(createElement(host.Harness, { mindId: note1.id, noteTitle: "First note" }));
    });
    await flush();
    await host.core.disconnectAgent(codexId);
    await act(async () => {
      await host.preloadAgentsToAsk(note1.id);
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-agent"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-ask-agent-only"]')?.textContent).toBe(
      "Claude Code",
    );
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toBe(
      "Sonnet 5.5",
    );
  });

  // protects=a blank send passes the pairing shown in the box; if that program went missing since the list was read, the core refuses in plain words, the other program does not run, and the box's list refreshes (#4442); fails_when=the other program silently answers or the stale name stays in the box
  it("passes the shown pairing on a blank send, refuses plainly when it went missing, and refreshes the list", async () => {
    const env = await createEnv();
    const host = await env.startHost();
    const note = await host.core.createMind({ title: "Blank send note" });
    await host.core.setOwnAiProgram("claude-code", true);
    await host.core.setOwnAiProgram("codex", true);
    await host.preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing test container");
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(host.Harness, { mindId: note.id, noteTitle: "Blank send note" }));
    });
    await flush();

    const shownBtn = container.querySelector('[data-testid="note-ask-agent"]') as HTMLButtonElement;
    const shownId = shownBtn.getAttribute("data-agent-id") ?? "";
    const shownName = shownBtn.textContent ?? "";
    expect(shownId).not.toBe("");

    // Simulate a blank send racing ahead of `agents.changed`: disconnect on the core while the
    // renderer still holds the pre-disconnect cached list.
    const { useAskable } = await import("../../src/renderer/src/askYourAiStore");
    const beforeDisconnect = useAskable.getState();
    await host.core.disconnectAgent(shownId);
    useAskable.setState(beforeDisconnect, true);

    const { translate } = await import("../../src/shared/i18n");
    const { useNotices } = await import("../../src/renderer/src/notices");
    let caught: unknown = null;
    try {
      await host.askInNote(note.id, { words: "Hello", quote: "", caret: "", selection: null });
    } catch (error) {
      caught = error;
      host.useAppStore.getState().reportError(errorForWindow(error));
    }
    expect(caught).toMatchObject({
      wording: { key: "error.agent.notConnectedNamed", values: { agent: shownName } },
    });
    expect(translate("en", "error.agent.notConnectedNamed", { agent: shownName })).toBe(
      `${shownName} isn’t connected.`,
    );
    expect(translate("zh-CN", "error.agent.notConnectedNamed", { agent: shownName })).toBe(
      `${shownName} 尚未连接。`,
    );
    expect(useNotices.getState().errors).toHaveLength(1);
    expect(host.run.runs).toHaveLength(0);

    // The failed send triggered a refresh: only the other connected program now shows as plain text.
    await flush();
    expect(container.querySelector('[data-testid="note-ask-agent"]')).toBeNull();
    const remaining = container.querySelector('[data-testid="note-ask-agent-only"]');
    expect(remaining).not.toBeNull();
    expect(remaining?.textContent).not.toBe(shownName);

    // Sending again runs the remaining program and clears the stale refusal notice.
    await host.askInNote(note.id, { words: "Hello again", quote: "", caret: "", selection: null });
    await host.waitForTurns(1);
    expect(host.run.runs).toHaveLength(1);
    expect(useNotices.getState().errors).toHaveLength(0);
  });

  // protects=#4862 items 2 & 9: preferredAgentFor prefers chosen before active and respects last used; asking with one AI, connecting a second, and pressing New conversation keeps the note on the first AI; fails_when=New conversation switches the note to the newly connected AI or preference order regresses
  it("prefers chosen before active, respects last used, and keeps the first AI after connecting a second and pressing New conversation (#4862)", async () => {
    const { preferredAgentFor, activeAgentFor } = await import(
      "../../src/renderer/src/noteAskMissing"
    );
    const { selectConversation, startNewConversation, useNoteColumns } = await import(
      "../../src/renderer/src/noteConversations"
    );

    const freshSecond = { id: "p-new", lastUsedAt: null };
    const usedFirst = { id: "p-first", lastUsedAt: "2026-12-21T10:00:00.000Z" };
    const usedThird = { id: "p-third", lastUsedAt: "2026-12-21T09:00:00.000Z" };

    // 1. Chosen pairing wins over active pairing and over agents[0].
    expect(
      preferredAgentFor(
        [freshSecond, usedFirst, usedThird],
        "p-third",
        { "p-first": "conv-1" },
        { "p-first": true },
      )?.id,
    ).toBe("p-third");

    // 2. Without a chosen pairing, an active pairing wins over a brand-new unused unseeded pairing at agents[0].
    expect(
      preferredAgentFor([freshSecond, usedFirst], "", { "p-first": "conv-1" }, { "p-first": true })
        ?.id,
    ).toBe("p-first");

    // 3. When no chosen or unused-new override applies, last used (agents[0]) wins.
    const usedSecond = { id: "p-new", lastUsedAt: "2026-12-21T11:00:00.000Z" };
    expect(
      preferredAgentFor([usedSecond, usedFirst], "", { "p-first": "conv-1" }, { "p-first": true })
        ?.id,
    ).toBe("p-new");

    // 4. Ask with AI 1 -> connect AI 2 -> press New conversation: note still shows AI 1.
    useNoteColumns.setState({
      activeByPairing: {},
      selectedPairingByMind: {},
      seeded: {},
    });
    selectConversation("p-first", "conv-1", "mind-1");
    expect(activeAgentFor([freshSecond, usedFirst], "mind-1", useNoteColumns.getState())?.id).toBe(
      "p-first",
    );
    startNewConversation("p-first", "mind-1");
    expect(useNoteColumns.getState().activeByPairing["p-first"]).toBeNull();
    expect(activeAgentFor([freshSecond, usedFirst], "mind-1", useNoteColumns.getState())?.id).toBe(
      "p-first",
    );

    // Also works when AI 1 was hydrated as active without a prior selectedPairingByMind entry.
    useNoteColumns.setState({
      activeByPairing: { "p-first": "conv-hydrated" },
      selectedPairingByMind: {},
      seeded: { "p-first": true },
    });
    startNewConversation("p-first", "mind-2");
    expect(activeAgentFor([freshSecond, usedFirst], "mind-2", useNoteColumns.getState())?.id).toBe(
      "p-first",
    );
  });

  // protects=#4862: with a note pinned to AI A in this window and AI B running/queued in the foot (or in another note's running strip), pressing it selects AI B for that note so B's conversation opens instead of A's; fails_when=selectFootConversationIfNeeded or OtherNoteRunningLine calls selectConversation without mindId
  it("opens AI B's conversation from a foot queued line or other-note running strip when the note is pinned to AI A (#4862)", async () => {
    const env = await createEnv();
    const host = await env.startHost();
    const { activeAgentFor } = await import("../../src/renderer/src/noteAskMissing");
    const { selectConversation, useNoteColumns } = await import(
      "../../src/renderer/src/noteConversations"
    );
    const { selectFootConversationIfNeeded } = await import(
      "../../src/renderer/src/components/noteAsk/noteAskStop"
    );
    const { OtherNoteRunningLine } = await import(
      "../../src/renderer/src/components/noteAsk/OtherNoteRunningLine"
    );
    type NoteAsk = NonNullable<Parameters<typeof selectFootConversationIfNeeded>[0]>;

    const agents = [
      { id: "p-a", lastUsedAt: "2026-12-21T10:00:00.000Z" },
      { id: "p-b", lastUsedAt: "2026-12-21T09:00:00.000Z" },
    ];

    // 1. Note mind-1 pinned to AI A in this window, queued line of AI B in the foot: pressing it opens B's conversation.
    useNoteColumns.setState({
      activeByPairing: {},
      selectedPairingByMind: {},
      seeded: {},
    });
    selectConversation("p-a", "conv-a", "mind-1");
    expect(activeAgentFor(agents, "mind-1", useNoteColumns.getState())?.id).toBe("p-a");

    const footAskB: NoteAsk = {
      mindId: "mind-1",
      conversationId: "conv-b",
      turnId: "turn-b",
      pairingId: "p-b",
      agent: "Codex",
      state: "working",
      doing: null,
      startedAt: "2026-12-21T10:00:00.000Z",
      problem: null,
      versions: null,
      reply: "",
      citations: [],
      checkDoc: null,
      changed: 0,
      waiting: [],
      made: [],
      quiet: false,
      documentsFound: 0,
      questions: [],
      mode: null,
      queued: ["Queued follow-up"],
      held: [],
      asked: { words: "Queued follow-up", quote: "", caret: "", selection: null },
    };
    selectFootConversationIfNeeded(footAskB, "conv-b", "p-a", "conv-a");
    expect(activeAgentFor(agents, "mind-1", useNoteColumns.getState())?.id).toBe("p-b");
    expect(useNoteColumns.getState().activeByPairing["p-b"]).toBe("conv-b");

    // 2. OtherNoteRunningLine for AI B on mind-2 (pinned to AI A in this window): pressing opens B's conversation for mind-2.
    selectConversation("p-a", "conv-a-2", "mind-2");
    expect(activeAgentFor(agents, "mind-2", useNoteColumns.getState())?.id).toBe("p-a");
    host.useAppStore.setState({
      minds: [{ id: "mind-2", title: "Other note" }],
    } as never);
    if (!container) throw new Error("Missing test container");
    root = createRoot(container);
    const otherAskB: NoteAsk = {
      ...footAskB,
      mindId: "mind-2",
      conversationId: "conv-b-2",
      turnId: "turn-b-2",
    };
    await act(async () => {
      root?.render(createElement(OtherNoteRunningLine, { ask: otherAskB }));
    });
    const openBtn = container.querySelector(
      '[data-testid="note-ask-other-note-running-open"]',
    ) as HTMLButtonElement;
    expect(openBtn).not.toBeNull();
    await act(async () => {
      openBtn.click();
    });
    expect(activeAgentFor(agents, "mind-2", useNoteColumns.getState())?.id).toBe("p-b");
    expect(useNoteColumns.getState().activeByPairing["p-b"]).toBe("conv-b-2");
  });

  // protects=#4887: after a restart, pressing New conversation in one note leaves every other note's AI unchanged, and New conversation (menu, + button, ⌘K) and Send each pin the note's own mindId; fails_when=other notes jump to a newly connected unused AI or New conversation / Send omit mindId
  it("keeps other notes on the same AI after restart on New conversation, and pins mindId from menu, ⌘K, and Send (#4887)", async () => {
    const env = await createEnv();
    const host = await env.startHost();
    const noteA = await host.core.createMind({ title: "Note A" });
    const noteB = await host.core.createMind({ title: "Note B" });
    await host.core.setOwnAiProgram("claude-code", true);
    await host.core.setOwnAiProgram("codex", true);
    const pairings = (await host.core.getAgents()).pairings;
    const claudeId = pairings.find((p) => p.client === "claude-code")?.id ?? "";
    const codexId = pairings.find((p) => p.client === "codex")?.id ?? "";

    const { activeAgentFor } = await import("../../src/renderer/src/noteAskMissing");
    const { startNewConversation, useNoteColumns } = await import(
      "../../src/renderer/src/noteConversations"
    );
    const { ConversationMenu } = await import(
      "../../src/renderer/src/components/noteAsk/ConversationMenu"
    );
    const { askYourAiCommands } = await import("../../src/renderer/src/commands/askYourAi");
    const { noteHandle } = await import("../../src/renderer/src/commands/handles");

    // 1. After restart: selectedPairingByMind is empty, p-first is seeded with a conversation,
    //    p-new is an unused unseeded pairing at agents[0]. New conversation on noteA leaves noteB on p-first.
    const restartAgents = [
      { id: codexId, lastUsedAt: null },
      { id: claudeId, lastUsedAt: "2026-12-21T10:00:00.000Z" },
    ];
    useNoteColumns.setState({
      activeByPairing: { [claudeId]: "conv-before-restart" },
      selectedPairingByMind: {},
      seeded: { [claudeId]: true },
    });
    expect(activeAgentFor(restartAgents, noteA.id, useNoteColumns.getState())?.id).toBe(claudeId);
    expect(activeAgentFor(restartAgents, noteB.id, useNoteColumns.getState())?.id).toBe(claudeId);

    startNewConversation(claudeId, noteA.id);
    expect(useNoteColumns.getState().activeByPairing[claudeId]).toBeNull();
    expect(useNoteColumns.getState().selectedPairingByMind[noteA.id]).toBe(claudeId);
    expect(activeAgentFor(restartAgents, noteA.id, useNoteColumns.getState())?.id).toBe(claudeId);
    expect(activeAgentFor(restartAgents, noteB.id, useNoteColumns.getState())?.id).toBe(claudeId);

    // 2. ConversationMenu (menu item and + button) passes mindId to startNewConversation.
    useNoteColumns.setState({
      activeByPairing: { [claudeId]: "conv-1" },
      selectedPairingByMind: {},
      seeded: { [claudeId]: true },
    });
    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(ConversationMenu, {
          mindId: noteA.id,
          pairingId: claudeId,
          conversationId: "conv-1",
          place: "upward",
          canMove: true,
          onHide: () => undefined,
        }),
      );
    });
    await act(async () => {
      host.openMenu("conversation-menu");
    });
    await flush(2);
    const menuNew = container.querySelector('[data-testid="conversation-new"]') as HTMLElement;
    expect(menuNew).not.toBeNull();
    await act(async () => {
      menuNew.click();
    });
    expect(useNoteColumns.getState().selectedPairingByMind[noteA.id]).toBe(claudeId);

    useNoteColumns.setState({ selectedPairingByMind: {} });
    const plusBtn = container.querySelector(
      '[data-testid="conversation-new-button"]',
    ) as HTMLElement;
    await act(async () => {
      plusBtn.click();
    });
    expect(useNoteColumns.getState().selectedPairingByMind[noteA.id]).toBe(claudeId);

    // 3. ⌘K command mind.newNoteConversation passes the active note's mindId.
    await host.preloadAgentsToAsk(noteB.id);
    useNoteColumns.setState({
      activeByPairing: { [claudeId]: "conv-1" },
      selectedPairingByMind: {},
      seeded: { [claudeId]: true },
    });
    noteHandle.current = { mindId: noteB.id } as never;
    const newCmd = askYourAiCommands.find((cmd) => cmd.id === "mind.newNoteConversation");
    expect(newCmd).toBeDefined();
    expect(newCmd?.when?.({} as never)).toBe(true);
    newCmd?.run({} as never);
    expect(useNoteColumns.getState().selectedPairingByMind[noteB.id]).toBe(claudeId);
    noteHandle.current = null;

    // 4. Send in NoteAskInput pins mindId to the pairing that ran.
    await host.preloadAgentsToAsk(noteA.id);
    useNoteColumns.setState({
      activeByPairing: { [claudeId]: null },
      selectedPairingByMind: {},
      seeded: { [claudeId]: true },
    });
    await act(async () => {
      root?.render(createElement(host.Harness, { mindId: noteA.id, noteTitle: "Note A" }));
    });
    await flush();
    const sendBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await host.waitForTurns(1);
    await flush(2);
    expect(useNoteColumns.getState().selectedPairingByMind[noteA.id]).toBe(claudeId);
  });
});
