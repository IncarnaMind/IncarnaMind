/**
 * With no model set up (#3612, #3767), the assistant panel is never shown: nothing offers it, and
 * every way that opened it either hands the request to the User's own AI or isn't offered. A User
 * with a model keeps what they had. One who disconnected their AI, or never connected one, has the
 * Note's foot say what asking needs (#3764). Each test is a row of the pull request's case table.
 */
import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type AgentActivity,
  type AgentPairing,
  type AskAgentInput,
  type AssistantPlace,
  type ChatReadiness,
  DEFAULT_ASSISTANT,
  type TabItem,
  type WindowLayout,
} from "../../src/core/api";

const page = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
Object.defineProperty(page, "implementation", { value: { createHTMLDocument: () => page } });
const view = page.defaultView;

const MIND = "mind-ferries";
/** A second Note of the same Folder, opened beside the first. */
const OTHER = "mind-harbour";
/** A Note no connected AI may read, as the example a new User has open. */
const EXAMPLE = "mind-example";
const DOC = "doc-tariffs";
const pairing = (name: string): AgentPairing => ({
  id: `pairing-${name}`,
  name,
  folderIds: ["folder-ferries"],
  client: "claude-code",
  propose: true,
  lastUsedAt: null,
  createdAt: "2026-11-22T09:00:00.000Z",
});
const CLAUDE = pairing("Claude Code");

