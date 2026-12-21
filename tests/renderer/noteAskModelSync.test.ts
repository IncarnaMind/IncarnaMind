import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement, type RefObject, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent } from "../../src/core/api";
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
  const openMenuFor = (_button: HTMLElement) => {
    const menu = document.querySelector('[data-testid="note-ask-models"]') as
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
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  savedGlobals = {};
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
  return { document, view, openMenuFor };
}

function fakeRunner() {
  const runs: { client: OwnAiClient; model?: string; listModels?: boolean }[] = [];
  const installedByClient = new Map<OwnAiClient, boolean>();
  const freshByClient = new Map<OwnAiClient, boolean>();
  let onRun:
    | ((
        request: Parameters<OwnAiRunner["run"]>[0],
      ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>)
    | null = null;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code" || client === "qwen-code",
    installed: async (client) => installedByClient.get(client) ?? true,
    preflightFresh: async (client) => freshByClient.get(client) ?? true,
    status: async (client) => {
      if (!(installedByClient.get(client) ?? true)) return { kind: "missing" };
      freshByClient.set(client, true);
      return { kind: "ready" };
    },
    run: async (request) => {
      runs.push({
        client: request.client,
        ...(request.model !== undefined && { model: request.model }),
        ...(request.listModels !== undefined && { listModels: request.listModels }),
      });
      if (onRun) return onRun(request);
      return { kind: "finished", reply: `Answered by ${request.client}.` };
    },
    purge: async () => true,
  };
  return {
    adapter,
    runs,
    setInstalled: (client: OwnAiClient, value: boolean) => {
      installedByClient.set(client, value);
      freshByClient.set(client, value);
    },
    setFresh: (client: OwnAiClient, value: boolean) => {
      freshByClient.set(client, value);
    },
    setOnRun: (fn: typeof onRun) => {
      onRun = fn;
    },
  };
}

