import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import {
  type ApplyAskedChangesInput,
  type AskedChangeApplication,
  type AskedChangeTransition,
  type AskInConversationInput,
  type ConversationAnswer,
  type ConversationAskResult,
  DEFAULT_ASSISTANT,
  type LayoutChange,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  type TabItem,
  type WindowLayout,
} from "../../src/core/api";
import { arrivingInMind } from "../../src/renderer/src/arrivingChanges";
import { AppliedEditLine } from "../../src/renderer/src/editor/appliedEditLine";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { registerMindEditor } from "../../src/renderer/src/editor/openEditors";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { undoSettled, useUndo } from "../../src/renderer/src/undo";
import { fingerprintOfMind, transitionOfMind } from "../../src/shared/mindState";
import { recordProposalRequest, resolveProposals } from "../../src/shared/proposals";

/*
 * Old-panel-only cases split from tests/renderer/coreApplied.test.ts (#4256, List 2):
 * askInAssistant, regenerateAnswer, and Use all on the retired assistant panel.
 * Stays untouched with ?testAssistantPanel=1 until #4257 removes the old panel.
 */

function applicationWithChange(): {
  doc: Y.Doc;
  application: AskedChangeApplication;
} {
  const before = new Y.Doc();
  const source = new Editor({
    element: null,
    extensions: noteExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "original" },
          content: [{ type: "text", text: "Original" }],
        },
        {
          type: "paragraph",
          attrs: {
            id: "added",
            [PROPOSAL_ATTRIBUTE]: { id: "change", request: "request", kind: "insert" },
          },
          content: [{ type: "text", text: "AI text" }],
        },
      ] satisfies JSONContent[],
    },
  });
  prosemirrorToYXmlFragment(source.state.doc, before.getXmlFragment(MIND_CONTENT_FIELD));
  source.destroy();
  recordProposalRequest(before, "request", {
    source: "edit-with-ai",
    requested: "edit",
    providerId: "local",
    modelId: "local",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const reviewBefore = Y.encodeStateAsUpdate(before);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, reviewBefore);
  resolveProposals(doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept");
  const afterVector = Y.encodeStateVector(doc);
  const afterFingerprint = fingerprintOfMind(doc);
  before.destroy();
  return {
    doc,
    application: {
      undoId: "test",
      reviewBefore,
      afterVector,
      afterFingerprint,
      accepted: ["change"],
      requests: ["request"],
      held: false,
    },
  };
}

function editorWith(doc: Y.Doc): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
      AppliedEditLine.configure({ translate: (key) => key, undoKeys: () => "" }),
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => editor.destroy());
  return editor;
}

interface UndoBridge {
  undoAskedChanges(undoId: string): Promise<AskedChangeTransition | null>;
  redoAskedChanges(undoId: string): Promise<AskedChangeTransition | null>;
  releaseAskedChanges(undoId: string): Promise<void>;
}

type ApplyBridge = (input: ApplyAskedChangesInput) => Promise<AskedChangeApplication | null>;
type LayoutBridge = (change: LayoutChange) => Promise<WindowLayout>;

