/**
 * Renderer + core integration tests for missing and unreachable AI programs in Note Ask and Check
 * (#4442, #4446): covers all four states (one program connected & removed, two connected & chosen
 * removed, two connected & other removed, version probe fails / unreachable), for both Ask and
 * Check, in EN and ZH, before and after a window reload.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiClient, OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { translate } from "../../src/shared/i18n";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";

const dirs: string[] = [];
const cores: ReturnType<typeof startCore>[] = [];
let root: Root | null = null;
let container: HTMLElement | null = null;
let savedGlobals: Record<string, unknown> = {};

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
      this.dispatchEvent(
        Object.assign(new view.Event("beforetoggle"), { newState: "open", oldState: "closed" }),
      );
    },
    hidePopover(this: HTMLElement) {
      openPopovers.delete(this);
    },
    togglePopover(this: HTMLElement) {
      if (openPopovers.has(this)) (this as HTMLElement & { hidePopover(): void }).hidePopover();
      else (this as HTMLElement & { showPopover(): void }).showPopover();
    },
  });
  const openedLinks: string[] = [];
  const bridge = new Proxy(core, {
    get: (target, prop) => {
      if (prop === "openExternal") {
        return (url: string) => {
          openedLinks.push(url);
          return Promise.resolve();
        };
      }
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
    getSelection: () => null,
  });
  Object.assign(document, {
    getSelection: () => null,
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
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({ paddingTop: "0", paddingBottom: "0", gap: "0", rowGap: "0" }),
    navigator: { languages: ["en-US"], language: "en-US", userAgent: "mac" },
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  savedGlobals = {};
  for (const [key, value] of Object.entries(nextGlobals)) {
    savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const host = document.createElement("div", undefined) as HTMLElement;
  container = host;
  document.body.appendChild(host);
  return { host, openedLinks };
}

async function flush(turns = 6) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

/** Waits for what `check` expects: how long the app takes to come to it depends on the machine. */
async function eventually(check: () => void, turns = 500) {
  for (let left = turns; ; left--) {
    try {
      return check();
    } catch (error) {
      if (left === 0) throw error;
      await flush(1);
    }
  }
}

const fakeEditor = {
  state: {
    selection: { empty: true, from: 1, to: 1, $from: { depth: 0 } },
    doc: {
      textBetween: () => "",
      forEach: () => undefined,
      nodeSize: 2,
      resolve: () => ({ parent: { textContent: "" }, parentOffset: 0 }),
    },
  },
  isDestroyed: false,
  on: () => undefined,
  off: () => undefined,
};

async function makeRunner() {
  const dir = await createTempDataFolder();
  dirs.push(dir);
  const installed = new Map<OwnAiClient, boolean>([
    ["claude-code", true],
    ["codex", true],
  ]);
  const statusByClient = new Map<OwnAiClient, OwnAiStatus>([
    ["claude-code", { kind: "ready" }],
    ["codex", { kind: "ready" }],
  ]);
  const freshByClient = new Map<OwnAiClient, boolean>([
    ["claude-code", true],
    ["codex", true],
  ]);
  const runs: { client: OwnAiClient; prompt: string }[] = [];
  const runner: OwnAiRunner = {
    installed: async (client) => installed.get(client) ?? false,
    preflightFresh: async (client) => freshByClient.get(client) ?? true,
    status: async (client) => statusByClient.get(client) ?? { kind: "ready" },
    choosesModes: (client) => client === "claude-code",
    folder: async (id) => {
      const folder = join(dir, id);
      await mkdir(folder, { recursive: true });
      return folder;
    },
    purge: async () => true,
    async run(input) {
      runs.push({ client: input.client, prompt: input.prompt });
      input.started?.();
      return { kind: "finished", reply: `Reply from ${input.client}` };
    },
  };
  return {
    runner,
    runs,
    clientAsked: (words: string) => runs.find(({ prompt }) => prompt.includes(words))?.client,
    setInstalled(client: OwnAiClient, present: boolean) {
      installed.set(client, present);
      freshByClient.set(client, present);
    },
    setStatus(client: OwnAiClient, status: OwnAiStatus) {
      statusByClient.set(client, status);
    },
  };
}