const bridge = {
  /** The agents that can read each Note or Document, by `${mindId}/${documentId}`. */
  readers: new Map<string, AgentPairing[]>(),
  asked: [] as AskAgentInput[],
  editWithAi: vi.fn(() => new Promise(() => undefined)),
  getConversation: vi.fn(async () => ({ messages: [] })),
  askMeetingHelp: vi.fn(async () => ({
    asked: true,
    conversation: { id: "conversation-help" },
    answerId: "answer-help",
  })),
  showMeetingPanel: vi.fn(),
  /** What the core tells the windows of each call an agent made. */
  calls: [] as ((activity: AgentActivity) => void)[],
  on: (event: string, listener: (activity: AgentActivity) => void) => {
    if (event === "agents.activity") bridge.calls.push(listener);
    return () => undefined;
  },
  listAgentsToAsk: async (mindId: string | null, documentId?: string) =>
    bridge.readers.get(`${mindId}/${documentId ?? ""}`) ?? [],
  /** Connecting the User's own AI is on: it stays on once they disconnect the last one. */
  agentsOn: false,
  getAgents: async () => ({ enabled: bridge.agentsOn, pairings: [] }),
  /** Whether the User's command-line AI runs on this computer, so a Note has its own input. */
  runsHere: [] as string[],
  ownAiRunsHere: async () => bridge.runsHere,
  askAgent: async (input: AskAgentInput) => {
    bridge.asked.push(input);
    return { kind: "copy", text: "The line" };
  },
  frontAgent: async () => false,
  listConversations: async () => [],
  listAgentRequests: async () => [],
  wallOfTurn: async () => null,
  askInConversation: async () => ({
    asked: false,
    reason: "not-ready",
    readiness: { ready: false, reason: "no-provider" },
  }),
  layout: null as WindowLayout | null,
  changeLayout: async (_window: string, change: { place: Partial<AssistantPlace> }) => {
    const layout = bridge.layout as WindowLayout;
    bridge.layout = { ...layout, assistant: { ...layout.assistant, ...change.place } };
    return bridge.layout;
  },
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
const globals: Record<string, unknown> = {
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  CustomEvent: view.CustomEvent,
  Node: view.Node,
  MutationObserver: view.MutationObserver,
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "" }),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  CSS: { escape: (value: string) => value },
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
vi.stubGlobal("navigator", {
  userAgent: "node",
  platform: "MacIntel",
  clipboard: { writeText: async () => undefined },
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
await import("../../src/renderer/src/commands/app");
const { commands } = await import("../../src/renderer/src/commands/registry");
const { noteHandle } = await import("../../src/renderer/src/commands/handles");
const { useAppStore } = await import("../../src/renderer/src/store");
const { openConversation, useConversations } = await import("../../src/renderer/src/conversations");
const { closeOldConversation, useOldConversationSheet } = await import(
  "../../src/renderer/src/oldConversationSheet"
);
const { requestEdit, useEdits } = await import("../../src/renderer/src/editWithAi");
const { explainSelection } = await import("../../src/renderer/src/editor/explainSelection");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { putQuoteInComposer } = await import("../../src/renderer/src/viewer/selectionActions");
const { askHelpInAssistant } = await import("../../src/renderer/src/meetingHelp");
const { useMeetings } = await import("../../src/renderer/src/meetings");
const { clearPickedPillAgents, useNoAiConnected, useNoAiForNote, useOwnAiPillAt, useOwnAiRead } =
  await import("../../src/renderer/src/ownAiPanel");
// Loaded by path, as the other component tests are: the node typecheck reads no JSX.
const menuLinePath = "../../src/renderer/src/editor/useMenuEditLine.ts";
const {
  useMenuEditLine,
}: { useMenuEditLine: (editor: Editor, mindId: string, readOnly: boolean) => void } = await import(
  menuLinePath
);
const noteFootAskPath = "../../src/renderer/src/components/noteAsk/NoteFootAsk.tsx";
const {
  NoteFootAsk,
}: { NoteFootAsk: (props: { mindId: string; example?: boolean }) => React.JSX.Element | null } =
  await import(noteFootAskPath);
const { AppliedEditLine, appliedLineIn } = await import(
  "../../src/renderer/src/editor/appliedEditLine"
);
const { translate } = await import("../../src/shared/i18n");
const { QUIET_AFTER_MS, useAgentAsked } = await import("../../src/renderer/src/askedAgent");

const NO_MODEL: ChatReadiness = { ready: false, reason: "no-provider" };
const MODEL = {
  ready: true,
  provider: { id: "anthropic", kind: "anthropic" },
  modelId: "claude-haiku-5-5",
  consent: "not-required",
} as unknown as ChatReadiness;

/** "disconnected": their own AI was connected, and they disconnected it (#3764). */
type Kind = "own AI" | "model" | "neither" | "disconnected";
const READINESS: Record<Kind, ChatReadiness> = {
  "own AI": NO_MODEL,
  model: MODEL,
  neither: NO_MODEL,
  disconnected: NO_MODEL,
};

/** The window of a User of `kind`, with one tab in front, as the core keeps it. */
function user(kind: Kind, { item = { kind: "mind", mindId: MIND } } = {} as { item?: TabItem }) {
  const readers = kind === "neither" || kind === "disconnected" ? [] : [CLAUDE];
  bridge.agentsOn = kind !== "neither";
  bridge.readers = new Map([
    ["null/", readers],
    [`${MIND}/`, readers],
    [`${OTHER}/`, readers],
    [`null/${DOC}`, readers],
  ]);
  bridge.layout = {
    groups: [
      {
        id: "group",
        tabs: [{ id: "tab", item, preview: false, pinned: false, place: null, opened: 0 }],
        activeTabId: "tab",
        width: 1,
      },
    ],
    focusedGroupId: "group",
    reopenable: 0,
    conversationId: null,
    assistant: DEFAULT_ASSISTANT,
  } as WindowLayout;
  useAppStore.setState({
    chatReadiness: READINESS[kind],
    minds: [{ id: MIND, title: "Ferry report", autoTitle: "", folderId: "folder-ferries" }],
    documents: [{ id: DOC, name: "Tariffs" }],
    settings: { language: "en", user: {}, device: { gettingStarted: {} }, meetingAudio: "mic" },
    layout: bridge.layout,
  } as never);
}

let unmount: (() => Promise<void>) | null = null;
const state = {
  /** The pill at the foot of the Note `MIND`, of `OTHER`, and of `EXAMPLE`. */
  pill: null as ReturnType<typeof useOwnAiPillAt>,
  otherPill: null as ReturnType<typeof useOwnAiPillAt>,
  examplePill: null as ReturnType<typeof useOwnAiPillAt>,
  /** The Note's foot says asking needs their AI, with Connect your AI. */
  noAi: false,
  /** Nothing offers to ask: the viewer's Ask about this goes. */
  noneConnected: false,
};

/** Draws what the Workbench and the Note's foot read, so the agents are read as the window reads them. */
async function shown() {
  const container = page.createElement("div", {});
  page.body.append(container);
  const root = createRoot(container);
  const Probe = () => {
    useOwnAiRead();
    state.pill = useOwnAiPillAt(MIND);
    state.otherPill = useOwnAiPillAt(OTHER);
    state.examplePill = useOwnAiPillAt(EXAMPLE);
    state.noAi = useNoAiForNote(MIND);
    state.noneConnected = useNoAiConnected();
    return null;
  };
  await act(async () => root.render(createElement(Probe)));
  await act(async () => undefined);
  await act(async () => undefined);
  unmount = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  return state;
}

const SELECTED = "Fuel cost doubled over the year.";

/** A Note with one paragraph, its words selected, lent to the commands as the Note in focus. */
function selectedNote(): { editor: Editor; doc: Y.Doc } {
  const editor = new Editor({
    element: page.createElement("div", {}),
    extensions: [
      ...noteExtensions(),
      AppliedEditLine.configure({
        translate: (key, params) => translate("en", key, params),
        undoKeys: () => "⌘Z",
      }),
    ],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: SELECTED }] },
      ],
    },
  });
  editor.commands.setTextSelection({ from: 1, to: SELECTED.length + 1 });
  const doc = new Y.Doc();
  noteHandle.current = { editor, mindId: MIND, doc, place: "tab" };
  const done = unmount;
  unmount = async () => {
    await done?.();
    noteHandle.current = null;
    editor.destroy();
  };
  return { editor, doc };
}