const OPEN_LAYOUT: WindowLayout = {
  groups: [{ id: "group", tabs: [], activeTabId: null, width: 1 }],
  focusedGroupId: "group",
  reopenable: 0,
  conversationId: null,
  assistant: DEFAULT_ASSISTANT,
};
const listeners = new Map<string, Set<(payload: unknown) => void>>();
let activeUndoBridge: UndoBridge | null = null;
let activeApply: ApplyBridge = async () => null;
let activeLayout: LayoutBridge = async () => OPEN_LAYOUT;
let activeAsk: (input: AskInConversationInput) => Promise<ConversationAskResult> = async () => {
  throw new Error("No Question is asked in this test.");
};
let activeRegenerate: () => Promise<ConversationAskResult> = async () => {
  throw new Error("No Answer is regenerated in this test.");
};
const delegatedBridge = {
  listConversations: async () => [],
  getConversation: async () => ({ messages: [] }),
  askInConversation: (input: AskInConversationInput) => activeAsk(input),
  regenerateConversationAnswer: () => activeRegenerate(),
  on: (event: string, listener: (payload: unknown) => void) => {
    const registered = listeners.get(event) ?? new Set<(payload: unknown) => void>();
    registered.add(listener);
    listeners.set(event, registered);
    return () => registered.delete(listener);
  },
  applyAskedChanges: (input: ApplyAskedChangesInput) => activeApply(input),
  recordAiUse: async () => undefined,
  saveCheckpoint: async () => undefined,
  changeLayout: (_windowId: string, change: LayoutChange) => activeLayout(change),
  undoAskedChanges: (undoId: string) => {
    if (!activeUndoBridge) throw new Error("No Undo bridge.");
    return activeUndoBridge.undoAskedChanges(undoId);
  },
  redoAskedChanges: (undoId: string) => {
    if (!activeUndoBridge) throw new Error("No Undo bridge.");
    return activeUndoBridge.redoAskedChanges(undoId);
  },
  releaseAskedChanges: (undoId: string) => {
    if (!activeUndoBridge) throw new Error("No Undo bridge.");
    return activeUndoBridge.releaseAskedChanges(undoId);
  },
};

function mountDom(
  bridge: UndoBridge,
  {
    apply = async () => null,
    layout = async () => OPEN_LAYOUT,
  }: { apply?: ApplyBridge; layout?: LayoutBridge } = {},
): void {
  activeUndoBridge = bridge;
  activeApply = apply;
  activeLayout = layout;
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  Object.assign(window, { location: { search: "?testAssistantPanel=1" } });
  Object.assign(globalThis, {
    window,
    document,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
  });
  Object.assign(window, { incarnamind: delegatedBridge });
}