async function setupEnv(clients: readonly OwnAiClient[]) {
  const shim = await buildAgentShim();
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  dirs.push(dataDir, home, applications, commands, tempDir);
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(join(home, ".claude.json"), "{}\n");
  await writeFile(join(home, ".codex", "config.toml"), "\n");

  const openedLinks: string[] = [];
  const run = await makeRunner();
  const core = startCore(dataDir, {
    paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
    ownAi: run.runner,
    agents: {
      ...(await agentsAdapter(dataDir)),
      shimScript: shim,
      applications: [applications],
      commandFolders: async () => [commands],
      openLink: async (url) => {
        openedLinks.push(url);
      },
    },
  });
  cores.push(core);
  await core.setAgentsEnabled(true);
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));

  const docPath = join(dataDir, "Schedule.md");
  await writeFile(docPath, "# Schedule\n\nMorning ferry leaves at 07:40.\n");
  const folder = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
  await core.addDocuments([docPath], { groupId: folder.id });

  const pairings = new Map<OwnAiClient, string>();
  for (const client of clients) {
    const name = client === "claude-code" ? "Claude Code" : "Codex";
    const { pairing } = await core.connectAgent({
      name,
      client,
      folderIds: [folder.id],
      propose: true,
    });
    pairings.set(client, pairing.id);
  }
  const note = await core.createMind({ title: "Harbour brief", folderId: folder.id });
  const settings = await core.getSettings();
  const dom = installDom(core);

  vi.resetModules();
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");
  const { useAskable } = await import("../../src/renderer/src/askYourAiStore");
  const { useNotices } = await import("../../src/renderer/src/notices");
  const { useMissingProgram } = await import("../../src/renderer/src/noteAskMissing");
  const { setColumnOpen, setNoteDraft, setSelectedPairingForMind, useNoteColumns } = await import(
    "../../src/renderer/src/noteConversations"
  );
  const { useNoteAsks } = await import("../../src/renderer/src/ownAiInNote");
  const { askToCheck } = await import("../../src/renderer/src/askToCheck");
  const { useAgentAsked } = await import("../../src/renderer/src/askedAgent");
  const noteAskPath = "../../src/renderer/src/components/noteAsk/NoteAsk";
  const { NoteAsk } = (await import(noteAskPath)) as {
    NoteAsk: ComponentType<{ mindId: string; editor: unknown }>;
  };
  const tabItemsPath = "../../src/renderer/src/components/tabs/tabItems";
  const { TabPlaceContext } = (await import(tabItemsPath)) as {
    TabPlaceContext: React.Context<{ tabId: string; groupId: string } | null>;
  };
  const windowColumnPath = "../../src/renderer/src/components/tabs/windowColumn";
  const { WindowColumnContext } = (await import(windowColumnPath)) as {
    WindowColumnContext: React.Context<{
      slot: HTMLElement | null;
      tabId: string | null;
      drawn: boolean;
    }>;
  };
  const renderNoteAsk = () =>
    createElement(
      WindowColumnContext.Provider,
      { value: { slot: null, tabId: "tab-1", drawn: false } },
      createElement(
        TabPlaceContext.Provider,
        { value: { tabId: "tab-1", groupId: "group-1" } },
        createElement(NoteAsk, { mindId: note.id, editor: fakeEditor }),
      ),
    );

  useAppStore.setState({
    minds: [note],
    settings: { ...settings, language: "en" },
    chatReadiness: { ready: false, reason: "no-provider" },
  });
  useAskable.setState({
    byMind: {},
    noteByMind: {},
    connectedByMind: {},
    fallbackNoteByMind: {},
    noteAgentsKnown: false,
    runsHere: [],
    runsHereRead: false,
  });
  useNotices.setState({ errors: [] });
  useMissingProgram.setState({ byMind: {} });
  useAgentAsked.setState({ byKey: {} });
  await preloadAgentsToAsk(note.id);

  const setLang = (language: "en" | "zh-CN") => {
    const current = useAppStore.getState().settings ?? settings;
    useAppStore.setState({ settings: { ...current, language } });
  };

  const simulateReload = async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    useAskable.setState({
      byMind: {},
      noteByMind: {},
      connectedByMind: {},
      fallbackNoteByMind: {},
      noteAgentsKnown: false,
      runsHere: [],
      runsHereRead: false,
    });
    useMissingProgram.setState({ byMind: {} });
    useAgentAsked.setState({ byKey: {} });
    useNoteAsks.setState({
      byConversation: {},
      pendingByPairing: {},
      lastByMind: {},
      endedByTurn: {},
      unseenTurns: [],
      restoredDraftByMind: {},
    });
    useNoteColumns.setState({
      open: false,
      activeByPairing: {},
      selectedPairingByMind: {},
      seeded: {},
      adoptFirstByPairing: {},
      draftByMind: {},
      at: null,
      changed: 0,
      turnsCache: null,
      historyOpenRequested: false,
    });
    await preloadAgentsToAsk(note.id);
    root = createRoot(dom.host);
    await act(async () => {
      root?.render(renderNoteAsk());
    });
    await flush(6);
  };

  return {
    core,
    run,
    note,
    pairings,
    host: dom.host,
    openedLinks: [...openedLinks, ...dom.openedLinks],
    allOpenedLinks: () => [...openedLinks, ...dom.openedLinks],
    useNotices,
    useNoteColumns,
    useAgentAsked,
    setLang,
    setColumnOpen,
    setNoteDraft,
    setSelectedPairingForMind,
    askToCheck,
    NoteAsk,
    renderNoteAsk,
    simulateReload,
  };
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
  for (const [key, value] of Object.entries(savedGlobals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  savedGlobals = {};
  for (const core of cores.splice(0)) await core.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("missing and unreachable AI programs in Note Ask and Check (#4442, #4446)", () => {
  // protects=when one program is connected and its binary is removed from disk, Ask keeps the failed pill in the box, keeps the typed words in input, records one Not sent row, opens no link, works in EN and ZH (including a second Ask after switching language), and Check reports missing before and after reload; fails_when=refreshing candidates after missing unmounts NoteAsk or hides the failed pill
  it("one program connected and removed: Ask and Check report missing in EN and ZH before and after reload", async () => {
    const env = await setupEnv(["claude-code"]);
    root = createRoot(env.host);
    await act(async () => {
      root?.render(env.renderNoteAsk());
    });
    await flush(6);

    // Remove the binary from disk after it was seen installed when the Note opened.
    env.run.setInstalled("claude-code", false);

    // EN Ask
    await act(async () => {
      env.setNoteDraft(env.note.id, "Ask after uninstall");
    });
    await flush(2);
    const sendBtn = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn.click();
    });
    await flush(8);

    expect(env.useNotices.getState().errors).toHaveLength(0);
    expect(env.allOpenedLinks()).toHaveLength(0);
    await eventually(() =>
      expect(env.useNoteColumns.getState().draftByMind[env.note.id]).toBe("Ask after uninstall"),
    );
    const enPill = env.host.querySelector('[data-testid="note-ask-pill"][data-state="failed"]');
    expect(enPill?.textContent).toContain(
      translate("en", "noteAsk.problem.missing", { agent: "Claude Code" }),
    );

    // Open conversation panel -> 1 Not sent row
    await act(async () => {
      env.setColumnOpen(true);
    });
    await flush(6);
    await eventually(() =>
      expect(env.host.querySelectorAll('[data-testid="note-column-not-sent"]')).toHaveLength(1),
    );

    // Switch to ZH and send a second Ask -> box must STILL be mounted and show ZH missing pill
    await act(async () => {
      env.setLang("zh-CN");
      env.setNoteDraft(env.note.id, "卸载后提问");
    });
    await flush(4);
    const sendBtnZh = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    expect(sendBtnZh).not.toBeNull();
    await act(async () => {
      sendBtnZh.click();
    });
    await flush(8);

    expect(env.useNotices.getState().errors).toHaveLength(0);
    expect(env.allOpenedLinks()).toHaveLength(0);
    await eventually(() =>
      expect(env.useNoteColumns.getState().draftByMind[env.note.id]).toBe("卸载后提问"),
    );
    const zhPill = env.host.querySelector('[data-testid="note-ask-pill"][data-state="failed"]');
    expect(zhPill?.textContent).toContain(
      translate("zh-CN", "noteAsk.problem.missing", { agent: "Claude Code" }),
    );
    await eventually(() =>
      expect(env.host.querySelectorAll('[data-testid="note-column-not-sent"]')).toHaveLength(2),
    );

    // Check before reload -> missing without opening a link
    const checkBefore = await env.askToCheck(env.note.id);
    expect(checkBefore).toBe(true);
    expect(env.allOpenedLinks()).toHaveLength(0);
    expect(env.useAgentAsked.getState().byKey[`mind:${env.note.id}`]?.problem?.problem).toBe(
      "missing",
    );

    // After reload: Ask box is gone (no program installed), Check still reports missing (everInstalled)
    await env.simulateReload();
    expect(env.host.querySelector('[data-testid="note-ask-input"]')).toBeNull();
    const checkAfter = await env.askToCheck(env.note.id);
    expect(checkAfter).toBe(true);
    expect(env.allOpenedLinks()).toHaveLength(0);
    expect(env.useAgentAsked.getState().byKey[`mind:${env.note.id}`]?.problem?.problem).toBe(
      "missing",
    );
  });

  // protects=when two programs are connected and the chosen one is removed, Ask keeps the failed pill naming the removed program in the box, keeps typed words and the Not sent row, refreshes the box to the remaining program for the next request, and the next Send runs cleanly on the remaining program; fails_when=refresh hides the failed pill or sends the first request to the other program
  it("two programs connected and chosen removed: keeps missing pill and Not sent row while refreshing to the remaining program", async () => {
    const env = await setupEnv(["claude-code", "codex"]);
    const claudeId = env.pairings.get("claude-code") ?? "";
    env.setSelectedPairingForMind(env.note.id, claudeId);
    root = createRoot(env.host);
    await act(async () => {
      root?.render(env.renderNoteAsk());
    });
    await flush(6);

    // Remove chosen Claude Code; Codex remains installed.
    env.run.setInstalled("claude-code", false);
    await act(async () => {
      env.setNoteDraft(env.note.id, "Ask chosen after remove");
    });
    await flush(2);
    const sendBtn = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await flush(8);

    // First Send does not silently run Codex, keeps words, shows failed pill naming Claude Code,
    // keeps Claude Code's Not sent row accessible, and refreshes the box's program name to Codex.
    expect(env.run.runs).toHaveLength(0);
    expect(env.allOpenedLinks()).toHaveLength(0);
    expect(env.useNotices.getState().errors).toHaveLength(0);
    await eventually(() =>
      expect(env.useNoteColumns.getState().draftByMind[env.note.id]).toBe(
        "Ask chosen after remove",
      ),
    );
    const pill = env.host.querySelector('[data-testid="note-ask-pill"][data-state="failed"]');
    expect(pill?.textContent).toContain(
      translate("en", "noteAsk.problem.missing", { agent: "Claude Code" }),
    );
    await eventually(() =>
      expect(env.host.querySelector('[data-testid="note-ask-agent-only"]')?.textContent).toBe(
        "Codex",
      ),
    );

    // Switch to ZH: same pill translates cleanly
    await act(async () => {
      env.setLang("zh-CN");
    });
    await flush(2);
    expect(
      env.host.querySelector('[data-testid="note-ask-pill"][data-state="failed"]')?.textContent,
    ).toContain(translate("zh-CN", "noteAsk.problem.missing", { agent: "Claude Code" }));

    // Open panel -> shows Claude Code's 1 Not sent row
    await act(async () => {
      env.setColumnOpen(true);
    });
    await flush(6);
    await eventually(() =>
      expect(env.host.querySelectorAll('[data-testid="note-column-not-sent"]')).toHaveLength(1),
    );

    // Close panel before the second Send (TipTap ReplyView DOM selection isn't emulated in linkedom),
    // then verify Send 2 runs on Codex cleanly and clears the missing pill.
    await act(async () => {
      env.setColumnOpen(false);
    });
    await flush(2);
    const retryBtn = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      retryBtn.click();
    });
    await eventually(() => expect(env.run.runs).toHaveLength(1));
    expect(env.run.runs[0]?.client).toBe("codex");
    expect(env.host.querySelector('[data-testid="note-ask-pill"][data-state="failed"]')).toBeNull();

    // Check before reload skips removed Claude Code and starts on installed Codex
    const checkBefore = await env.askToCheck(env.note.id);
    expect(checkBefore).toBe(true);
    expect(env.allOpenedLinks()).toHaveLength(0);
    expect(env.run.runs.at(-1)?.client).toBe("codex");
    expect(env.useAgentAsked.getState().byKey[`mind:${env.note.id}`]?.problem?.problem).not.toBe(
      "missing",
    );

    // After reload: box shows Codex and Ask + Check run on Codex
    await env.simulateReload();
    expect(env.host.querySelector('[data-testid="note-ask-agent-only"]')?.textContent).toBe(
      "Codex",
    );
    await act(async () => {
      env.setNoteDraft(env.note.id, "After reload ask");
    });
    await flush(2);
    const sendAfter = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendAfter.click();
    });
    await eventually(() => expect(env.run.clientAsked("After reload ask")).toBe("codex"));
    const checkAfter = await env.askToCheck(env.note.id);
    expect(checkAfter).toBe(true);
    expect(env.run.runs.at(-1)?.client).toBe("codex");
    expect(env.useAgentAsked.getState().byKey[`mind:${env.note.id}`]?.problem?.problem).not.toBe(
      "missing",
    );
  });

  // protects=when two programs are connected and the unchosen program is removed, the chosen program runs Ask cleanly before and after reload; fails_when=removing the other program disturbs the chosen one
  it("two programs connected and other removed: chosen program runs Ask cleanly before and after reload", async () => {
    const env = await setupEnv(["claude-code", "codex"]);
    const claudeId = env.pairings.get("claude-code") ?? "";
    env.setSelectedPairingForMind(env.note.id, claudeId);
    root = createRoot(env.host);
    await act(async () => {
      root?.render(env.renderNoteAsk());
    });
    await flush(6);

    env.run.setInstalled("codex", false);
    await act(async () => {
      env.setNoteDraft(env.note.id, "Ask chosen with other removed");
    });
    await flush(2);
    const sendBtn = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await eventually(() => expect(env.run.runs).toHaveLength(1));
    expect(env.run.runs[0]?.client).toBe("claude-code");
    expect(env.host.querySelector('[data-testid="note-ask-pill"][data-state="failed"]')).toBeNull();
    expect(await env.askToCheck(env.note.id)).toBe(true);
    expect(env.run.runs.at(-1)?.client).toBe("claude-code");
    expect(env.useAgentAsked.getState().byKey[`mind:${env.note.id}`]?.problem?.problem).not.toBe(
      "missing",
    );

    await env.simulateReload();
    expect(env.host.querySelector('[data-testid="note-ask-agent-only"]')?.textContent).toBe(
      "Claude Code",
    );
    await act(async () => {
      env.setNoteDraft(env.note.id, "Ask after reload");
    });
    await flush(2);
    const sendAfter = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendAfter.click();
    });
    await eventually(() => expect(env.run.clientAsked("Ask after reload")).toBe("claude-code"));
    expect(await env.askToCheck(env.note.id)).toBe(true);
    expect(env.run.runs.at(-1)?.client).toBe("claude-code");
    expect(env.useAgentAsked.getState().byKey[`mind:${env.note.id}`]?.problem?.problem).not.toBe(
      "missing",
    );
  });

  // protects=when a binary stays on disk but its version probe fails, both Ask and Check report unreachable (never missing) in EN and ZH before and after reload without unmounting the box or opening a link; fails_when=unreachable is misreported as missing or unmounts the box
  it("failing version probe (unreachable): Ask and Check say unreachable in EN and ZH before and after reload", async () => {
    const env = await setupEnv(["claude-code"]);
    root = createRoot(env.host);
    await act(async () => {
      root?.render(env.renderNoteAsk());
    });
    await flush(6);

    // Binary stays installed on disk, but status probe fails with "missing" -> core classifies as "unreachable".
    env.run.setStatus("claude-code", { kind: "missing" });

    await act(async () => {
      env.setNoteDraft(env.note.id, "Check timetable");
    });
    await flush(2);
    const sendBtn = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await flush(8);

    expect(env.allOpenedLinks()).toHaveLength(0);
    expect(env.useNotices.getState().errors).toHaveLength(0);
    await eventually(() =>
      expect(env.useNoteColumns.getState().draftByMind[env.note.id]).toBe("Check timetable"),
    );
    const enPill = env.host.querySelector('[data-testid="note-ask-pill"][data-state="failed"]');
    expect(enPill?.textContent).toContain(
      translate("en", "noteAsk.problem.unreachable", { agent: "Claude Code" }),
    );
    expect(enPill?.textContent).not.toContain("isn’t installed");

    const checkEn = await env.askToCheck(env.note.id);
    expect(checkEn).toBe(true);
    expect(env.useAgentAsked.getState().byKey[`mind:${env.note.id}`]?.problem?.problem).toBe(
      "unreachable",
    );

    // Switch to ZH
    await act(async () => {
      env.setLang("zh-CN");
      env.setNoteDraft(env.note.id, "检查时刻表");
    });
    await flush(4);
    const sendZh = env.host.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendZh.click();
    });
    await flush(8);
    await eventually(() =>
      expect(env.useNoteColumns.getState().draftByMind[env.note.id]).toBe("检查时刻表"),
    );
    const zhPill = env.host.querySelector('[data-testid="note-ask-pill"][data-state="failed"]');
    expect(zhPill?.textContent).toContain(
      translate("zh-CN", "noteAsk.problem.unreachable", { agent: "Claude Code" }),
    );
    expect(zhPill?.textContent).not.toContain("尚未安装");

    // After reload: binary still on disk, so box stays shown and previous Not sent rows remain
    await env.simulateReload();
    expect(env.host.querySelector('[data-testid="note-ask-input"]')).not.toBeNull();
    await act(async () => {
      env.setColumnOpen(true);
    });
    await flush(6);
    await eventually(() =>
      expect(env.host.querySelectorAll('[data-testid="note-column-not-sent"]')).toHaveLength(2),
    );
    const checkAfter = await env.askToCheck(env.note.id);
    expect(checkAfter).toBe(true);
    expect(env.useAgentAsked.getState().byKey[`mind:${env.note.id}`]?.problem?.problem).toBe(
      "unreachable",
    );
  });
});
