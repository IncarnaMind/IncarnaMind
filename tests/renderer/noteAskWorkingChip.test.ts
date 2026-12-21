import type { Editor } from "@tiptap/react";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPairing, Mind, NoteTurnEvent } from "../../src/core/api";

const CLAUDE: AgentPairing = {
  id: "pairing-claude",
  name: "Claude Code",
  folderIds: ["folder-1"],
  client: "claude-code",
  propose: true,
  lastUsedAt: null,
  createdAt: "2026-11-22T09:00:00.000Z",
};

const NOTE_A: Mind = {
  id: "mind-a",
  title: "Ferry log",
  autoTitle: "",
  folderId: "folder-1",
  createdAt: "2026-11-22T09:00:00.000Z",
  updatedAt: "2026-11-22T09:00:00.000Z",
  kind: "note",
};

const NOTE_B: Mind = {
  ...NOTE_A,
  id: "mind-b",
  title: "Harbour brief",
};

const NOTE_C: Mind = {
  ...NOTE_A,
  id: "mind-c",
  title: "Quay schedule",
};

const stopped: string[] = [];
const asked: Record<string, unknown>[] = [];

const page = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;
Object.assign(view.HTMLElement.prototype, {
  getClientRects: () => [{ width: 100, height: 20 }],
  setSelectionRange: () => undefined,
  scrollIntoView: () => undefined,
});

const bridgeListeners = new Map<string, Set<(payload: unknown) => void>>();
const emitBridge = (event: string, payload: unknown) => {
  for (const listener of bridgeListeners.get(event) ?? []) listener(payload);
};