let answerIds = 0;
const conversationWithChange = (application: AskedChangeApplication): ConversationAnswer => ({
  kind: "answer",
  id: `answer-${++answerIds}`,
  conversationId: "conversation",
  questionId: "question",
  text: "Done.",
  citations: [],
  figures: [],
  analyses: [],
  model: null,
  status: "done",
  errorKind: null,
  errorMessage: null,
  errorSignInRoute: null,
  errorTooLong: null,
  citationSupport: null,
  toolCalls: [
    {
      id: `call-${application.undoId}`,
      tool: "add_to_mind",
      source: "minds",
      input: {},
      status: "done",
      resultCount: null,
      mindChange: {
        mindId: "mind",
        created: false,
        request: "request",
        proposals: 1,
        paragraphs: 1,
      },
    },
  ],
  textOrigin: null,
  read: null,
  steps: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

function emitConversation(answer: ConversationAnswer): void {
  for (const listener of listeners.get("conversation.message") ?? []) listener(answer);
}

beforeEach(() => {
  useUndo.setState({ done: [], undone: [], line: null, running: null, making: 0 });
});

async function eventually<T>(check: () => T | null): Promise<T> {
  for (let index = 0; index < 30; index++) {
    const value = check();
    if (value !== null) return value;
    await Promise.resolve();
  }
  throw new Error("The expected state didn't arrive.");
}

/** A window showing `item` in its focused group, with `beside` in a group on its right. */
function layoutShowing(item: TabItem, beside?: TabItem): WindowLayout {
  const tab = (id: string, item: TabItem) => ({
    id,
    item,
    preview: false,
    pinned: false,
    place: null,
    opened: 0,
  });
  return {
    groups: [
      {
        id: "group",
        tabs: [tab("front", item)],
        activeTabId: "front",
        width: beside ? 0.5 : 1,
      },
      ...(beside
        ? [{ id: "beside", tabs: [tab("side", beside)], activeTabId: "side", width: 0.5 }]
        : []),
    ],
    focusedGroupId: "group",
    reopenable: 0,
    conversationId: null,
    assistant: DEFAULT_ASSISTANT,
  };
}

/** An Answer that only makes one Note, with no change beside it. */
function conversationWithOnlyMade(
  application: AskedChangeApplication,
  mindId: string,
): ConversationAnswer {
  const answer = conversationWithChange(application);
  answer.toolCalls = [
    {
      id: `made-call-${mindId}`,
      tool: "create_mind",
      source: "minds",
      input: {},
      status: "done",
      resultCount: null,
      mindChange: {
        mindId,
        created: true,
        request: "made-request",
        proposals: 1,
        paragraphs: 1,
      },
    },
  ];
  return answer;
}

type OpenChange = Extract<LayoutChange, { type: "open" }>;

const openedMade = (opens: LayoutChange[], mindId: string): OpenChange | null =>
  opens.find(
    (change): change is OpenChange =>
      change.type === "open" && change.item.kind === "mind" && change.item.mindId === mindId,
  ) ?? null;

const askedAs = (answer: ConversationAnswer): ConversationAskResult => ({
  asked: true,
  conversation: {
    id: answer.conversationId,
    title: "",
    autoTitle: "Make a note",
    folderId: null,
    askedFrom: [],
    createdAt: answer.createdAt,
    updatedAt: answer.updatedAt,
  },
  questionId: answer.questionId,
  answerId: answer.id,
});

/** A Question asked with Library in front beside a Note the assistant reads. */
async function askFromLibrary(madeId: string) {
  const { application } = applicationWithChange();
  const opens: LayoutChange[] = [];
  const shown = layoutShowing({ kind: "library" }, { kind: "mind", mindId: "overview" });
  const editors = new Set<string>();
  /** The tab opening mounts its editor, which the application then waits for. */
  const mount = (mindId: string) => {
    if (editors.has(mindId)) return;
    editors.add(mindId);
    const editor = editorWith(new Y.Doc());
    onTestFinished(registerMindEditor(mindId, editor));
  };
  mountDom(
    {
      undoAskedChanges: async () => null,
      redoAskedChanges: async () => null,
      releaseAskedChanges: async () => undefined,
    },
    {
      apply: async () => application,
      layout: async (change) => {
        opens.push(change);
        if (change.type === "open" && change.item.kind === "mind") mount(change.item.mindId);
        return shown;
      },
    },
  );
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ layout: shown });
  const answer = conversationWithOnlyMade(application, madeId);
  activeAsk = async () => askedAs(answer);
  const { askInAssistant } = await import("../../src/renderer/src/conversations");
  await askInAssistant({ text: "Make a note about the tides.", mindId: "overview" });
  const show = (item: TabItem) => useAppStore.setState({ layout: layoutShowing(item) });
  return { answer, opens, show };
}

// Value: protects=the place a Question was asked is the tab in front, not the Note the assistant reads; fails_when=Library beside a Note records the Note and flips the made Note's placement; why_new=#2572 review found split groups; seam=askInAssistant with Library in front beside Overview; no_claim=how the core reads the Note.
test("a Question asked from Library beside a Note comes back to Library when the Note is made (#2572)", async () => {
  const { answer, opens } = await askFromLibrary("made-from-library");
  emitConversation(answer);

  const open = await eventually(() => openedMade(opens, "made-from-library"));
  expect(open.behind).toBe(false);
  const { useAskedChanges } = await import("../../src/renderer/src/askedChanges");
  await eventually(() => (useAskedChanges.getState().arriving.has(answer.id) ? null : true));
});

