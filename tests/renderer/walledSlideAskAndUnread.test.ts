import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type AgentPairing, ALL_SHARED_ID, type LibrarySnapshot } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const CLAUDE_ALL: AgentPairing = {
  id: "claude-1",
  name: "Claude Code",
  folderIds: [ALL_SHARED_ID],
  client: "claude-code",
  propose: true,
  lastUsedAt: null,
  createdAt: "2026-12-27T00:00:00.000Z",
};

let logError: ReturnType<typeof vi.fn>;
let listAgentsToAsk: ReturnType<typeof vi.fn>;
let listNoteAgents: ReturnType<typeof vi.fn>;
let getAgents: ReturnType<typeof vi.fn>;
let root: Root | null = null;
let container: HTMLElement;

beforeEach(async () => {
  vi.resetModules();
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  logError = vi.fn();
  listAgentsToAsk = vi.fn(async (mindId: string | null, documentId?: string) =>
    mindId === null && documentId === undefined ? [CLAUDE_ALL] : [],
  );
  listNoteAgents = vi.fn(async () => [CLAUDE_ALL]);
  getAgents = vi.fn(async () => ({
    pairings: [CLAUDE_ALL],
    enabled: true,
    paused: null,
    tickedOnly: [],
    consentTakenBack: [],
    listenerUnavailable: false,
  }));
  const coreBridge = new Proxy(
    {
      on: () => () => undefined,
      listAgentsToAsk,
      listNoteAgents,
      getAgents,
      openHome: vi.fn(async () => undefined),
    },
    {
      get: (each, name) =>
        name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
    },
  );
  const filesBridge = new Proxy(
    { logError },
    {
      get: (each, name) =>
        name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: coreBridge, incarnamindFiles: filesBridge });
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    navigator: { languages: ["en-US"], platform: "MacIntel", userAgent: "node" },
    IS_REACT_ACT_ENVIRONMENT: true,
    incarnamind: coreBridge,
    incarnamindFiles: filesBridge,
  })) {
    vi.stubGlobal(name, value);
  }
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);

  const { installErrorLog } = await import("../../src/renderer/src/errorLog");
  installErrorLog();
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { useNotices } = await import("../../src/renderer/src/notices");
  useNotices.setState({ errors: [], confirmation: null });
  useAppStore.setState({
    library: {
      groups: [{ id: "vault", name: "Harbour Vault", keepInside: true }],
      assignments: [{ documentId: "deck-1", groupId: "vault" }],
    } as unknown as LibrarySnapshot,
  } as never);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

describe("putQuoteInComposer on a kept-inside Document", () => {
  test("shows the kept-inside refusal in English and Simplified Chinese without logging window.uncaught", async () => {
    const { putQuoteInComposer } = await import("../../src/renderer/src/viewer/selectionActions");
    const { useNotices } = await import("../../src/renderer/src/notices");

    putQuoteInComposer({
      documentId: "deck-1",
      documentName: "Harbour deck",
      quote: "Slide 1 text",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      pick: "slide",
    });
    await flush();

    const errors = useNotices.getState().errors;
    expect(errors).toHaveLength(1);
    const wording = errors[0]?.wording;
    expect(wording).toEqual({
      key: "noteAsk.cantReadDocument.walled.one",
      values: { agent: "Claude Code" },
    });
    if (!wording) throw new Error("Expected wording");
    expect(translate("en", wording.key, wording.values)).toBe(
      "Claude Code can’t read this Document: its Folder keeps its work inside it.",
    );
    expect(translate("zh-CN", wording.key, wording.values)).toBe(
      "Claude Code 无法读取这个文档：所在文件夹只在本文件夹内工作。",
    );
    expect(logError).not.toHaveBeenCalled();
  });

  test("catches unexpected failures in putQuoteInComposer, askOwnAiAbout, and askNoteByLink", async () => {
    listAgentsToAsk.mockRejectedValueOnce(new Error("bridge down"));
    listNoteAgents.mockRejectedValueOnce(new Error("note agents down"));
    const { putQuoteInComposer } = await import("../../src/renderer/src/viewer/selectionActions");
    const { askOwnAiAbout, askNoteByLink } = await import("../../src/renderer/src/askYourAi");
    const { useNotices } = await import("../../src/renderer/src/notices");

    putQuoteInComposer({
      documentId: "deck-1",
      documentName: "Harbour deck",
      quote: "Slide 1 text",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      pick: "slide",
    });
    await flush();
    expect(useNotices.getState().errors.some((each) => each.message.includes("bridge down"))).toBe(
      true,
    );

    useNotices.setState({ errors: [] });
    await askOwnAiAbout({ documentIds: ["deck-1"], folderIds: [], tagIds: [] });
    expect(
      useNotices.getState().errors.some((each) => each.message.includes("note agents down")),
    ).toBe(true);

    useNotices.setState({ errors: [] });
    listAgentsToAsk.mockResolvedValueOnce([]);
    listNoteAgents.mockRejectedValueOnce(new Error("link read failed"));
    const outcome = await askNoteByLink("mind-1", "hello");
    expect(outcome).toBe("failed");
    expect(
      useNotices.getState().errors.some((each) => each.message.includes("link read failed")),
    ).toBe(true);
  });
});

describe("note-ask-unread layout in a narrow split pane", () => {
  test("NoteAskPill marks pills with unread reading coverage and CSS wraps unread without shrinking waiting-change words", async () => {
    const pillPath = "../../src/renderer/src/components/noteAsk/NoteAskPill.tsx";
    const { NoteAskPill }: { NoteAskPill: ComponentType<Record<string, unknown>> } = await import(
      pillPath
    );
    const fakeEditor = {
      isDestroyed: false,
      state: { doc: { descendants: () => undefined }, plugins: [] },
      on: () => undefined,
      off: () => undefined,
    };
    await act(() => {
      root?.render(
        createElement(NoteAskPill, {
          ask: {
            conversationId: "c1",
            mindId: "mind-1",
            pairingId: "claude-1",
            agent: "Claude Code",
            turnId: "t1",
            state: "landed",
            startedAt: "2026-12-27T00:00:00.000Z",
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
            problem: null,
            reading: { read: 0, total: 24 },
            queued: [],
            held: [],
            asked: { words: "Draft", quote: "", selection: null },
          },
          mindId: "mind-1",
          editor: fakeEditor,
          onOpen: () => undefined,
          liveWaiting: {
            totalOpen: 1,
            open: [{ mindId: "mind-1", title: "Quarterly harbour ledger", count: 1, here: true }],
          },
        }),
      );
    });
    const pill = container.querySelector('[data-testid="note-ask-pill"]');
    expect(pill?.className).toContain("note-ask-pill-has-unread");
    expect(container.querySelector('[data-testid="note-ask-facts"]')?.textContent).toContain(
      "1 change waits",
    );
    expect(container.querySelector('[data-testid="note-ask-unread"]')?.textContent).toBe(
      "Based on 0 of 24 Documents",
    );

    const css = readFileSync(resolve(process.cwd(), "src/renderer/src/styles.css"), "utf8");
    const block = /\.note-ask-pill\.note-ask-pill-has-unread\s*\{[\s\S]*?\n {2}\}/.exec(css)?.[0];
    expect(block).toBeDefined();
    expect(block).toContain("flex-wrap: wrap");
    expect(block).toContain("height: auto");
    expect(block).toContain("flex: 1 1 auto");
    expect(block).toContain("text-overflow: ellipsis");
  });
});