const NO_CONTEXT = { selection: [], focus: null, surface: "mind" } as const;
const offered = (id: Parameters<typeof commands.get>[0], ctx = NO_CONTEXT) => {
  const command = commands.get(id);
  if (!command) throw new Error(`No command ${id}.`);
  return command.when?.({ ...ctx }) ?? true;
};

beforeEach(() => {
  clearPickedPillAgents();
  bridge.asked = [];
  bridge.runsHere = [];
  bridge.editWithAi.mockClear();
  bridge.getConversation.mockClear();
  bridge.showMeetingPanel.mockClear();
  useEdits.setState({ pending: {}, problems: {} });
  useAgentAsked.setState({ byKey: {} });
});
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe("the Note's foot", () => {
  // protects=#3764, #3767, #4255: their AI disconnected or never connected (a profile that still has a model in the app included), the Note's foot says what asking needs; one connected has no such line; fails_when=the line fails to show for a profile with no AI of its own, or shows with one connected
  test("no AI of theirs: the Note's foot says what asking needs", async () => {
    user("disconnected");
    expect(await shown()).toMatchObject({ pill: null, noAi: true, noneConnected: true });
    await unmount?.();
    user("own AI");
    expect(await shown()).toMatchObject({ noAi: false, noneConnected: false });
    await unmount?.();
    user("neither");
    expect(await shown()).toMatchObject({ noAi: true, noneConnected: true });
    await unmount?.();
    // A profile with a model in the app and no AI of its own also sees "Asking needs your AI · Connect your AI".
    user("model");
    bridge.readers = new Map();
    expect(await shown()).toMatchObject({ noAi: true, noneConnected: true });
  });
});