// Value: protects=going elsewhere is measured from the tab that was in front, not the Note the assistant reads; fails_when=selecting that Note while the Answer runs lets the made Note take focus; why_new=#2572 review found the same origin bug; seam=the User selecting Overview after asking from Library; no_claim=the answer's own line.
test("a Question asked from Library is left behind when the User selects the Note the assistant reads (#2572)", async () => {
  const { answer, opens, show } = await askFromLibrary("made-left-behind");
  show({ kind: "mind", mindId: "overview" });
  emitConversation(answer);

  const open = await eventually(() => openedMade(opens, "made-left-behind"));
  expect(open.behind).toBe(true);
});

// Value: protects=a new Answer's changes stay applied when it ends while an Undo still runs; fails_when=asking makes way for the Answer's own changes after the Undo and erases its outcome; why_new=#2302; seam=held unrelated Undo, then the Answer's last write; no_claim=asking again (makes way on purpose, covered above)
test("a new Answer that ends while an Undo runs keeps what it applied (#2302)", async () => {
  const { doc, application } = applicationWithChange();
  let undoCalls = 0;
  mountDom(
    {
      undoAskedChanges: async () => {
        undoCalls += 1;
        return transitionOfMind(doc);
      },
      redoAskedChanges: async () => transitionOfMind(doc),
      releaseAskedChanges: async () => undefined,
    },
    {
      apply: async () => application,
      layout: async () => {
        throw new Error("Open failed.");
      },
    },
  );
  const answer = conversationWithChange(application);
  const asking = Promise.withResolvers<ConversationAskResult>();
  activeAsk = () => asking.promise;
  const { useAskedChanges } = await import("../../src/renderer/src/askedChanges");
  const { askInAssistant } = await import("../../src/renderer/src/conversations");
  const otherUndo = Promise.withResolvers<void>();
  useUndo.getState().push({
    said: () => "Other change",
    undo: () => otherUndo.promise,
    redo: async () => undefined,
  });
  const earlier = useUndo.getState().undo();
  const asked = askInAssistant({ text: "Add a line about tides.", mindId: null });
  asking.resolve({
    asked: true,
    conversation: {
      id: answer.conversationId,
      title: "",
      autoTitle: "Add a line about tides.",
      folderId: null,
      askedFrom: [],
      createdAt: answer.createdAt,
      updatedAt: answer.updatedAt,
    },
    questionId: answer.questionId,
    answerId: answer.id,
  });
  for (let index = 0; index < 10; index++) await Promise.resolve();
  emitConversation(answer);
  await eventually(() => useAskedChanges.getState().outcomes[answer.id]?.mind ?? null);
  otherUndo.resolve();
  await earlier;
  await asked;
  await undoSettled();

  expect(undoCalls).toBe(0);
  expect(useAskedChanges.getState().outcomes[answer.id]?.mind).toBe("applied");
  expect(useAskedChanges.getState().facts[`${answer.id} mind`]).toMatchObject({ mindId: "mind" });
  doc.destroy();
});