const bridge = {
  on: (event: string, listener: (payload: unknown) => void) => {
    let set = bridgeListeners.get(event);
    if (!set) {
      set = new Set();
      bridgeListeners.set(event, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  },
  listApprovalRequests: async () => [],
  listUserQuestions: async () => [],
  listAgentsToAsk: async () => [CLAUDE],
  listNoteAgents: async () => [CLAUDE],
  listNoteConversations: async () => [],
  noteConversation: async () => [],
  noteConversations: async () => [],
  noteRunningTurns: async () => [],
  noteTurnsForMind: async () => [],
  noteUnseenTurns: async () => [],
  noteTurnNow: async () => null,
  latestNoteConversation: async () => null,
  noteModels: async () => ({
    pairingId: CLAUDE.id,
    client: "claude-code",
    models: [],
    chosenModel: null,
    mode: null,
    chosen: null,
    refused: false,
    offeredModes: [],
  }),
  ownAiModels: async () => [],
  ownAiRunsHere: async () => ["claude-code"],
  stopInNote: vi.fn(async (key: string) => {
    stopped.push(key);
  }),
  askInNote: vi.fn(async (input: Record<string, unknown>) => {
    asked.push(input);
    return {
      kind: "started" as const,
      pairing: CLAUDE,
      conversationId: String(input.conversationId ?? "conv-retry"),
      turnId: "turn-retry",
    };
  }),
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});

Object.assign(view, {
  incarnamind: methods,
  incarnamindFiles: methods,
  reportError: () => undefined,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
});

for (const [key, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  HTMLTextAreaElement: view.HTMLTextAreaElement,
  Element: view.Element,
  Event: view.Event,
  CustomEvent: view.CustomEvent,
  Node: view.Node,
  ResizeObserver: view.ResizeObserver,
  getComputedStyle: () => ({ paddingTop: "0px", paddingBottom: "0px", maxHeight: "none" }),
  navigator: { languages: ["en-US"], language: "en-US", userAgent: "mac" },
  localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { useAppStore } = await import("../../src/renderer/src/store");
const { listen, useNoteAsks, useNoteColumns } = await import("../../src/renderer/src/ownAiInNote");
const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");
const { WindowColumnContext } = await import("../../src/renderer/src/components/tabs/windowColumn");
const { TabPlaceContext } = await import("../../src/renderer/src/components/tabs/tabItems");
const { findThisNoteRunningAsk, resolveNoteAskStopTarget } = await import(
  "../../src/renderer/src/components/noteAsk/noteAskStop"
);
const { markStoppingAsks } = await import("../../src/renderer/src/ownAiStopState");
const noteAskPath = "../../src/renderer/src/components/noteAsk/NoteAsk.tsx";
const { NoteAsk } = (await import(/* @vite-ignore */ noteAskPath)) as {
  NoteAsk: ComponentType<{ mindId: string; editor: Editor }>;
};

const workingAsk = (conversationId: string, mindId: string) => ({
  conversationId,
  mindId,
  turnId: `turn-${conversationId}`,
  pairingId: CLAUDE.id,
  agent: CLAUDE.name,
  client: "claude-code" as const,
  state: "working" as const,
  doing: { kind: "thinking" as const },
  startedAt: "2026-11-22T10:00:00.000Z",
  problem: null,
  versions: null,
  reply: "",
  citations: [],
  checkDoc: null,
  applied: [],
  waiting: [],
  made: [],
  fresh: false,
  renewed: false,
  quiet: false,
  model: null,
  steps: [],
  documentsFound: 0,
  questions: [],
  mode: null,
  modeNew: false,
  queued: [],
  held: [],
  askedIn: null,
  changed: 0,
  asked: { words: "Check this Note", quote: "", selection: null, caret: "" },
});

const stubEditor = (): Editor =>
  ({
    state: {
      selection: { empty: true, from: 0, to: 0 },
      doc: { textBetween: () => "", forEach: () => undefined },
    },
    on: () => undefined,
    off: () => undefined,
  }) as unknown as Editor;

describe("NoteAsk working-Note indicator under concurrent runs (#4230)", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    host?.remove();
    host = null;
    stopped.length = 0;
  });

  // protects=when the conversation is folded and Note A runs its own request while the selected conversation runs in Note B, Note A's foot shows Note A's chip and pill beside Stop (which stops Note A) and names Note B apart with its own button to open Note B, in EN and ZH (#4260); fails_when=Note A's foot shows Working in Note B next to a Stop that stops Note A
  for (const lang of ["en", "zh-CN"] as const) {
    it(`aligns folded Note foot chip and Stop with this Note and names the other running Note apart (${lang})`, async () => {
      const openedMinds: string[] = [];
      const originalOpenMind = useAppStore.getState().openMind;
      useAppStore.setState({
        minds: [NOTE_A, NOTE_B],
        openMind: (id: string) => {
          openedMinds.push(id);
        },
        settings: {
          ...(useAppStore.getState().settings ?? {}),
          language: lang,
        } as ReturnType<typeof useAppStore.getState>["settings"],
        chatReadiness: { ready: false, reason: "no-provider" },
      });
      try {
        await preloadAgentsToAsk(NOTE_A.id);

        useNoteColumns.setState({
          open: false,
          place: "upward",
          activeByPairing: { [CLAUDE.id]: "conv-b" },
          seeded: { [CLAUDE.id]: true },
          draftByMind: {},
        });
        useNoteAsks.setState({
          byConversation: {
            "conv-a": {
              ...workingAsk("conv-a", NOTE_A.id),
              doing: { kind: "call", tool: "read_passages", summary: "Tides", count: 1 },
            },
            "conv-b": {
              ...workingAsk("conv-b", NOTE_B.id),
              doing: { kind: "thinking" },
            },
          },
          pendingByPairing: {},
          lastByMind: {},
          endedByTurn: {},
        });

        const mount = page.createElement("div", {});
        host = mount;
        page.body.append(mount);
        root = createRoot(mount);
        await act(async () => {
          root?.render(createElement(NoteAsk, { mindId: NOTE_A.id, editor: stubEditor() }));
        });
        await act(async () => undefined);

        // No "Working in Harbour brief" chip beside Note A's Stop button.
        expect(mount.querySelector('[data-testid="note-ask-working-note"]')).toBeNull();

        // Chip beside Stop names Note A, and the pill above Stop reflects Note A's run (not Note B's).
        const noteChip = mount.querySelector('[data-testid="note-ask-note-chip"]');
        expect(noteChip?.textContent).toContain("Ferry log");
        const pillText = mount.querySelector('[data-testid="note-ask-pill-text"]');
        expect(pillText?.textContent).toContain("Tides");

        // Note B's running conversation is named apart above Note A's foot, with its own Open button.
        const apart = mount.querySelector('[data-testid="note-ask-other-note-running"]');
        expect(apart).not.toBeNull();
        expect(apart?.textContent).toContain("Harbour brief");
        const openOtherBtn = mount.querySelector(
          '[data-testid="note-ask-other-note-running-open"]',
        ) as HTMLElement | null;
        expect(openOtherBtn).not.toBeNull();
        expect(openOtherBtn?.textContent).toBe(
          lang === "en" ? "Open “Harbour brief”" : "打开“Harbour brief”",
        );
        await act(async () => {
          openOtherBtn?.click();
        });
        expect(openedMinds).toEqual([NOTE_B.id]);

        // Stop in Note A's foot stops Note A's run only.
        const stopBtn = mount.querySelector('[data-testid="note-ask-stop"]') as HTMLElement | null;
        expect(stopBtn).not.toBeNull();
        await act(async () => {
          stopBtn?.click();
        });
        expect(stopped).toEqual(["conv-a"]);
      } finally {
        useAppStore.setState({ openMind: originalOpenMind });
      }
    });
  }

  // protects=with three concurrent runs going, Stop in the open conversation column stops only the conversation shown (showing its Working in chip when working in another Note), never stops a run that is not shown, and Stop in a Note's foot (including narrow fallback with slot=null) stops only that Note's run (#4243); fails_when=column Stop targets the wrong run or stops an unshown run, or narrow fallback with place=column stops another Note's run from the foot
  it("targets the shown conversation in the open column and only this Note in the foot across three concurrent runs (#4243)", async () => {
    useAppStore.setState({
      minds: [NOTE_A, NOTE_B, NOTE_C],
      settings: {
        ...(useAppStore.getState().settings ?? {}),
        language: "en",
      } as ReturnType<typeof useAppStore.getState>["settings"],
      chatReadiness: { ready: false, reason: "no-provider" },
    });
    await preloadAgentsToAsk(NOTE_A.id);

    const mount = page.createElement("div", {});
    const slot = page.createElement("div", {});
    host = mount;
    page.body.append(mount, slot);
    root = createRoot(mount);

    const renderWithColumn = async (columnSlot: HTMLElement | null) => {
      await act(async () => {
        root?.render(
          createElement(
            WindowColumnContext.Provider,
            { value: { slot: columnSlot, tabId: "tab-a", drawn: columnSlot !== null } },
            createElement(
              TabPlaceContext.Provider,
              { value: { tabId: "tab-a", groupId: "group-1" } },
              createElement(NoteAsk, { mindId: NOTE_A.id, editor: stubEditor() }),
            ),
          ),
        );
      });
      await act(async () => undefined);
    };

    const threeRunning = () => ({
      "conv-a": workingAsk("conv-a", NOTE_A.id),
      "conv-b": workingAsk("conv-b", NOTE_B.id),
      "conv-c": workingAsk("conv-c", NOTE_C.id),
    });

    // 1. Column open showing conv-b (working in Note B) while Note A is in front and 3 runs go:
    //    chip names Note B and column Stop targets conv-b only.
    useNoteColumns.setState({
      open: true,
      place: "column",
      activeByPairing: { [CLAUDE.id]: "conv-b" },
      seeded: { [CLAUDE.id]: true },
      draftByMind: {},
    });
    useNoteAsks.setState({
      byConversation: threeRunning(),
      pendingByPairing: {},
      lastByMind: {},
      endedByTurn: {},
    });
    await renderWithColumn(slot);

    expect(slot.querySelector('[data-testid="note-column"]')).not.toBeNull();
    expect(slot.querySelector('[data-testid="note-ask-working-note"]')?.textContent).toContain(
      "Harbour brief",
    );
    const colStop = slot.querySelector('[data-testid="note-ask-stop"]') as HTMLElement | null;
    expect(colStop).not.toBeNull();
    await act(async () => {
      colStop?.click();
    });
    expect(stopped).toEqual(["conv-b"]);
    stopped.length = 0;

    // Pressing Escape inside the open column composer stops the shown conversation (conv-b), never mind-a.
    const colInput = slot.querySelector('[data-testid="note-ask-input"]') as HTMLElement | null;
    expect(colInput).not.toBeNull();
    const reactPropsKey = colInput
      ? Object.keys(colInput).find((key) => key.startsWith("__reactProps$"))
      : undefined;
    const onKeyDown = reactPropsKey
      ? (
          colInput as unknown as Record<
            string,
            {
              onKeyDown?: (event: {
                key: string;
                currentTarget: HTMLElement | null;
                preventDefault: () => void;
                nativeEvent: { isComposing: boolean };
              }) => void;
            }
          >
        )[reactPropsKey]?.onKeyDown
      : undefined;
    expect(onKeyDown).toBeTypeOf("function");
    await act(async () => {
      onKeyDown?.({
        key: "Escape",
        currentTarget: colInput,
        preventDefault: () => undefined,
        nativeEvent: { isComposing: false },
      });
    });
    expect(stopped).toEqual(["conv-b"]);
    stopped.length = 0;

    // Pure target resolution: shownAsk.conversationId wins over a stale prop conversationId, and
    // a folded foot pending turn with null conversationId falls back to this Note's mindId.
    expect(
      resolveNoteAskStopTarget({
        inColumn: true,
        mindId: NOTE_A.id,
        conversationId: "conv-stale",
        shownAsk: workingAsk("conv-b", NOTE_B.id),
        thisNoteRunningAsk: workingAsk("conv-a", NOTE_A.id),
      }),
    ).toEqual({ canStop: true, stopKey: "conv-b" });
    expect(
      resolveNoteAskStopTarget({
        inColumn: false,
        mindId: NOTE_A.id,
        conversationId: "conv-b",
        shownAsk: workingAsk("conv-b", NOTE_B.id),
        thisNoteRunningAsk: { ...workingAsk("pending", NOTE_A.id), conversationId: null },
      }),
    ).toEqual({ canStop: true, stopKey: NOTE_A.id });

    // 2. Column open showing an idle conversation while conv-a, conv-b, conv-c are still running:
    //    no Stop button is shown (never stops a run that is not shown).
    useNoteColumns.setState({
      open: true,
      place: "column",
      activeByPairing: { [CLAUDE.id]: "conv-idle" },
      seeded: { [CLAUDE.id]: true },
      draftByMind: {},
    });
    await renderWithColumn(slot);
    expect(slot.querySelector('[data-testid="note-ask-stop"]')).toBeNull();
    expect(slot.querySelector('[data-testid="note-ask-send"]')).not.toBeNull();

    // 3. Column open showing a pending turn in Note B (conversationId still null) while Note A is in front:
    //    Stop targets mind-b, never mind-a.
    useNoteColumns.setState({
      open: true,
      place: "column",
      activeByPairing: {},
      seeded: { [CLAUDE.id]: true },
      draftByMind: {},
    });
    useNoteAsks.setState({
      byConversation: { "conv-a": workingAsk("conv-a", NOTE_A.id) },
      pendingByPairing: {
        [CLAUDE.id]: { ...workingAsk("pending", NOTE_B.id), conversationId: null },
      },
      lastByMind: {},
      endedByTurn: {},
    });
    await renderWithColumn(slot);
    const pendingStop = slot.querySelector('[data-testid="note-ask-stop"]') as HTMLElement | null;
    expect(pendingStop).not.toBeNull();
    await act(async () => {
      pendingStop?.click();
    });
    expect(stopped).toEqual([NOTE_B.id]);
    stopped.length = 0;

    // 4. Narrow open conversation fallback (place="column", open=true, slot=null):
    //    the open conversation still shows conv-b's run, so Stop targets conv-b (never conv-a/conv-c).
    useNoteColumns.setState({
      open: true,
      place: "column",
      activeByPairing: { [CLAUDE.id]: "conv-b" },
      seeded: { [CLAUDE.id]: true },
      draftByMind: {},
    });
    useNoteAsks.setState({
      byConversation: threeRunning(),
      pendingByPairing: {},
      lastByMind: {},
      endedByTurn: {},
    });
    await renderWithColumn(null);
    const narrowOpenStop = mount.querySelector(
      '[data-testid="note-ask-stop"]',
    ) as HTMLElement | null;
    expect(narrowOpenStop).not.toBeNull();
    await act(async () => {
      narrowOpenStop?.click();
    });
    expect(stopped).toEqual(["conv-b"]);
    stopped.length = 0;

    // 5. Column folded (place="column", open=false -> Note A's foot):
    //    even with conv-b selected, Stop in Note A's foot targets conv-a ONLY.
    useNoteColumns.setState({
      open: false,
      place: "column",
      activeByPairing: { [CLAUDE.id]: "conv-b" },
      seeded: { [CLAUDE.id]: true },
      draftByMind: {},
    });
    await renderWithColumn(slot);
    const footStop = mount.querySelector('[data-testid="note-ask-stop"]') as HTMLElement | null;
    expect(footStop).not.toBeNull();
    await act(async () => {
      footStop?.click();
    });
    expect(stopped).toEqual(["conv-a"]);
    stopped.length = 0;

    // 6. Same Note A foot when Note A is NOT running (only conv-b and conv-c running):
    //    Note A's foot shows NO Stop button (never stops conv-b or conv-c).
    useNoteAsks.setState({
      byConversation: {
        "conv-b": workingAsk("conv-b", NOTE_B.id),
        "conv-c": workingAsk("conv-c", NOTE_C.id),
      },
      pendingByPairing: {},
      lastByMind: {},
      endedByTurn: {},
    });
    await renderWithColumn(slot);
    expect(mount.querySelector('[data-testid="note-ask-stop"]')).toBeNull();
    expect(mount.querySelector('[data-testid="note-ask-send"]')).not.toBeNull();

    slot.remove();
  });

  // protects=Try again on OtherNoteActivityLine for a failed Write notes notice (meeting and memo) carries purpose through askedFromTurn so the retried core ask includes the Transcript (#4267); fails_when=OtherNoteActivityLine retries without purpose
  for (const kind of ["meeting", "memo"] as const) {
    it(`retries a failed ${kind} Write notes notice on OtherNoteActivityLine with its purpose`, async () => {
      asked.length = 0;
      const { OtherNoteActivityLine } = await import(
        "../../src/renderer/src/components/noteAsk/NoteAskPill"
      );
      useAppStore.setState({
        minds: [NOTE_A, NOTE_B],
        settings: {
          ...(useAppStore.getState().settings ?? {}),
          language: "en",
        } as ReturnType<typeof useAppStore.getState>["settings"],
        chatReadiness: { ready: false, reason: "no-provider" },
      });
      await preloadAgentsToAsk(NOTE_B.id);
      await preloadAgentsToAsk(null);
      const mount = page.createElement("div", {});
      host = mount;
      page.body.append(mount);
      root = createRoot(mount);

      const request =
        kind === "memo" ? "Turn this voice memo into clear notes" : "Write the notes from the call";
      const purpose = { kind: "meeting-notes" as const };
      await act(async () => {
        root?.render(
          createElement(OtherNoteActivityLine, {
            mindId: NOTE_A.id,
            editor: stubEditor(),
            notice: {
              conversationId: `conv-${kind}`,
              turnId: `turn-${kind}`,
              mindId: NOTE_B.id,
              mindTitle: NOTE_B.title,
              pairingId: CLAUDE.id,
              agent: CLAUDE.name,
              client: "claude-code",
              state: "failed",
              request,
              quote: "",
              purpose,
              reply: "",
              problem: "timeout",
              changed: 0,
              waiting: [],
              made: [],
              at: "2026-12-09T10:00:00.000Z",
            },
          }),
        );
      });

      const retry = mount.querySelector(
        '[data-testid="note-ask-try-again"]',
      ) as HTMLButtonElement | null;
      expect(retry).not.toBeNull();
      await act(async () => {
        retry?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({
        mindId: NOTE_B.id,
        conversationId: `conv-${kind}`,
        words: request,
        purpose,
      });
    });
  }

  // protects=OtherNoteActivityLine Try again on a failed turn about selected words shows Try again and sends both request and quote, matching main (#4267); fails_when=quoted unseen notices hide Try again or drop the quote
  it("shows Try again on OtherNoteActivityLine for a failed quoted notice and sends request and quote", async () => {
    asked.length = 0;
    const { OtherNoteActivityLine } = await import(
      "../../src/renderer/src/components/noteAsk/NoteAskPill"
    );
    useAppStore.setState({
      minds: [NOTE_A, NOTE_B],
      settings: {
        ...(useAppStore.getState().settings ?? {}),
        language: "en",
      } as ReturnType<typeof useAppStore.getState>["settings"],
      chatReadiness: { ready: false, reason: "no-provider" },
    });
    await preloadAgentsToAsk(NOTE_B.id);
    await preloadAgentsToAsk(null);
    const mount = page.createElement("div", {});
    host = mount;
    page.body.append(mount);
    root = createRoot(mount);

    await act(async () => {
      root?.render(
        createElement(OtherNoteActivityLine, {
          mindId: NOTE_A.id,
          editor: stubEditor(),
          notice: {
            conversationId: "conv-quoted",
            turnId: "turn-quoted",
            mindId: NOTE_B.id,
            mindTitle: NOTE_B.title,
            pairingId: CLAUDE.id,
            agent: CLAUDE.name,
            client: "claude-code",
            state: "failed",
            request: "Tighten this paragraph",
            quote: "Selected sentence.",
            reply: "",
            problem: "timeout",
            changed: 0,
            waiting: [],
            made: [],
            at: "2026-12-09T10:00:00.000Z",
          },
        }),
      );
    });

    const retry = mount.querySelector(
      '[data-testid="note-ask-try-again"]',
    ) as HTMLButtonElement | null;
    expect(retry).not.toBeNull();
    await act(async () => {
      retry?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      mindId: NOTE_B.id,
      conversationId: "conv-quoted",
      words: "Tighten this paragraph",
      quote: "Selected sentence.",
    });
  });

  // protects=a pending Note A placeholder keeps footConversationId null instead of leaking selected Note B's conversationId, and an expanded upward conversation targets the shown conversation; fails_when=pending Note A submits into Note B or expanded upward diverges from the displayed turns
  it("preserves null footConversationId for pending Note A and keeps expanded upward aligned with shown conversation", async () => {
    const { cachedTurnsForFoot, resolveNoteAskFootState } = await import(
      "../../src/renderer/src/components/noteAsk/noteAskStop"
    );
    const pendingNoteA = {
      ...workingAsk("conv-pending-a", NOTE_A.id),
      conversationId: null,
    };
    const runningNoteB = workingAsk("conv-b", NOTE_B.id);

    const folded = resolveNoteAskFootState({
      inColumn: false,
      mindId: NOTE_A.id,
      conversationId: "conv-b",
      shownAsk: runningNoteB,
      thisNoteRunningAsk: pendingNoteA,
    });
    expect(folded.footAsk).toBe(pendingNoteA);
    expect(folded.footConversationId).toBeNull();
    expect(folded.otherRunningAsk).toBe(runningNoteB);

    const expandedUpward = resolveNoteAskFootState({
      inColumn: true,
      mindId: NOTE_A.id,
      conversationId: "conv-b",
      shownAsk: runningNoteB,
      thisNoteRunningAsk: pendingNoteA,
    });
    expect(expandedUpward.footAsk).toBe(runningNoteB);
    expect(expandedUpward.footConversationId).toBe("conv-b");
    expect(expandedUpward.otherRunningAsk).toBeNull();

    // cachedTurnsForFoot never returns Note B's allTurns when foot targets Note A.
    const fakeTurnsB = [{ id: "t-b" }] as unknown as import("../../src/core/api").NoteTurn[];
    expect(cachedTurnsForFoot("conv-a", "conv-b", fakeTurnsB, null)).toBeNull();
    expect(cachedTurnsForFoot("conv-b", "conv-b", fakeTurnsB, null)).toBe(fakeTurnsB);
  });

  // protects=Item 4 (#4392): clicking Stop shows immediately that Stop was pressed (button disabled with aria-busy, data-stopping, and Stopping… / 正在停止… label, plus pill text) while the backend settles a silent editor, and preserves stopping across working ticks until the turn ends; fails_when=Stop button stays unchanged and enabled during the 2 s silent-editor settle
  for (const lang of ["en", "zh-CN"] as const) {
    it(`shows Stop was pressed at once while a run settles (${lang})`, async () => {
      useAppStore.setState({
        minds: [NOTE_A],
        settings: {
          ...(useAppStore.getState().settings ?? {}),
          language: lang,
        } as ReturnType<typeof useAppStore.getState>["settings"],
        chatReadiness: { ready: false, reason: "no-provider" },
      });
      await preloadAgentsToAsk(NOTE_A.id);
      useNoteColumns.setState({
        open: false,
        place: "upward",
        activeByPairing: { [CLAUDE.id]: "conv-stop-ui" },
        seeded: { [CLAUDE.id]: true },
        draftByMind: {},
      });
      useNoteAsks.setState({
        byConversation: { "conv-stop-ui": workingAsk("conv-stop-ui", NOTE_A.id) },
        pendingByPairing: {},
        lastByMind: {},
        endedByTurn: {},
      });

      const mount = page.createElement("div", {});
      host = mount;
      page.body.append(mount);
      root = createRoot(mount);
      await act(async () => {
        root?.render(createElement(NoteAsk, { mindId: NOTE_A.id, editor: stubEditor() }));
      });
      await act(async () => undefined);

      const stopBtn = mount.querySelector(
        '[data-testid="note-ask-stop"]',
      ) as HTMLButtonElement | null;
      expect(stopBtn).not.toBeNull();
      expect(stopBtn?.disabled).toBe(false);
      expect(stopBtn?.getAttribute("data-stopping")).toBeNull();
      expect(stopBtn?.getAttribute("aria-label")).toBe(lang === "en" ? "Stop" : "停止");

      await act(async () => {
        stopBtn?.click();
      });
      expect(stopped).toEqual(["conv-stop-ui"]);
      expect(stopBtn?.disabled).toBe(true);
      expect(stopBtn?.getAttribute("aria-busy")).toBe("true");
      expect(stopBtn?.getAttribute("data-stopping")).toBe("");
      const expectedStopping = lang === "en" ? "Stopping…" : "正在停止…";
      expect(stopBtn?.getAttribute("aria-label")).toBe(expectedStopping);
      expect(stopBtn?.getAttribute("title")).toBe(expectedStopping);

      const pill = mount.querySelector('[data-testid="note-ask-pill"]');
      expect(pill?.getAttribute("data-stopping")).toBe("");
      const pillText = mount.querySelector('[data-testid="note-ask-pill-text"]');
      expect(pillText?.textContent).toBe(expectedStopping);

      // Stopping state persists across real agents.noteTurn working ticks for the same turn,
      // and clears when a new turn starts (fails if shouldKeepStopping is removed from ownAiInNote.ts).
      listen();
      const baseTurnEvent: Omit<NoteTurnEvent, "turnId"> = {
        conversationId: "conv-stop-ui",
        mindId: NOTE_A.id,
        pairingId: CLAUDE.id,
        state: "working",
        doing: { kind: "call", tool: "read_mind", summary: NOTE_A.title, count: 1 },
        problem: null,
        reply: "",
        startedAt: "2026-11-22T09:00:00.000Z",
        applied: [],
        waiting: [],
        made: [],
        noteChanges: [],
        fresh: false,
        renewed: false,
        quiet: false,
        model: null,
        steps: [],
        documentsFound: 0,
        questions: [],
        mode: null,
        modeNew: false,
        queued: [],
        held: [],
        askedIn: null,
        citations: [],
        checkDoc: null,
      };
      await act(async () => {
        emitBridge("agents.noteTurn", {
          ...baseTurnEvent,
          turnId: "turn-conv-stop-ui",
          queued: ["turn-next"],
        });
      });
      expect(useNoteAsks.getState().byConversation["conv-stop-ui"]?.stopping).toBe(true);
      expect(stopBtn?.disabled).toBe(true);
      expect(stopBtn?.getAttribute("data-stopping")).toBe("");
      expect(stopBtn?.getAttribute("aria-label")).toBe(expectedStopping);
      expect(pill?.getAttribute("data-stopping")).toBe("");
      expect(pillText?.textContent).toBe(expectedStopping);

      // A queued follow-up turn taking over the conversation clears stopping and re-enables Stop.
      await act(async () => {
        emitBridge("agents.noteTurn", {
          ...baseTurnEvent,
          turnId: "turn-next",
          startedAt: "2026-11-22T09:00:05.000Z",
        });
      });
      expect(useNoteAsks.getState().byConversation["conv-stop-ui"]?.stopping).toBeUndefined();
      expect(stopBtn?.disabled).toBe(false);
      expect(stopBtn?.getAttribute("data-stopping")).toBeNull();
      expect(pill?.getAttribute("data-stopping")).toBeNull();

      // Stopping again and receiving a "stopped" event that keeps the ask in byConversation (wrote
      // before Stop) clears stopping (fails if event.state === "working" is removed from shouldKeepStopping).
      await act(async () => {
        stopBtn?.click();
      });
      expect(useNoteAsks.getState().byConversation["conv-stop-ui"]?.stopping).toBe(true);
      expect(
        mount.querySelector('[data-testid="note-ask-pill"]')?.getAttribute("data-stopping"),
      ).toBe("");
      await act(async () => {
        emitBridge("agents.noteTurn", {
          ...baseTurnEvent,
          state: "stopped",
          turnId: "turn-next",
          doing: null,
          applied: [{ mindId: NOTE_A.id, title: NOTE_A.title, added: 1, removed: 0, tables: 0 }],
        });
      });
      expect(useNoteAsks.getState().byConversation["conv-stop-ui"]?.state).toBe("stopped");
      expect(useNoteAsks.getState().byConversation["conv-stop-ui"]?.stopping).toBeUndefined();
      expect(
        mount.querySelector('[data-testid="note-ask-pill"]')?.getAttribute("data-stopping") ?? null,
      ).toBeNull();
    });
  }

  // protects=the folded box's Stop targets the active program's running or pending request in this Note rather than an earlier running conversation of another program (#4392); fails_when=findThisNoteRunningAsk picks the first byConversation entry for the Note regardless of pairingId
  it("targets the active program's request in the folded box instead of another program's earlier run", () => {
    const codexRunning = {
      ...workingAsk("conv-codex", NOTE_A.id),
      pairingId: "pairing-codex",
      agent: "Codex",
      client: "codex" as const,
    };
    const claudeRunning = {
      ...workingAsk("conv-claude", NOTE_A.id),
      pairingId: CLAUDE.id,
      agent: CLAUDE.name,
    };
    const claudePending = {
      ...workingAsk("conv-unused", NOTE_A.id),
      conversationId: null,
      turnId: null,
      pairingId: CLAUDE.id,
      agent: CLAUDE.name,
    };
    const otherNoteOnClaude = workingAsk("conv-other-note", NOTE_B.id);

    // Case 1: Codex started first in byConversation, then Claude Code has a pending request on NOTE_A.
    const foundPending = findThisNoteRunningAsk(
      {
        byConversation: { "conv-codex": codexRunning, "conv-other-note": otherNoteOnClaude },
        pendingByPairing: { [CLAUDE.id]: claudePending },
      },
      NOTE_A.id,
      CLAUDE.id,
      otherNoteOnClaude,
    );
    expect(foundPending?.pairingId).toBe(CLAUDE.id);
    expect(foundPending?.conversationId).toBeNull();

    // Case 2: Codex started first in byConversation, then Claude Code has its own running conversation on NOTE_A.
    const foundRunning = findThisNoteRunningAsk(
      {
        byConversation: {
          "conv-codex": codexRunning,
          "conv-claude": claudeRunning,
          "conv-other-note": otherNoteOnClaude,
        },
        pendingByPairing: {},
      },
      NOTE_A.id,
      CLAUDE.id,
      otherNoteOnClaude,
    );
    expect(foundRunning?.conversationId).toBe("conv-claude");
    expect(foundRunning?.pairingId).toBe(CLAUDE.id);

    // Case 3: When Claude Code has no run in NOTE_A, fall back to Codex's running conversation on NOTE_A.
    const foundFallback = findThisNoteRunningAsk(
      {
        byConversation: { "conv-codex": codexRunning, "conv-other-note": otherNoteOnClaude },
        pendingByPairing: {},
      },
      NOTE_A.id,
      CLAUDE.id,
      otherNoteOnClaude,
    );
    expect(foundFallback?.conversationId).toBe("conv-codex");
  });

  // protects=Item 2 (#4392 comment 7752868098): Stopping state is keyed by conversation/run, never by Note, so stopping a pending send (before its conversationId arrives) or one conversation on a Note never marks another running conversation or pending send of the same Note as Stopping; fails_when=markStoppingAsks matches byConversation or sibling pendingByPairing entries by mindId
  for (const lang of ["en", "zh-CN"] as const) {
    it(`does not show Stopping on another running conversation of the same Note (${lang})`, async () => {
      const otherPairingId = "pairing-codex-other";
      useAppStore.setState({
        minds: [NOTE_A],
        settings: {
          ...(useAppStore.getState().settings ?? {}),
          language: lang,
        } as ReturnType<typeof useAppStore.getState>["settings"],
        chatReadiness: { ready: false, reason: "no-provider" },
      });
      await preloadAgentsToAsk(NOTE_A.id);

      const runningConvA = workingAsk("conv-same-note-a", NOTE_A.id);
      const runningConvB = {
        ...workingAsk("conv-same-note-b", NOTE_A.id),
        pairingId: otherPairingId,
        agent: "Codex",
        client: "codex" as const,
      };
      const pendingSendSameNote = {
        ...workingAsk("pending-same-note", NOTE_A.id),
        conversationId: null,
        turnId: null,
        startedAt: "2026-11-22T10:05:00.000Z",
      };
      const otherPendingSameNote = {
        ...workingAsk("pending-other-pairing", NOTE_A.id),
        conversationId: null,
        turnId: null,
        pairingId: otherPairingId,
        agent: "Codex",
        client: "codex" as const,
        startedAt: "2026-11-22T10:06:00.000Z",
      };

      // Pure state check: stopping with a bare mindId key must never mark any running byConversation entry.
      const barePatch = markStoppingAsks(
        {
          byConversation: {
            [runningConvA.conversationId]: runningConvA,
            [runningConvB.conversationId]: runningConvB,
          },
          pendingByPairing: {
            [CLAUDE.id]: pendingSendSameNote,
          },
        },
        NOTE_A.id,
      );
      expect(barePatch.byConversation).toBeUndefined();
      expect(barePatch.pendingByPairing?.[CLAUDE.id]?.stopping).toBe(true);

      // Mounted check: Note A has a running conversation (conv-same-note-b) AND a pending send
      // (CLAUDE.id, conversationId still null) AND another pairing's pending send on Note A.
      useNoteColumns.setState({
        open: true,
        place: "column",
        activeByPairing: {},
        seeded: { [CLAUDE.id]: true },
        draftByMind: {},
      });
      useNoteAsks.setState({
        byConversation: {
          [runningConvB.conversationId]: runningConvB,
        },
        pendingByPairing: {
          [CLAUDE.id]: pendingSendSameNote,
          [otherPairingId]: otherPendingSameNote,
        },
        lastByMind: {},
        endedByTurn: {},
      });

      const mount = page.createElement("div", {});
      host = mount;
      page.body.append(mount);
      root = createRoot(mount);
      const slot = page.createElement("div", {});
      mount.append(slot);
      const renderInColumn = async () => {
        await act(async () => {
          root?.render(
            createElement(
              WindowColumnContext.Provider,
              { value: { slot, tabId: "tab-a", drawn: true } },
              createElement(
                TabPlaceContext.Provider,
                { value: { tabId: "tab-a", groupId: "group-1" } },
                createElement(NoteAsk, { mindId: NOTE_A.id, editor: stubEditor() }),
              ),
            ),
          );
        });
        await act(async () => undefined);
      };
      await renderInColumn();

      const stopBtn = slot.querySelector(
        '[data-testid="note-ask-stop"]',
      ) as HTMLButtonElement | null;
      expect(stopBtn).not.toBeNull();
      await act(async () => {
        stopBtn?.click();
      });

      const afterStop = useNoteAsks.getState();
      // The stopped pending send is marked stopping, while the other running conversation and
      // the other pairing's pending send on the same Note stay NOT stopping.
      expect(afterStop.pendingByPairing[CLAUDE.id]?.stopping).toBe(true);
      expect(afterStop.pendingByPairing[otherPairingId]?.stopping).toBeUndefined();
      expect(afterStop.byConversation[runningConvB.conversationId]?.stopping).toBeUndefined();
      expect(stopBtn?.disabled).toBe(true);
      expect(stopBtn?.getAttribute("data-stopping")).toBe("");

      // Switching the column to the other running conversation on the same Note shows an enabled Stop button.
      useNoteColumns.setState({
        open: true,
        place: "column",
        activeByPairing: { [CLAUDE.id]: runningConvB.conversationId },
        seeded: { [CLAUDE.id]: true },
        draftByMind: {},
      });
      await renderInColumn();
      const otherStopBtn = slot.querySelector(
        '[data-testid="note-ask-stop"]',
      ) as HTMLButtonElement | null;
      expect(otherStopBtn).not.toBeNull();
      expect(otherStopBtn?.disabled).toBe(false);
      expect(otherStopBtn?.getAttribute("data-stopping")).toBeNull();
      expect(otherStopBtn?.getAttribute("aria-label")).toBe(lang === "en" ? "Stop" : "停止");
      expect(
        slot.querySelector('[data-testid="note-ask-pill"]')?.getAttribute("data-stopping") ?? null,
      ).toBeNull();

      // Stopping conv-same-note-a leaves conv-same-note-b on the same Note unaffected.
      useNoteAsks.setState({
        byConversation: {
          [runningConvA.conversationId]: runningConvA,
          [runningConvB.conversationId]: runningConvB,
        },
        pendingByPairing: {},
        lastByMind: {},
        endedByTurn: {},
      });
      useNoteColumns.setState({
        open: true,
        place: "column",
        activeByPairing: { [CLAUDE.id]: runningConvA.conversationId },
        seeded: { [CLAUDE.id]: true },
        draftByMind: {},
      });
      await renderInColumn();
      const convAStop = slot.querySelector(
        '[data-testid="note-ask-stop"]',
      ) as HTMLButtonElement | null;
      await act(async () => {
        convAStop?.click();
      });
      expect(useNoteAsks.getState().byConversation[runningConvA.conversationId]?.stopping).toBe(
        true,
      );
      expect(
        useNoteAsks.getState().byConversation[runningConvB.conversationId]?.stopping,
      ).toBeUndefined();
    });
  }
});