describe("⌘J", () => {
  // protects=row 4: ⌘J asks the own AI about the Note in front, or the Document in front with the question typed there, and is offered nowhere there is nothing to hand over; with no AI connected it is still offered, for Connect your AI; fails_when=it asks nothing, asks about the wrong thing, or is offered on the Library
  test("asks about the Note, or the Document, in front", async () => {
    user("own AI");
    await shown();
    await commands.run("composer.focus");
    expect(bridge.asked).toEqual([{ pairingId: CLAUDE.id, mindId: MIND, ask: { kind: "note" } }]);
    await unmount?.();

    bridge.asked = [];
    user("own AI", { item: { kind: "document", documentId: DOC } });
    await shown();
    await commands.run("composer.focus");
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: null,
        ask: { kind: "question", text: "" },
        onScreen: [DOC],
        scope: null,
      },
    ]);
    await unmount?.();

    user("own AI", { item: { kind: "library" } });
    await shown();
    expect(offered("composer.focus")).toBe(false);
    await unmount?.();

    user("neither");
    await shown();
    expect(offered("composer.focus")).toBe(true);
  });

  // protects=a Note no connected AI may read (the example a new User has open) gives way to the Document opened beside it: ⌘J asks about that Document, and no pill floats over it (#3764); fails_when=⌘J asks nothing, as on the first run's example Note with a file opened beside it, or a pill stands over the Document
  test("a Note no AI may read beside a Document: asks about the Document", async () => {
    user("own AI");
    bridge.readers.set(`${EXAMPLE}/`, []);
    const tab = (id: string, item: TabItem) => ({
      id: `group-${id}`,
      tabs: [{ id, item, preview: false, pinned: false, place: null, opened: 0 }],
      activeTabId: id,
      width: 1,
    });
    bridge.layout = {
      ...(bridge.layout as WindowLayout),
      groups: [
        tab("example", { kind: "mind", mindId: EXAMPLE }),
        tab("file", { kind: "document", documentId: DOC }),
      ],
      focusedGroupId: "group-file",
    } as WindowLayout;
    useAppStore.setState({ layout: bridge.layout });
    expect((await shown()).examplePill).toBeNull();
    await commands.run("composer.focus");
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: null,
        ask: { kind: "question", text: "" },
        onScreen: [DOC],
        scope: null,
      },
    ]);
  });

  // protects=row 4: with words selected in the Note and no menu field to take them, ⌘J hands them to the own AI for the User to say what to do; fails_when=it asks about the whole Note or nothing
  test("with words selected in the Note, hands them over", async () => {
    user("own AI");
    await shown();
    selectedNote();
    await commands.run("composer.focus");
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: MIND,
        ask: { kind: "selection", action: "edit", text: SELECTED, blockIds: ["p1"] },
      },
    ]);
  });

  /** The Note's own input, as NoteAsk draws it, its focus watched. */
  function noteInput() {
    const input = page.createElement("textarea", {});
    input.setAttribute("data-note-ask-input", MIND);
    const focus = vi.fn();
    input.focus = focus;
    page.body.append(input);
    const done = unmount;
    unmount = async () => {
      input.remove();
      await done?.();
    };
    return focus;
  }

  // protects=#3764: with their own AI running on this computer, ⌘J puts the caret in the Note's own input, the words selected kept as its quote, and opens no other app; fails_when=it hands the words to their AI's app, or the input isn't focused
  test("a Note with its own input: the caret goes there, the words still selected", async () => {
    bridge.runsHere = ["claude-code"];
    user("own AI");
    await shown();
    const { editor } = selectedNote();
    const focus = noteInput();
    await commands.run("composer.focus");
    expect(focus).toHaveBeenCalledOnce();
    expect(bridge.asked).toEqual([]);
    expect(editor.state.selection.empty).toBe(false);
  });

  // protects=#3764: Edit with AI… and Translate… from ⌘K, with nothing said yet, put the caret in the Note's own input, where the User says it; fails_when=either hands the words over by a link, which opens a terminal for Claude Code
  test.each(["edit.withAi", "edit.translate"] as const)("%s with its own input", async (id) => {
    bridge.runsHere = ["claude-code"];
    user("own AI");
    await shown();
    selectedNote();
    const focus = noteInput();
    await commands.run(id);
    expect(focus).toHaveBeenCalledOnce();
    expect(bridge.asked).toEqual([]);
  });

  // protects=#3764: their AI disconnected, ⌘J goes to Connect your AI at the Note's foot and hands nothing over; fails_when=it opens the panel, asks an AI, or does nothing
  test("no AI of theirs reads the Note: Connect your AI takes the focus", async () => {
    user("disconnected");
    await shown();
    selectedNote();
    const foot = page.createElement("div", {});
    foot.setAttribute("data-testid", "note-foot-ask");
    foot.setAttribute("data-mind-id", MIND);
    const connect = page.createElement("button", {});
    connect.setAttribute("data-testid", "note-ask-connect");
    const focus = vi.fn();
    connect.focus = focus;
    foot.append(connect);
    page.body.append(foot);
    expect(offered("composer.focus")).toBe(true);
    await commands.run("composer.focus");
    expect(focus).toHaveBeenCalledOnce();
    expect(bridge.asked).toEqual([]);
    foot.remove();
  });
});