describe("A regenerate that never starts (#1325)", () => {
  const refused = {
    asked: false,
    reason: "not-ready",
    readiness: { ready: false, reason: "no-provider" },
  } as unknown as ConversationAskResult;

  async function regenerate(regenerateCore: () => Promise<ConversationAskResult>) {
    mountDom({
      undoAskedChanges: async () => null,
      redoAskedChanges: async () => null,
      releaseAskedChanges: async () => undefined,
    });
    activeRegenerate = regenerateCore;
    const { regenerateAnswer, useConversations } = await import(
      "../../src/renderer/src/conversations"
    );
    const { applyNotAsked, useAskedChanges } = await import("../../src/renderer/src/askedChanges");
    // Nothing from an earlier test is still on its way when this one starts.
    for (const id of useAskedChanges.getState().arriving) applyNotAsked(id);
    useConversations.setState({ openId: "conversation" });
    return { regenerateAnswer, useAskedChanges };
  }

  test("a core that refuses the regenerate leaves nothing of it on its way", async () => {
    let called = 0;
    const { regenerateAnswer, useAskedChanges } = await regenerate(async () => {
      called += 1;
      return refused;
    });

    await regenerateAnswer("answer-1");

    expect(called).toBe(1);
    const arriving = useAskedChanges.getState().arriving;
    expect(arriving.has("answer-1")).toBe(false);
    expect(arrivingInMind([], "mind", arriving)).toEqual({
      requests: new Set(),
      known: new Set(),
      open: false,
    });
  });

  test("a regenerate that throws leaves nothing of it on its way", async () => {
    let called = 0;
    const { regenerateAnswer, useAskedChanges } = await regenerate(async () => {
      called += 1;
      throw new Error("The core is gone.");
    });

    await regenerateAnswer("answer-1");

    expect(called).toBe(1);
    const arriving = useAskedChanges.getState().arriving;
    expect(arriving.has("answer-1")).toBe(false);
    expect(arrivingInMind([], "mind", arriving)).toEqual({
      requests: new Set(),
      known: new Set(),
      open: false,
    });
  });

  /** The Answer ended by a Stop: what the core writes last, with no changes. */
  const stopped = (id: string): ConversationAnswer => ({
    ...conversationWithChange(applicationWithChange().application),
    id,
    toolCalls: [],
    status: "stopped",
  });

  // Value: protects=a regenerate that doesn't start leaves nothing held on what the Answer says next (#3123's hold on messages that aren't streaming); fails_when=a regenerate the core refuses or that throws keeps the hold, so the Answer, asked again later, never finishes in this window; why_new=Use all holds the Answer's messages until the core says it began again; seam=regenerateAnswer failing, then the Answer asked for again and ended; no_claim=how the later ask is made.
  test.each([
    {
      how: "refuses",
      core: async () => refused,
    },
    {
      how: "throws",
      core: async (): Promise<ConversationAskResult> => {
        throw new Error("The core is gone.");
      },
    },
  ])(
    "a core that $how Use all leaves no hold on the Answer's next messages (#3123)",
    async ({ core: regenerateCore }) => {
      const { regenerateAnswer, useAskedChanges } = await regenerate(regenerateCore);
      const { applyWhatIsAsked } = await import("../../src/renderer/src/askedChanges");

      await regenerateAnswer("answer-1", { clearScope: true });
      applyWhatIsAsked("answer-1", null);
      emitConversation(stopped("answer-1"));

      await eventually(() => (useAskedChanges.getState().arriving.has("answer-1") ? null : true));
    },
  );

  // Value: protects=an Answer the core began again, but whose streaming message this window never heard, as when Stop comes first, still finishes; fails_when=the hold waits for a message that never comes, so the Stop is ignored and the Answer stays arriving; why_new=Use all holds the Answer's messages until the core says it began again, or answers that it did; seam=regenerateAnswer answered, then the Answer's end; no_claim=the core's own order of events.
  test("an Answer the core began again finishes at its end though no restart message was heard (#3123)", async () => {
    const { regenerateAnswer, useAskedChanges } = await regenerate(async () =>
      askedAs(stopped("answer-1")),
    );

    await regenerateAnswer("answer-1", { clearScope: true });
    emitConversation(stopped("answer-1"));

    await eventually(() => (useAskedChanges.getState().arriving.has("answer-1") ? null : true));
  });
});

/**
 * A Note's copy in an open editor that holds only its own paragraph and the record of the change
 * the Answer asked for first, and the update that brings the change `request` into it.
 */