async function flush(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function setupComposer() {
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
  const run = fakeRunner();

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
  const note = await core.createMind({ title: "Composer sync note" });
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

  vi.resetModules();
  const { openMenuFor } = installDom(core);
  const noteAskInputPath = "../../src/renderer/src/components/noteAsk/NoteAskInput";
  const { NoteAskInput } = (await import(noteAskInputPath)) as {
    NoteAskInput: ComponentType<{
      mindId: string;
      conversationId: string | null;
      noteTitle: string;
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
  const { askInNote, useActiveConversation, useNoteColumns } = await import(
    "../../src/renderer/src/ownAiInNote"
  );
  const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");

  function Harness({
    mindId,
    forcedConversationId,
  }: {
    mindId: string;
    forcedConversationId?: string | null;
  }) {
    const active = useActiveConversation(mindId);
    const conversationId =
      forcedConversationId !== undefined ? forcedConversationId : active.conversationId;
    const carry = useRef(null);
    return createElement(NoteAskInput, {
      mindId,
      conversationId,
      noteTitle: "Composer sync note",
      words: "Ask from composer",
      onWords: () => undefined,
      quote: "",
      onWholeNote: () => undefined,
      working: active.ask?.state === "working",
      onSend: () => {
        void askInNote(
          mindId,
          { words: "Ask from composer", quote: "", caret: "", selection: null },
          {
            conversationId,
          },
        );
      },
      onStop: () => undefined,
      onKeyDown: () => undefined,
      carry,
    });
  }

  return {
    core,
    note,
    run,
    turns,
    waitForTurns,
    Harness,
    askInNote,
    useNoteColumns,
    preloadAgentsToAsk,
    openMenuFor,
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
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("Note composer model and mode sync with core decisions", () => {
  // protects=a model chosen in a blank conversation belongs to its pairing so removing Codex switches the rendered pickers to Claude Code and sends Claude Code's own default without failing; fails_when=blank conversation keeps Codex's model after Codex is removed and sends it to Claude Code
  it("scopes blank-conversation model choices to their pairing when the default program is removed", async () => {
    const { core, note, run, waitForTurns, Harness, preloadAgentsToAsk, openMenuFor } =
      await setupComposer();
    run.setOnRun(async (request) => {
      if (request.client === "claude-code") {
        if (request.listModels) {
          request.progress?.({
            kind: "models",
            models: [
              {
                value: "claude-default",
                resolvedModel: "claude-default",
                displayName: "Claude Default",
                description: "",
              },
              {
                value: "claude-alt",
                resolvedModel: "claude-alt",
                displayName: "Claude Alt",
                description: "",
              },
            ],
          });
        }
        request.progress?.({ kind: "mode", mode: "default" });
        request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      } else {
        if (request.listModels) {
          request.progress?.({
            kind: "models",
            models: [
              {
                value: "codex-default",
                resolvedModel: "codex-default",
                displayName: "Codex Default",
                description: "",
              },
              {
                value: "codex-alt",
                resolvedModel: "codex-alt",
                displayName: "Codex Alt",
                description: "",
              },
            ],
          });
        }
        request.progress?.({ kind: "model", model: request.model ?? "codex-default" });
      }
      return { kind: "finished", reply: `Reply from ${request.client}.` };
    });

    await core.setOwnAiProgram("claude-code", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await core.setOwnAiProgram("codex", true);

    const claudeId = (await core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id;
    await core.askInNote({ mindId: note.id, pairingId: claudeId, words: "Warm Claude" });
    await waitForTurns(1);
    await core.askInNote({ mindId: note.id, words: "Warm Codex" });
    await waitForTurns(2);

    await preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(Harness, { mindId: note.id, forcedConversationId: null }));
    });
    await flush();

    const modelBtn = container.querySelector('[data-testid="note-ask-model"]') as HTMLElement;
    expect(modelBtn).not.toBeNull();
    await act(async () => {
      openMenuFor(modelBtn);
    });
    await flush(2);
    const items = [...container.querySelectorAll('[role="menuitemradio"]')];
    const codexAlt = items.find((el) => el.textContent?.includes("Codex Alt")) as HTMLElement;
    expect(codexAlt).toBeDefined();
    await act(async () => {
      codexAlt.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "codex-alt",
    );

    run.setInstalled("codex", false);
    run.setFresh("codex", false);
    await act(async () => {
      await preloadAgentsToAsk(note.id);
    });
    await flush();

    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).not.toContain(
      "codex-alt",
    );
    expect(container.querySelector('[data-testid="note-ask-mode-choice"]')).not.toBeNull();

    const sendBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn.click();
    });
    await waitForTurns(3);
    expect(run.runs[2]?.client).toBe("claude-code");
    expect(run.runs[2]?.model).toBeUndefined();
  });

  // protects=after a binary replacement, a chosen model stays while the new binary's loaded list still offers it, and falls back to the new default in the rendered picker once a loaded list omits it (#4104); fails_when=fingerprint change drops a model still offered or picker keeps showing a retired model after fallback
  it("keeps the chosen model when a replaced binary still lists it, and shows the fallback default once a loaded list omits it", async () => {
    const { core, note, run, waitForTurns, Harness, preloadAgentsToAsk, openMenuFor } =
      await setupComposer();
    let build: "a" | "b" | "c" = "a";
    run.setOnRun(async (request) => {
      const models =
        build === "a"
          ? [
              {
                value: "old-default",
                resolvedModel: "old-default",
                displayName: "Old Default",
                description: "",
              },
              {
                value: "alt-model",
                resolvedModel: "alt-model",
                displayName: "Alt Model",
                description: "",
              },
            ]
          : build === "b"
            ? [
                {
                  value: "new-default",
                  resolvedModel: "new-default",
                  displayName: "New Default",
                  description: "",
                },
                {
                  value: "alt-model",
                  resolvedModel: "alt-model",
                  displayName: "Alt Model",
                  description: "",
                },
              ]
            : [
                {
                  value: "new-default",
                  resolvedModel: "new-default",
                  displayName: "New Default",
                  description: "",
                },
                {
                  value: "other-model",
                  resolvedModel: "other-model",
                  displayName: "Other Model",
                  description: "",
                },
              ];
      if (request.listModels) {
        request.progress?.({ kind: "models", models });
      }
      if (request.signal.aborted) return { kind: "failed", reason: "other" };
      request.progress?.({
        kind: "model",
        model: request.model ?? (build === "a" ? "old-default" : "new-default"),
      });
      return { kind: "finished", reply: `Reply from build ${build}.` };
    });

    await core.setOwnAiProgram("claude-code", true);
    const first = await core.askInNote({ mindId: note.id, words: "Warm build A" });
    expect(first.kind).toBe("started");
    if (first.kind !== "started") throw new Error("Expected started");
    await waitForTurns(1);

    await preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(Harness, {
          mindId: note.id,
          forcedConversationId: first.conversationId,
        }),
      );
    });
    await flush();

    const modelBtn = container.querySelector('[data-testid="note-ask-model"]') as HTMLElement;
    expect(modelBtn).not.toBeNull();
    await act(async () => {
      openMenuFor(modelBtn);
    });
    await flush(2);
    const altOption = [...container.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Alt Model"),
    ) as HTMLElement;
    expect(altOption).toBeDefined();
    await act(async () => {
      altOption.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "alt-model",
    );

    // Build B changes the fingerprint but still lists alt-model: alt-model stays stored and runs.
    build = "b";
    run.setFresh("claude-code", false);
    const sendBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await waitForTurns(2);
    await flush();
    expect(run.runs.at(-1)?.model).toBe("alt-model");
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "alt-model",
    );

    // Build C changes the fingerprint and omits alt-model: once Build C's loaded list arrives,
    // alt-model is dropped, Build C retries on new-default, and the picker shows new-default.
    build = "c";
    run.setFresh("claude-code", false);
    const origNoteModels = core.noteModels.bind(core);
    const heldNoteModels = Promise.withResolvers<void>();
    Object.assign(core, {
      noteModels: async (
        mindId: string,
        conversationId?: string | null,
        pairingId?: string | null,
      ) => {
        await heldNoteModels.promise;
        return origNoteModels(mindId, conversationId, pairingId);
      },
    });
    await act(async () => {
      sendBtn.click();
    });
    await waitForTurns(3);
    heldNoteModels.resolve();
    Object.assign(core, { noteModels: origNoteModels });
    await flush();

    expect(run.runs.at(-1)?.model).toBeUndefined();
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "new-default",
    );
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).not.toContain(
      "alt-model",
    );
  });

  // protects=sending from a blank Note after removing Codex before candidate refresh refuses once with Codex's name, keeps the typed words in the box, refreshes to Claude Code without carrying over Codex's model (even a shared alias), and runs Claude Code on its own default on the next Send while clearing the refusal (#4442); fails_when=the first Send silently runs Claude Code, drops the words, carries over Codex's model/alias, or leaves the refusal behind
  it("refuses once with the gone program's name on blank-Note Send before candidate refresh, refreshes to Claude Code without carrying over its model (even a shared alias), and runs Claude Code on the next Send", async () => {
    const { core, note, run, waitForTurns, preloadAgentsToAsk, openMenuFor } =
      await setupComposer();
    run.setOnRun(async (request) => {
      if (request.client === "claude-code") {
        if (request.listModels) {
          request.progress?.({
            kind: "models",
            models: [
              {
                value: "claude-default",
                resolvedModel: "claude-default",
                displayName: "Claude Default",
                description: "",
              },
              {
                value: "shared-alias",
                resolvedModel: "shared-alias",
                displayName: "Shared Alias",
                description: "",
              },
            ],
          });
        }
        request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      } else {
        if (request.listModels) {
          request.progress?.({
            kind: "models",
            models: [
              {
                value: "codex-default",
                resolvedModel: "codex-default",
                displayName: "Codex Default",
                description: "",
              },
              {
                value: "codex-alt",
                resolvedModel: "codex-alt",
                displayName: "Codex Alt",
                description: "",
              },
              {
                value: "shared-alias",
                resolvedModel: "shared-alias",
                displayName: "Shared Alias",
                description: "",
              },
            ],
          });
        }
        request.progress?.({ kind: "model", model: request.model ?? "codex-default" });
      }
      return { kind: "finished", reply: `Reply from ${request.client}.` };
    });

    await core.setOwnAiProgram("claude-code", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await core.setOwnAiProgram("codex", true);
    const claudeId = (await core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id;
    const codexId = (await core.getAgents()).pairings.find((p) => p.client === "codex")?.id ?? "";
    await core.askInNote({ mindId: note.id, pairingId: claudeId, words: "Warm Claude" });
    await waitForTurns(1);
    await core.askInNote({ mindId: note.id, words: "Warm Codex" });
    await waitForTurns(2);

    await preloadAgentsToAsk(note.id);
    const noteAskPath = "../../src/renderer/src/components/noteAsk/NoteAsk";
    const { NoteAsk } = (await import(noteAskPath)) as {
      NoteAsk: ComponentType<{ mindId: string; editor: unknown }>;
    };
    const { setNoteDraft, startNewConversation, useNoteColumns } = await import(
      "../../src/renderer/src/ownAiInNote"
    );
    const { useNotices } = await import("../../src/renderer/src/notices");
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
      on: () => undefined,
      off: () => undefined,
    };

    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      startNewConversation(codexId);
      setNoteDraft(note.id, "Ask before candidate refresh");
      root?.render(createElement(NoteAsk, { mindId: note.id, editor: fakeEditor }));
    });
    await flush(6);

    const modelBtn = container.querySelector('[data-testid="note-ask-model"]') as HTMLElement;
    expect(modelBtn).not.toBeNull();
    await act(async () => {
      openMenuFor(modelBtn);
    });
    await flush(2);
    const codexAlt = [...container.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Codex Alt"),
    ) as HTMLElement;
    expect(codexAlt).toBeDefined();
    await act(async () => {
      codexAlt.click();
    });
    await flush();

    run.setInstalled("codex", false);
    run.setFresh("codex", false);
    const sendBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn.click();
    });
    await waitForTurns(3);
    await flush(6);
    // First Send refuses Codex without running Claude Code, keeps the typed words, shows the
    // missing-program pill in the box naming Codex (no toast), and refreshes the box to Claude
    // Code with no Codex model carried over.
    expect(run.runs).toHaveLength(2);
    expect(useNoteColumns.getState().draftByMind[note.id]).toBe("Ask before candidate refresh");
    expect(useNotices.getState().errors).toHaveLength(0);
    const failedPill = container.querySelector(
      '[data-testid="note-ask-pill"][data-state="failed"]',
    );
    expect(failedPill?.textContent).toContain("Codex isn’t installed on this computer.");
    expect(container.querySelector('[data-testid="note-ask-agent-only"]')?.textContent).toBe(
      "Claude Code",
    );
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).not.toContain(
      "Codex Alt",
    );

    const retryBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      retryBtn.click();
    });
    await waitForTurns(4);
    await flush(4);
    expect(run.runs[2]?.client).toBe("claude-code");
    expect(run.runs[2]?.model).toBeUndefined();
    expect(
      container.querySelector('[data-testid="note-ask-pill"][data-state="failed"]'),
    ).toBeNull();
    expect(useNotices.getState().errors).toHaveLength(0);

    run.setInstalled("codex", true);
    run.setFresh("codex", true);
    const note2 = await core.createMind({ title: "Shared alias note" });
    await core.askInNote({ mindId: note2.id, pairingId: codexId, words: "Re-warm Codex" });
    await waitForTurns(5);
    await preloadAgentsToAsk(note2.id);
    await act(async () => {
      startNewConversation(codexId);
      setNoteDraft(note2.id, "Shared alias ask");
      root?.render(createElement(NoteAsk, { mindId: note2.id, editor: fakeEditor }));
    });
    await flush(6);

    const modelBtn2 = container.querySelector('[data-testid="note-ask-model"]') as HTMLElement;
    expect(modelBtn2).not.toBeNull();
    await act(async () => {
      openMenuFor(modelBtn2);
    });
    await flush(2);
    const sharedOption = [...container.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Shared Alias"),
    ) as HTMLElement;
    expect(sharedOption).toBeDefined();
    await act(async () => {
      sharedOption.click();
    });
    await flush();

    run.setInstalled("codex", false);
    run.setFresh("codex", false);
    const sendBtn2 = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn2.click();
    });
    await waitForTurns(6);
    await flush(6);
    // Refuses Codex once, keeps the words, shows the failed pill naming Codex in the box (no
    // toast), refreshes to Claude Code without carrying over "shared-alias", and runs Claude Code
    // on its default on the next Send.
    expect(run.runs).toHaveLength(4);
    expect(useNoteColumns.getState().draftByMind[note2.id]).toBe("Shared alias ask");
    expect(useNotices.getState().errors).toHaveLength(0);
    const failedPill2 = container.querySelector(
      '[data-testid="note-ask-pill"][data-state="failed"]',
    );
    expect(failedPill2?.textContent).toContain("Codex isn’t installed on this computer.");
    expect(container.querySelector('[data-testid="note-ask-agent-only"]')?.textContent).toBe(
      "Claude Code",
    );
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).not.toContain(
      "Shared Alias",
    );

    const retryBtn2 = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      retryBtn2.click();
    });
    await waitForTurns(7);
    await flush(4);
    expect(run.runs[4]?.client).toBe("claude-code");
    expect(run.runs[4]?.model).toBeUndefined();
    expect(
      container.querySelector('[data-testid="note-ask-pill"][data-state="failed"]'),
    ).toBeNull();
    expect(useNotices.getState().errors).toHaveLength(0);
  });

  // protects=an empty model list before a restored program re-lists never erases its stored choice, Claude options appear while Codex is absent, and Send after restoring Codex uses codex-alt; fails_when=empty models clears codex-alt or Claude options fail to appear
  it("preserves codex-alt across remove, Claude choice, and restore with an empty pre-relist models response", async () => {
    const { core, note, run, waitForTurns, Harness, preloadAgentsToAsk, openMenuFor } =
      await setupComposer();
    run.setOnRun(async (request) => {
      if (request.client === "claude-code") {
        if (request.listModels) {
          request.progress?.({
            kind: "models",
            models: [
              {
                value: "claude-default",
                resolvedModel: "claude-default",
                displayName: "Claude Default",
                description: "",
              },
              {
                value: "claude-alt",
                resolvedModel: "claude-alt",
                displayName: "Claude Alt",
                description: "",
              },
            ],
          });
        }
        request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      } else {
        if (request.listModels) {
          request.progress?.({
            kind: "models",
            models: [
              {
                value: "codex-default",
                resolvedModel: "codex-default",
                displayName: "Codex Default",
                description: "",
              },
              {
                value: "codex-alt",
                resolvedModel: "codex-alt",
                displayName: "Codex Alt",
                description: "",
              },
            ],
          });
        }
        request.progress?.({ kind: "model", model: request.model ?? "codex-default" });
      }
      return { kind: "finished", reply: `Reply from ${request.client}.` };
    });

    await core.setOwnAiProgram("claude-code", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await core.setOwnAiProgram("codex", true);
    const claudeId = (await core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id;
    await core.askInNote({ mindId: note.id, pairingId: claudeId, words: "Warm Claude" });
    await waitForTurns(1);
    await core.askInNote({ mindId: note.id, words: "Warm Codex" });
    await waitForTurns(2);

    await preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(Harness, { mindId: note.id, forcedConversationId: null }));
    });
    await flush();

    await act(async () => {
      openMenuFor(container?.querySelector('[data-testid="note-ask-model"]') as HTMLElement);
    });
    await flush(2);
    const codexAlt = [...container.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Codex Alt"),
    ) as HTMLElement;
    expect(codexAlt).toBeDefined();
    await act(async () => {
      codexAlt.click();
    });
    await flush();

    run.setInstalled("codex", false);
    run.setFresh("codex", false);
    await act(async () => {
      await preloadAgentsToAsk(note.id);
    });
    await flush();
    const claudeModelBtn = container.querySelector('[data-testid="note-ask-model"]') as HTMLElement;
    expect(claudeModelBtn).not.toBeNull();
    await act(async () => {
      openMenuFor(claudeModelBtn);
    });
    await flush(2);
    const claudeAlt = [...container.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Claude Alt"),
    ) as HTMLElement;
    expect(claudeAlt).toBeDefined();
    await act(async () => {
      claudeAlt.click();
    });
    await flush();

    run.setInstalled("codex", true);
    run.setFresh("codex", true);
    await act(async () => {
      await preloadAgentsToAsk(note.id);
    });
    await flush();
    expect((await core.noteModels(note.id, null)).models).toEqual([]);

    const sendBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await waitForTurns(3);
    expect(run.runs[2]?.client).toBe("codex");
    expect(run.runs[2]?.model).toBe("codex-alt");
  });

  // protects=a model choice on an existing conversation lives in core memory and survives a full renderer reload while the core stays running; fails_when=reloading the renderer loses the chosen model
  it("keeps an existing conversation's chosen model across a renderer reload while the core stays running", async () => {
    const { core, note, run, waitForTurns, Harness, preloadAgentsToAsk, openMenuFor } =
      await setupComposer();
    run.setOnRun(async (request) => {
      if (request.listModels) {
        request.progress?.({
          kind: "models",
          models: [
            {
              value: "claude-default",
              resolvedModel: "claude-default",
              displayName: "Claude Default",
              description: "",
            },
            {
              value: "claude-alt",
              resolvedModel: "claude-alt",
              displayName: "Claude Alt",
              description: "",
            },
          ],
        });
      }
      request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      return { kind: "finished", reply: "Reply from Claude." };
    });

    await core.setOwnAiProgram("claude-code", true);
    const first = await core.askInNote({ mindId: note.id, words: "Start conversation" });
    expect(first.kind).toBe("started");
    if (first.kind !== "started") throw new Error("Expected started");
    const conversationId = first.conversationId;
    await waitForTurns(1);

    await preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(Harness, {
          mindId: note.id,
          forcedConversationId: conversationId,
        }),
      );
    });
    await flush();

    await act(async () => {
      openMenuFor(container?.querySelector('[data-testid="note-ask-model"]') as HTMLElement);
    });
    await flush(2);
    const altOption = [...container.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Claude Alt"),
    ) as HTMLElement;
    expect(altOption).toBeDefined();
    await act(async () => {
      altOption.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "claude-alt",
    );

    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();
    container = null;
    vi.resetModules();
    const reloaded = installDom(core);
    const noteAskInputPath = "../../src/renderer/src/components/noteAsk/NoteAskInput";
    const { NoteAskInput: ReloadedInput } = (await import(noteAskInputPath)) as {
      NoteAskInput: ComponentType<{
        mindId: string;
        conversationId: string | null;
        noteTitle: string;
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
    const { askInNote: reloadedAsk } = await import("../../src/renderer/src/ownAiInNote");
    const { preloadAgentsToAsk: reloadedPreload } = await import(
      "../../src/renderer/src/askYourAi"
    );
    await reloadedPreload(note.id);

    function ReloadedHarness() {
      const carry = useRef(null);
      return createElement(ReloadedInput, {
        mindId: note.id,
        conversationId,
        noteTitle: "Composer sync note",
        words: "Send after reload",
        onWords: () => undefined,
        quote: "",
        onWholeNote: () => undefined,
        working: false,
        onSend: () => {
          void reloadedAsk(
            note.id,
            { words: "Send after reload", quote: "", caret: "", selection: null },
            { conversationId },
          );
        },
        onStop: () => undefined,
        onKeyDown: () => undefined,
        carry,
      });
    }

    const reloadedHost = reloaded.document.body.firstElementChild as HTMLElement | null;
    if (!reloadedHost) throw new Error("Missing container after reload");
    root = createRoot(reloadedHost);
    await act(async () => {
      root?.render(createElement(ReloadedHarness));
    });
    await flush();
    expect(reloadedHost.querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "claude-alt",
    );

    const sendBtn = reloadedHost.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await waitForTurns(2);
    expect(run.runs[1]?.model).toBe("claude-alt");
  });

  // protects=NoteModeChoice keeps Claude Code's safety-check wording for Claude Code, uses direct wording without that clause for ACP programs, and shows an unchosen non-default live mode (such as Qwen yolo) as the User's setting; fails_when=ACP programs show Claude's safety-check sentence or hide their unchosen live mode
  it("shows direct On its own wording for ACP programs and names unchosen live modes as the User's setting", async () => {
    const { core, note, run, waitForTurns, Harness, preloadAgentsToAsk } = await setupComposer();
    let modeToEmit = "default";
    run.setOnRun(async (request) => {
      request.progress?.({ kind: "mode", mode: modeToEmit });
      return { kind: "finished", reply: `ok-${request.client}` };
    });

    await core.setOwnAiProgram("claude-code", true);
    await core.askInNote({ mindId: note.id, words: "Warm Claude" });
    await waitForTurns(1);
    await preloadAgentsToAsk(note.id);

    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(Harness, { mindId: note.id, forcedConversationId: null }));
    });
    await flush();

    const claudePill = container.querySelector(
      '[data-testid="note-ask-mode-choice"]',
    ) as HTMLElement;
    expect(claudePill).not.toBeNull();
    const modeMenu = () =>
      container?.querySelector('[data-testid="note-ask-modes"]') as
        | (HTMLElement & { showPopover(): void; hidePopover(): void })
        | null;
    await act(async () => {
      modeMenu()?.showPopover();
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-mode-auto"]')?.textContent).toContain(
      "safety check",
    );
    await act(async () => {
      modeMenu()?.hidePopover();
    });

    // Connect Qwen Code starting in its own `yolo` mode (no pick): shows direct wording without
    // Claude's safety-check clause and names `yolo · Your setting` ticked.
    modeToEmit = "yolo";
    await core.setOwnAiProgram("qwen-code", true);
    const qwenId = (await core.getAgents()).pairings.find((p) => p.client === "qwen-code")?.id;
    await core.askInNote({ mindId: note.id, pairingId: qwenId, words: "Warm Qwen" });
    await waitForTurns(2);
    run.setInstalled("claude-code", false);
    run.setInstalled("codex", false);
    await act(async () => {
      await preloadAgentsToAsk(note.id);
    });
    await flush();

    const qwenPill = container.querySelector('[data-testid="note-ask-mode-choice"]') as HTMLElement;
    expect(qwenPill.textContent).toContain("yolo");
    await act(async () => {
      modeMenu()?.showPopover();
    });
    await flush();
    const qwenAuto = container.querySelector('[data-testid="note-ask-mode-auto"]');
    expect(qwenAuto?.textContent).toContain("Acts without asking.");
    expect(qwenAuto?.textContent).not.toContain("safety check");
    const qwenYours = container.querySelector('[data-testid="note-ask-mode-yours"]');
    expect(qwenYours?.getAttribute("aria-checked")).toBe("true");
    expect(qwenYours?.textContent).toContain("yolo");
  });

  // protects=with two Notes on screen at once, a blank-Note mode pick stays on its own Note, and changing the program's default model, default mode, or chosen model in one updates the other's rendered pickers to match its next request (#4442); fails_when=a blank-Note mode pick leaks onto the other Note's picker or the second conversation's picker keeps showing the old default or chosen label
  it("keeps blank-Note mode picks isolated and refreshes both pickers when default model, default mode, or chosen model changes", async () => {
    const { core, note, run, waitForTurns, Harness, preloadAgentsToAsk } = await setupComposer();
    const noteB = await core.createMind({ title: "Second composer note" });
    let defaultMode = "default";
    let defaultModel = "claude-sonnet-5-5";
    const models = [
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
      {
        value: "opus",
        resolvedModel: "claude-opus-5-5",
        displayName: "Opus 5.5",
        description: "Deep",
      },
    ];
    run.setOnRun(async (request) => {
      if (request.listModels) request.progress?.({ kind: "models", models });
      request.progress?.({ kind: "mode", mode: request.modes?.start ?? defaultMode });
      request.progress?.({
        kind: "model",
        model:
          request.model === "haiku"
            ? "claude-haiku-5-5"
            : request.model === "opus"
              ? "claude-opus-5-5"
              : defaultModel,
      });
      return { kind: "finished", reply: "OK." };
    });

    await core.setOwnAiProgram("claude-code", true);
    const warmNote = await core.createMind({ title: "Warmup" });
    await core.askInNote({ mindId: warmNote.id, words: "Warmup" });
    await waitForTurns(1);

    await preloadAgentsToAsk(note.id);
    await preloadAgentsToAsk(noteB.id);
    if (!container) throw new Error("Missing container");
    root = createRoot(container);

    // Part 1: Two blank Notes on screen at once — picking "On its own" in Note A leaves Note B on "Asks first".
    await act(async () => {
      root?.render(
        createElement(
          "div",
          null,
          createElement(
            "div",
            { "data-testid": "pane-a" },
            createElement(Harness, { mindId: note.id, forcedConversationId: null }),
          ),
          createElement(
            "div",
            { "data-testid": "pane-b" },
            createElement(Harness, { mindId: noteB.id, forcedConversationId: null }),
          ),
        ),
      );
    });
    await flush(6);

    const paneA = () => container?.querySelector('[data-testid="pane-a"]') as HTMLElement;
    const paneB = () => container?.querySelector('[data-testid="pane-b"]') as HTMLElement;
    const modeBtnA = paneA().querySelector('[data-testid="note-ask-mode-choice"]') as HTMLElement;
    const modeBtnB = paneB().querySelector('[data-testid="note-ask-mode-choice"]') as HTMLElement;
    expect(modeBtnA.getAttribute("data-mode")).toBe("default");
    expect(modeBtnB.getAttribute("data-mode")).toBe("default");

    await act(async () => {
      (
        paneA().querySelector('[data-testid="note-ask-modes"]') as HTMLElement & {
          showPopover(): void;
        }
      ).showPopover();
    });
    await flush(2);
    const autoOptA = paneA().querySelector('[data-testid="note-ask-mode-auto"]') as HTMLElement;
    expect(autoOptA).not.toBeNull();
    await act(async () => {
      autoOptA.click();
    });
    await flush(4);
    expect(
      paneA().querySelector('[data-testid="note-ask-mode-choice"]')?.getAttribute("data-mode"),
    ).toBe("auto");
    expect(
      paneB().querySelector('[data-testid="note-ask-mode-choice"]')?.getAttribute("data-mode"),
    ).toBe("default");

    // Part 2: Two existing conversations of the same program on screen at once.
    const startA = await core.askInNote({ mindId: note.id, conversationId: null, words: "Init A" });
    const convA = startA.kind === "started" ? startA.conversationId : "";
    await waitForTurns(2);
    // Clear A's chosen mode so both A and B follow the program's own defaults.
    await core.chooseNoteMode(note.id, convA, null);

    const startB = await core.askInNote({
      mindId: noteB.id,
      conversationId: null,
      words: "Init B",
    });
    const convB = startB.kind === "started" ? startB.conversationId : "";
    await waitForTurns(3);

    await act(async () => {
      root?.render(
        createElement(
          "div",
          null,
          createElement(
            "div",
            { "data-testid": "pane-a" },
            createElement(Harness, { mindId: note.id, forcedConversationId: convA }),
          ),
          createElement(
            "div",
            { "data-testid": "pane-b" },
            createElement(Harness, { mindId: noteB.id, forcedConversationId: convB }),
          ),
        ),
      );
    });
    await flush(6);
    expect(paneB().querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "Sonnet 5.5",
    );
    expect(
      paneB().querySelector('[data-testid="note-ask-mode-choice"]')?.getAttribute("data-mode"),
    ).toBe("default");

    // Program's own default model and mode change during a request in A -> B's pickers update live.
    defaultMode = "acceptEdits";
    defaultModel = "claude-opus-5-5";
    await core.askInNote({ mindId: note.id, conversationId: convA, words: "New defaults" });
    await waitForTurns(4);
    await flush(6);
    expect(paneB().querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "Opus 5.5",
    );
    expect(
      paneB().querySelector('[data-testid="note-ask-mode-choice"]')?.getAttribute("data-mode"),
    ).toBe("acceptEdits");

    // Choosing Haiku in A updates B's picker (B has no own choice), then choosing Opus in B
    // keeps A's own Haiku intact.
    const openModelsIn = async (pane: HTMLElement) => {
      await act(async () => {
        (
          pane.querySelector('[data-testid="note-ask-models"]') as HTMLElement & {
            showPopover(): void;
          }
        ).showPopover();
      });
      await flush(2);
    };
    await openModelsIn(paneA());
    const haikuA = [...paneA().querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Haiku 5.5"),
    ) as HTMLElement;
    expect(haikuA).toBeDefined();
    await act(async () => {
      haikuA.click();
    });
    await flush(6);
    expect(paneA().querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "Haiku 5.5",
    );
    expect(paneB().querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "Haiku 5.5",
    );

    await openModelsIn(paneB());
    const opusB = [...paneB().querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Opus 5.5"),
    ) as HTMLElement;
    expect(opusB).toBeDefined();
    await act(async () => {
      opusB.click();
    });
    await flush(6);
    expect(paneB().querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "Opus 5.5",
    );
    expect(paneA().querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "Haiku 5.5",
    );
  });

  // protects=Case 1 (#4104): clicking shared-alias in a still-open Codex model menu after Codex is removed records the choice only against Codex (never Claude Code) and Send runs Claude Code on Claude Code's own default; fails_when=the open menu click passes Claude Code's pairing or throws/carries shared-alias onto Claude Code
  it("Case 1 (UI): clicking shared-alias in a still-open Codex menu after Codex is removed never carries it to Claude Code", async () => {
    const { core, note, run, waitForTurns, Harness, preloadAgentsToAsk, openMenuFor } =
      await setupComposer();
    run.setOnRun(async (request) => {
      if (request.client === "claude-code") {
        if (request.listModels) {
          request.progress?.({
            kind: "models",
            models: [
              {
                value: "claude-default",
                resolvedModel: "claude-default",
                displayName: "Claude Default",
                description: "",
              },
              {
                value: "shared-alias",
                resolvedModel: "shared-alias",
                displayName: "Shared Alias",
                description: "",
              },
            ],
          });
        }
        request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      } else {
        if (request.listModels) {
          request.progress?.({
            kind: "models",
            models: [
              {
                value: "codex-default",
                resolvedModel: "codex-default",
                displayName: "Codex Default",
                description: "",
              },
              {
                value: "shared-alias",
                resolvedModel: "shared-alias",
                displayName: "Shared Alias",
                description: "",
              },
            ],
          });
        }
        request.progress?.({ kind: "model", model: request.model ?? "codex-default" });
      }
      return { kind: "finished", reply: `Reply from ${request.client}.` };
    });

    await core.setOwnAiProgram("claude-code", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await core.setOwnAiProgram("codex", true);
    const pairings = (await core.getAgents()).pairings;
    const claudeId = pairings.find((p) => p.client === "claude-code")?.id ?? "";
    const codexId = pairings.find((p) => p.client === "codex")?.id ?? "";
    await core.askInNote({ mindId: note.id, pairingId: claudeId, words: "Warm Claude" });
    await waitForTurns(1);
    await core.askInNote({ mindId: note.id, pairingId: codexId, words: "Warm Codex" });
    await waitForTurns(2);

    await preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(Harness, { mindId: note.id, forcedConversationId: null }));
    });
    await flush();

    // Open the Codex model menu while both programs offer shared-alias.
    const modelBtn = container.querySelector('[data-testid="note-ask-model"]') as HTMLElement;
    expect(modelBtn).not.toBeNull();
    await act(async () => {
      openMenuFor(modelBtn);
    });
    await flush(2);
    const sharedItem = [...container.querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Shared Alias"),
    ) as HTMLElement;
    expect(sharedItem).toBeDefined();

    // Remove Codex while the menu is still open; core invalidates Codex's live model list.
    run.setInstalled("codex", false);
    run.setFresh("codex", false);
    await core.listNoteAgents(note.id);

    // Click shared-alias in the still-open Codex menu.
    await act(async () => {
      sharedItem.click();
    });
    await flush();

    // Choice must be recorded against Codex only, never Claude Code.
    expect((await core.noteModels(note.id, null, claudeId)).chosenModel).toBeNull();

    // Refresh agents so Send targets Claude Code (or send untargeted): Claude runs on its own default.
    await act(async () => {
      await preloadAgentsToAsk(note.id);
    });
    await flush();
    expect(container.querySelector('[data-testid="note-ask-model"]')?.textContent).not.toContain(
      "shared-alias",
    );

    const sendBtn = container.querySelector('[data-testid="note-ask-send"]') as HTMLElement;
    await act(async () => {
      sendBtn.click();
    });
    await waitForTurns(3);
    expect(run.runs[2]?.client).toBe("claude-code");
    expect(run.runs[2]?.model).toBeUndefined();

    // Restoring Codex still has shared-alias recorded for Codex.
    run.setInstalled("codex", true);
    run.setFresh("codex", true);
    expect((await core.noteModels(note.id, null, codexId)).chosenModel).toBe("shared-alias");
  });

  // protects=two blank boxes of the same Note intentionally share one model choice (#4104); fails_when=choosing a model in one blank box does not update the sibling blank box of the same Note
  it("keeps two blank boxes of the same Note sharing one model choice", async () => {
    const { core, note, run, waitForTurns, Harness, preloadAgentsToAsk } = await setupComposer();
    run.setOnRun(async (request) => {
      if (request.listModels) {
        request.progress?.({
          kind: "models",
          models: [
            {
              value: "claude-default",
              resolvedModel: "claude-default",
              displayName: "Claude Default",
              description: "",
            },
            {
              value: "claude-alt",
              resolvedModel: "claude-alt",
              displayName: "Claude Alt",
              description: "",
            },
          ],
        });
      }
      request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      return { kind: "finished", reply: "OK." };
    });

    await core.setOwnAiProgram("claude-code", true);
    await core.askInNote({ mindId: note.id, words: "Warm" });
    await waitForTurns(1);
    await preloadAgentsToAsk(note.id);
    if (!container) throw new Error("Missing container");
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          "div",
          null,
          createElement(
            "div",
            { "data-testid": "box-1" },
            createElement(Harness, { mindId: note.id, forcedConversationId: null }),
          ),
          createElement(
            "div",
            { "data-testid": "box-2" },
            createElement(Harness, { mindId: note.id, forcedConversationId: null }),
          ),
        ),
      );
    });
    await flush(6);

    const box1 = () => container?.querySelector('[data-testid="box-1"]') as HTMLElement;
    const box2 = () => container?.querySelector('[data-testid="box-2"]') as HTMLElement;
    await act(async () => {
      (
        box1().querySelector('[data-testid="note-ask-models"]') as HTMLElement & {
          showPopover(): void;
        }
      ).showPopover();
    });
    await flush(2);
    const alt = [...box1().querySelectorAll('[role="menuitemradio"]')].find((el) =>
      el.textContent?.includes("Claude Alt"),
    ) as HTMLElement;
    expect(alt).toBeDefined();
    await act(async () => {
      alt.click();
    });
    await flush(6);
    expect(box1().querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "claude-alt",
    );
    expect(box2().querySelector('[data-testid="note-ask-model"]')?.textContent).toContain(
      "claude-alt",
    );
  });
});