// The selection menu shows none of these to a User with only their own AI (#3764): ⌘K runs them.
describe("Improve, Shorten, Translate, Edit with AI… and Explain", () => {
  const menuActions = [
    ["Improve writing", "improve", undefined, { action: "improve" }],
    ["Shorten", "shorten", undefined, { action: "shorten" }],
    [
      "Translate › Français",
      "translate",
      "French (Français)",
      { action: "translate", language: "French (Français)" },
    ],
    [
      "Edit with AI…",
      "instruction",
      "Say it as the board would.",
      { action: "edit", instruction: "Say it as the board would." },
    ],
  ] as const;

  // protects=row 5: each action hands the own AI the selected words and the task, asks no model, and closes the menu over the words as an edit does; fails_when=a model is asked, the words or the task are lost, or the selection stays
  test.each(menuActions)("%s", async (_label, action, instruction, asked) => {
    user("own AI");
    await shown();
    const { editor, doc } = selectedNote();
    await requestEdit(editor, MIND, doc, action, instruction, undefined, "menu");
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: MIND,
        ask: { kind: "selection", text: SELECTED, blockIds: ["p1"], ...asked },
      },
    ]);
    expect(bridge.editWithAi).not.toHaveBeenCalled();
    expect(editor.state.selection.empty).toBe(true);
    expect(useEdits.getState().problems[MIND]).toBeUndefined();
  });

  // protects=row 5: Explain asks the own AI to explain the words in its reply, opens nothing in IncarnaMind and closes the selection as a change handed over does, so selecting the words again opens the menu; with no AI at all, it says what it needs where the menu was and waits for no model (#3767); fails_when=the panel is asked to answer, the own AI isn't asked, the words stay selected under a menu kept closed, or a model's setup is waited for
  test("Explain", async () => {
    user("own AI");
    await shown();
    const { editor } = selectedNote();
    expect(await explainSelection(editor, MIND)).toBe(true);
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: MIND,
        ask: { kind: "selection", action: "explain", text: SELECTED, blockIds: ["p1"] },
      },
    ]);
    expect(editor.state.selection.empty).toBe(true);
    await unmount?.();

    user("neither");
    await shown();
    const asked = selectedNote();
    await explainSelection(asked.editor, MIND);
    expect(bridge.asked).toHaveLength(1);
    expect(useEdits.getState().problems[MIND]).toMatchObject({ kind: "not-ready" });
  });

  // protects=row 5: with no AI of theirs that reads the Note, each action leaves one line saying what it needs where the menu was, with Set up, as a Check does; fails_when=it asks an AI that can't read the Note, or says nothing
  test.each([
    ...menuActions.map(([label, action, instruction]) => [label, action, instruction] as const),
    ["Explain", "explain", undefined] as const,
  ])(
    "%s with no AI that reads the Note says what it needs",
    async (_label, action, instruction) => {
      user("own AI");
      await shown();
      bridge.readers.set(`${MIND}/`, []);
      const { editor, doc } = selectedNote();
      if (action === "explain") await explainSelection(editor, MIND);
      else await requestEdit(editor, MIND, doc, action, instruction, undefined, "menu");
      expect(bridge.asked).toEqual([]);
      expect(useEdits.getState().problems[MIND]).toMatchObject({
        kind: "not-ready",
        readiness: NO_MODEL,
        menu: { blockId: "p1" },
      });
    },
  );

  // protects=row 5, #4255: with a model set up, actions hand over to the User's own AI (or show what asking needs when none is connected); fails_when=a model profile asks the retired model path or says nothing with no own AI
  test("with a model: hands to own AI or says what asking needs", async () => {
    user("model");
    await shown();
    const { editor, doc } = selectedNote();
    await requestEdit(editor, MIND, doc, "improve", undefined, undefined, "menu");
    expect(bridge.editWithAi).not.toHaveBeenCalled();
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: MIND,
        ask: { kind: "selection", text: SELECTED, blockIds: ["p1"], action: "improve" },
      },
    ]);
    await unmount?.();

    bridge.asked = [];
    user("model");
    bridge.readers = new Map();
    await shown();
    const noOwn = selectedNote();
    await requestEdit(noOwn.editor, MIND, noOwn.doc, "improve", undefined, undefined, "menu");
    expect(bridge.editWithAi).not.toHaveBeenCalled();
    expect(bridge.asked).toEqual([]);
    expect(useEdits.getState().problems[MIND]).toMatchObject({
      kind: "not-ready",
      readiness: NO_MODEL,
      menu: { blockId: "p1" },
    });
  });

  // protects=row 6: ⌘K's Translate… and Edit with AI… hand the words over with the language or the change left to the User's message, where they used to type it in the composer; fails_when=the composer is asked for, or nothing is handed over
  test.each([
    ["edit.translate", { action: "translate" }],
    ["edit.withAi", { action: "edit" }],
  ] as const)("%s from ⌘K", async (id, asked) => {
    user("own AI");
    await shown();
    selectedNote();
    await commands.run(id);
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: MIND,
        ask: { kind: "selection", text: SELECTED, blockIds: ["p1"], ...asked },
      },
    ]);
  });

  // protects=#4257: a profile with a model and no AI of its own is not offered dead selection AI commands in ⌘K; fails_when=the palette lists Improve, Shorten, Translate, Explain or Edit with AI… only to show the connect notice
  test("a profile with a model and no AI of its own hides selection AI commands in ⌘K", async () => {
    user("model");
    bridge.readers = new Map();
    await shown();
    selectedNote();
    for (const id of [
      "edit.withAi",
      "edit.improve",
      "edit.shorten",
      "edit.translate",
      "edit.explain",
    ] as const) {
      expect(offered(id), id).toBe(false);
    }
  });
});

describe("a Note's Ask", () => {
  // protects=row 7: each Note an own AI can read has the pill at its own foot, asking about that Note, two Notes side by side each their own, whichever is in focus (#3764); a Note no AI reads has none; with a model none shows; fails_when=a Note on screen gets no pill, a pill asks about another Note, or one shows with a model
  test("each Note on screen has its own pill", async () => {
    const group = (id: string) => ({
      id: `group-${id}`,
      tabs: [
        {
          id,
          item: { kind: "mind", mindId: id },
          preview: false,
          pinned: false,
          place: null,
          opened: 0,
        },
      ],
      activeTabId: id,
      width: 1,
    });
    const sideBySide = () => {
      bridge.layout = {
        ...(bridge.layout as WindowLayout),
        groups: [group(MIND), group(OTHER)],
        focusedGroupId: `group-${OTHER}`,
      } as WindowLayout;
      useAppStore.setState({ layout: bridge.layout });
    };
    user("own AI");
    sideBySide();
    expect(await shown()).toMatchObject({
      pill: { mindId: MIND, documentId: null, agents: [CLAUDE] },
      otherPill: { mindId: OTHER, documentId: null, agents: [CLAUDE] },
      examplePill: null,
    });
    await unmount?.();
    user("model");
    sideBySide();
    expect(await shown()).toMatchObject({
      pill: { mindId: MIND, documentId: null, agents: [CLAUDE] },
      otherPill: { mindId: OTHER, documentId: null, agents: [CLAUDE] },
      examplePill: null,
    });
  });
});