function noteAskedForTwice(request: string): { copy: Y.Doc; arrives: () => void } {
  const parse = (content: JSONContent[]) => {
    const source = new Editor({
      element: null,
      extensions: noteExtensions(),
      content: { type: "doc", content },
    });
    const doc = new Y.Doc();
    prosemirrorToYXmlFragment(source.state.doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
    source.destroy();
    return doc;
  };
  const record = {
    source: "answer-added",
    requested: "write",
    providerId: "local",
    modelId: "local",
    createdAt: "2026-01-01T00:00:00.000Z",
  } as const;
  const core = parse([
    { type: "paragraph", attrs: { id: "original" }, content: [{ type: "text", text: "Original" }] },
  ]);
  recordProposalRequest(core, "first", record);
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(core));
  const written = parse([
    {
      type: "paragraph",
      attrs: { id: "added", [PROPOSAL_ATTRIBUTE]: { id: "change", request, kind: "insert" } },
      content: [{ type: "text", text: "AI text" }],
    },
  ]);
  const block = written.getXmlFragment(MIND_CONTENT_FIELD).get(0);
  if (!(block instanceof Y.XmlElement)) throw new Error("No written paragraph.");
  core.getXmlFragment(MIND_CONTENT_FIELD).insert(1, [block.clone()]);
  recordProposalRequest(core, request, record);
  written.destroy();
  return {
    copy,
    arrives: () => Y.applyUpdate(copy, Y.encodeStateAsUpdate(core, Y.encodeStateVector(copy))),
  };
}

// Value: protects=Use all's rewrite applies, with Undo, though the first generation writes its Answer once more after Use all began and before the core says it began again; fails_when=that late write of the Answer it left is taken for the rewrite's end, which takes the Answer out of what this window applies, so the rewrite's changes wait with no Undo; why_new=#3123: the first generation's checks write the Answer after it ended, and a write landing in that gap showed as a revision to accept; seam=regenerateAnswer, and the Answer's messages in the order the core sends them when Use all comes while the first generation's checks are still landing; no_claim=which write of the first generation lands there.
test.each([
  { late: false, title: "with no late write" },
  { late: true, title: "though the first generation writes its Answer once more first" },
])("Use all's rewrite applies with Undo, $title (#3123)", async ({ late }) => {
  mountDom({
    undoAskedChanges: async () => null,
    redoAskedChanges: async () => null,
    releaseAskedChanges: async () => undefined,
  });
  const { applyNotAsked, applyWhatIsAsked, useAskedChanges } = await import(
    "../../src/renderer/src/askedChanges"
  );
  const { regenerateAnswer, useConversations } = await import(
    "../../src/renderer/src/conversations"
  );
  // Nothing from an earlier test is still on its way when this one starts.
  for (const id of useAskedChanges.getState().arriving) applyNotAsked(id);
  useConversations.setState({ openId: "conversation" });
  const { copy, arrives } = noteAskedForTwice("second");
  const editor = editorWith(copy);
  onTestFinished(registerMindEditor("mind", editor));
  const first = conversationWithChange({
    undoId: "unused",
    reviewBefore: new Uint8Array(),
    afterVector: new Uint8Array(),
    afterFingerprint: "",
    accepted: [],
    requests: ["first"],
    held: false,
  });
  const [call] = first.toolCalls;
  const change = call?.mindChange;
  if (!call || !change) throw new Error("No change.");
  first.toolCalls = [{ ...call, mindChange: { ...change, request: "first" } }];
  applyWhatIsAsked(first.id, null);
  emitConversation(first);
  for (let index = 0; index < 10; index++) await Promise.resolve();
  // The core, in the order it sends: a write of the Answer it ended, then the Answer begun again,
  // its change reaching the Note, and its end.
  activeRegenerate = async () => {
    if (late) emitConversation({ ...first, updatedAt: "2026-01-01T00:00:01.000Z" });
    emitConversation({ ...first, status: "streaming", toolCalls: [], text: "" });
    arrives();
    emitConversation({
      ...first,
      toolCalls: [{ ...call, mindChange: { ...change, request: "second" } }],
    });
    return askedAs(first);
  };

  await regenerateAnswer(first.id, { clearScope: true });

  await eventually(() => useAskedChanges.getState().outcomes[first.id]?.mind ?? null);
  expect(useAskedChanges.getState().outcomes[first.id]?.mind).toBe("applied");
  expect(useUndo.getState().done).toHaveLength(1);
  copy.destroy();
});