describe("asking from elsewhere", () => {
  // protects=row 12: Ask about this Document or Folder asks the own AI with them named and the question left to the User; fails_when=it waits in the panel, or names something else
  test("Ask about this Document, and this Folder", async () => {
    user("own AI", { item: { kind: "library" } });
    useAppStore.setState({
      library: {
        groups: [{ id: "folder-ferries", name: "Ferries", parentId: null }],
        assignments: [{ documentId: DOC, groupId: "folder-ferries" }],
      },
    } as never);
    await shown();
    await commands.run("document.ask", {
      selection: [{ kind: "document", id: DOC }],
      focus: null,
      surface: "library",
    });
    await commands.run("folder.ask", {
      selection: [{ kind: "folder", id: "folder-ferries" }],
      focus: null,
      surface: "library",
    });
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: null,
        ask: { kind: "question", text: "" },
        onScreen: [DOC],
        scope: null,
      },
      {
        pairingId: CLAUDE.id,
        mindId: null,
        ask: { kind: "question", text: "" },
        onScreen: [],
        scope: { folderIds: ["folder-ferries"], tagIds: [], documentIds: [] },
      },
    ]);
  });

  // protects=row 13: words picked in a Document go to the own AI with the Document and their page; a pick with no words names the Document alone; a model set up changes nothing; fails_when=the words go nowhere, or lose their Document or page
  test("the viewer's Ask about this", async () => {
    user("own AI", { item: { kind: "document", documentId: DOC } });
    await shown();
    const pick = {
      documentId: DOC,
      documentName: "Tariffs",
      quote: "A return fare costs 14 pounds.",
      pageFrom: 3,
      pageTo: 3,
      location: null,
    };
    expect(putQuoteInComposer(pick)).toBeNull();
    expect(putQuoteInComposer({ ...pick, quote: "" })).toBeNull();
    await act(async () => undefined);
    expect(bridge.asked).toEqual([
      {
        pairingId: CLAUDE.id,
        mindId: null,
        ask: {
          kind: "selection",
          action: "ask",
          text: pick.quote,
          documentId: DOC,
          pageFrom: 3,
          pageTo: 3,
          location: null,
        },
      },
      {
        pairingId: CLAUDE.id,
        mindId: null,
        ask: { kind: "question", text: "" },
        onScreen: [DOC],
        scope: null,
      },
    ]);
    await unmount?.();

    user("model", { item: { kind: "document", documentId: DOC } });
    await shown();
    expect(putQuoteInComposer(pick)).toBeNull();
    await act(async () => undefined);
    expect(bridge.asked).toHaveLength(3);
  });

  // protects=row 14, #4255, #4273: openConversation opens the read-only sheet; fails_when=an earlier conversation can't be opened to read
  test("openConversation opens the read-only sheet", async () => {
    user("own AI");
    await shown();
    expect(await openConversation("conversation-old")).toBe(true);
    await act(async () => undefined);
    expect(useOldConversationSheet.getState().openId).toBe("conversation-old");
    expect(useConversations.getState().openId).toBeNull();
    closeOldConversation();
  });

  // protects=row 15: call help asked with only their own AI is read in the floating panel, which shows, and the assistant opens no Conversation for it; fails_when=the help opens the panel, or its answer has nowhere to show
  test("call help stays in the floating panel", async () => {
    user("own AI");
    await shown();
    useMeetings.setState({
      meetings: [{ id: "meeting", mindId: MIND, kind: "meeting", status: "recording" }],
    } as never);
    await askHelpInAssistant("sum");
    expect(bridge.askMeetingHelp).toHaveBeenCalledOnce();
    expect(bridge.showMeetingPanel).toHaveBeenCalledWith(true);
    expect(bridge.getConversation).not.toHaveBeenCalled();
    useMeetings.setState({ meetings: [] } as never);
  });
});

describe("the line about words handed over (#3612)", () => {
  let calls = 0;
  /** A call Claude Code made about the Note, as the core tells the windows once it is recorded. */
  const called = async (tool: AgentActivity["tool"]) => {
    calls += 1;
    const activity: AgentActivity = {
      id: `call-${calls}`,
      pairingId: CLAUDE.id,
      tool,
      summary: "",
      outcome: "done",
      problem: null,
      count: null,
      request: null,
      documentIds: [],
      effects: [{ action: "read", scope: { kind: "mind", mindId: MIND } }],
      durationMs: 10,
      at: new Date(Date.now() + 1000).toISOString(),
    };
    await act(async () => {
      for (const listener of bridge.calls) listener(activity);
    });
  };

  /** The Note's editor with its menu line drawn, as MindEditor draws it. */
  async function withLine() {
    user("own AI");
    await shown();
    const note = selectedNote();
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    const Line = () => {
      useMenuEditLine(note.editor, MIND, false);
      return null;
    };
    await act(async () => root.render(createElement(Line)));
    const done = unmount;
    unmount = async () => {
      await act(() => root.unmount());
      container.remove();
      await done?.();
    };
    return note;
  }

  const lineNow = (editor: Editor) => {
    const line = appliedLineIn(editor.state);
    return line?.kind === "failed" && line.asked ? line : null;
  };

  // protects=after a change is handed over, the line where it will land says it was asked, then that the AI is at work once its first call about the Note comes, and goes when its change arrives; it offers Continue in the open chat and ✕ only; fails_when=the line outlives the change, offers anything else, or says nothing
  test("a change: asked, working, gone when it lands", async () => {
    const { editor, doc } = await withLine();
    await act(() => requestEdit(editor, MIND, doc, "shorten", undefined, undefined, "menu"));
    expect(lineNow(editor)).toMatchObject({
      blockId: "p1",
      text: "Copied for Claude Code: paste the request there and send it.",
      action: { label: "Continue in the open chat" },
    });
    await called("read_request");
    expect(lineNow(editor)?.text).toBe("Changing the words you selected in Claude Code.");
    await called("propose_changes");
    expect(lineNow(editor)).toBeNull();
  });

  // protects=Explain lands nothing in the Note: its line goes at that connection's first call about the Note, which has the words, since the answer comes in its own app; fails_when=it waits for a change that never comes
  test("Explain: gone at the first call about the Note", async () => {
    const { editor } = await withLine();
    await act(async () => {
      await explainSelection(editor, MIND);
    });
    expect(lineNow(editor)?.text).toBe(
      "Copied for Claude Code: paste the request there and send it.",
    );
    await called("read_request");
    expect(lineNow(editor)).toBeNull();
  });

  // protects=with nothing from the AI for the quiet time the line says so, Continue in the open chat copies the same words for the chat the User has open, and ✕ takes the line away; fails_when=the line stays as asked forever, Continue asks something else, or ✕ leaves it
  test("quiet, Continue in the open chat, and ✕", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { editor, doc } = await withLine();
      await act(() => requestEdit(editor, MIND, doc, "improve", undefined, undefined, "menu"));
      await act(async () => vi.advanceTimersByTime(QUIET_AFTER_MS + 1));
      expect(lineNow(editor)?.text).toBe(
        "Nothing from Claude Code yet. Send the request, or ask again.",
      );
      lineNow(editor)?.action?.run();
      await act(async () => undefined);
      expect(bridge.asked.at(-1)).toEqual({
        pairingId: CLAUDE.id,
        mindId: MIND,
        ask: { kind: "selection", action: "improve", text: SELECTED, blockIds: ["p1"] },
        openChat: true,
      });
      await act(async () => lineNow(editor)?.close());
      expect(lineNow(editor)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the Note's handoff line (#4049)", () => {
  async function mountFoot(
    agents: AgentPairing | readonly AgentPairing[],
    language: "en" | "zh-CN",
  ) {
    const list = Array.isArray(agents) ? [...agents] : [agents];
    const previousSettings = useAppStore.getState().settings;
    user("own AI");
    bridge.readers.set(`${MIND}/`, list);
    bridge.readers.set("null/", list);
    const settings = useAppStore.getState().settings;
    if (!settings) throw new Error("The window has no settings.");
    useAppStore.setState({ settings: { ...settings, language } });
    const host = page.createElement("div", {});
    page.body.append(host);
    const root = createRoot(host);
    unmount = async () => {
      clearPickedPillAgents();
      await act(async () => root.unmount());
      host.remove();
      useAppStore.setState({ settings: previousSettings });
    };
    await act(async () => root.render(createElement(NoteFootAsk, { mindId: MIND })));
    await act(async () => undefined);
    return host;
  }

  async function pickOtherInMenu(host: HTMLElement, index = 0) {
    const menu = host.querySelector('[role="menu"]');
    if (!menu) throw new Error("The Ask pill has no menu.");
    Object.assign(menu, {
      hidePopover: () => undefined,
      showPopover: () => undefined,
      matches: () => false,
    });
    await act(async () => {
      menu.dispatchEvent(Object.assign(new view.Event("beforetoggle"), { newState: "open" }));
    });
    const choices = host.querySelectorAll<HTMLButtonElement>('[data-testid="own-ai-pill-other"]');
    const choice = choices[index];
    if (!choice) throw new Error(`No other AI choice at ${index}.`);
    await act(async () => choice.click());
  }

  test.each([
    ["Gemini CLI", "gemini-cli", "en", null],
    ["Cursor", "cursor", "en", "Ask in Cursor’s window."],
    ["Cursor", "cursor", "zh-CN", "在 Cursor 窗口中提问。"],
    ["Goose", "other", "zh-CN", "在 Goose 窗口中提问。"],
    ["My AI", null, "en", "Ask in My AI’s window."],
    ["Claude", "claude-desktop", "en", null],
    ["Claude Code", "claude-code", "en", null],
    ["Codex", "codex", "en", null],
    ["OpenCode", "opencode", "en", null],
    ["Qwen Code", "qwen-code", "en", null],
    ["Kimi Code", "kimi-code", "en", null],
  ] as const)(
    "shows the appropriate foot for %s (%s, %s)",
    async (name, client, language, line) => {
      const host = await mountFoot({ ...pairing(name), client }, language);
      const notice = host.querySelector('[data-testid="note-foot-elsewhere"]');
      expect(notice?.textContent ?? null).toBe(line);
      expect(host.querySelector('[data-testid="own-ai-pill-ask"]')).not.toBeNull();
    },
  );

  // protects=#4120: picking another AI from the Ask pill's menu updates the handoff line, the Ask button and ⌘J to that AI; fails_when=the line keeps naming the first AI after the User picked another
  test("picking another AI from the menu updates the handoff line and Ask button", async () => {
    const cursor = { ...pairing("Cursor"), client: "cursor" };
    const zed = { ...pairing("Zed"), client: "zed" };
    const claude = { ...pairing("Claude"), client: "claude-desktop" };

    const host = await mountFoot([cursor, zed, claude], "en");
    expect(host.querySelector('[data-testid="note-foot-elsewhere"]')?.textContent).toBe(
      "Ask in Cursor’s window.",
    );
    expect(host.querySelector('[data-testid="own-ai-pill-ask"]')?.textContent).toContain(
      "Ask Cursor",
    );

    await pickOtherInMenu(host, 0);
    expect(bridge.asked.at(-1)).toEqual({
      pairingId: zed.id,
      mindId: MIND,
      ask: { kind: "note" },
    });
    expect(host.querySelector('[data-testid="note-foot-elsewhere"]')?.textContent).toBe(
      "Ask in Zed’s window.",
    );
    expect(host.querySelector('[data-testid="own-ai-pill-ask"]')?.textContent).toContain("Ask Zed");

    await act(async () => {
      await commands.run("composer.focus");
    });
    expect(bridge.asked.at(-1)).toEqual({
      pairingId: zed.id,
      mindId: MIND,
      ask: { kind: "note" },
    });

    // Picking a desktop chat app hides the handoff line; switching back to Cursor shows it again.
    await pickOtherInMenu(host, 1);
    expect(host.querySelector('[data-testid="note-foot-elsewhere"]')).toBeNull();
    expect(host.querySelector('[data-testid="own-ai-pill-ask"]')?.textContent).toContain(
      "Ask Claude",
    );
    await unmount?.();

    const zhHost = await mountFoot([claude, cursor], "zh-CN");
    expect(zhHost.querySelector('[data-testid="note-foot-elsewhere"]')).toBeNull();
    await pickOtherInMenu(zhHost, 0);
    expect(zhHost.querySelector('[data-testid="note-foot-elsewhere"]')?.textContent).toBe(
      "在 Cursor 窗口中提问。",
    );
    expect(zhHost.querySelector('[data-testid="own-ai-pill-ask"]')?.textContent).toContain(
      "问 Cursor",
    );
  });

  test("the button and keyboard shortcut both hand the Note to Goose", async () => {
    const goose = { ...pairing("Goose"), client: "other" };
    const host = await mountFoot(goose, "en");
    const ask = host.querySelector('[data-testid="own-ai-pill-ask"]');
    if (!ask) throw new Error("The Note has no Ask button.");
    await act(async () => ask.click());
    await act(async () => {
      await commands.run("composer.focus");
    });
    const handoff = { pairingId: goose.id, mindId: MIND, ask: { kind: "note" } };
    expect(bridge.asked).toEqual([handoff, handoff]);
  });
});
