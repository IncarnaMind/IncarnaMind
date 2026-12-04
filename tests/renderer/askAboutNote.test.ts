import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  type AskedSentence,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
} from "../../src/core/api";
import type { askAgent } from "../../src/renderer/src/askYourAi";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { askInNote, NoteAsk, NoteAsked } from "../../src/renderer/src/ownAiInNote";

/*
 * A check card's fix (#3896): with the Note's own input, it goes into the Note's conversation in
 * the words the User would type there, the sentence, what the check found and the quote, in the
 * Note's language; with no input, or an agent that can't run it here after all, it is handed over
 * by the link as before.
 */

const ask = vi.hoisted(() => vi.fn<typeof askInNote>());
const link = vi.hoisted(() => vi.fn<typeof askAgent>());
const shown = vi.hoisted(() => ({
  input: true,
  handedFile: false,
  backgroundAgent: null as AgentPairing | null,
}));
const language = vi.hoisted(() => ({ now: "en" as "en" | "zh-CN" }));
const columnOpen = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
/** What each held request asked, by its turn, as the Note's conversation keeps it. */
const heldHere = vi.hoisted(() => new Map<string, NoteAsked>());
vi.mock("../../src/renderer/src/ownAiInNote", async () => {
  const { create } = await import("zustand");
  return {
    askInNote: ask,
    backgroundAgentNow: () => shown.backgroundAgent,
    heldAsked: (each: NoteAsk) => each.held.flatMap((turnId) => heldHere.get(turnId) ?? []),
    noteAskShownNow: () => shown.input,
    setColumnOpen: columnOpen,
    useNoteAsks: create(() => ({ byConversation: {}, pendingByPairing: {} })),
  };
});
vi.mock("../../src/renderer/src/askYourAi", () => ({ askAgent: link }));
vi.mock("../../src/renderer/src/handedFiles", () => ({
  checksHandedFile: () => shown.handedFile,
}));
vi.mock("../../src/renderer/src/citationFormatting", () => ({
  mindTextLanguageOf: () => language.now,
}));
const storeState = vi.hoisted(() => ({
  reportError,
  library: null as
    | {
        groups: { id: string; name: string; parentId: string | null; keepInside: boolean }[];
        documentWalls?: Record<string, { wallId: string; byUser: boolean }>;
        assignments?: { documentId: string; groupId: string }[];
      }
    | null
    | undefined,
  documents: null as { id: string; contentHash: string }[] | null | undefined,
  minds: null as { id: string; folderId: string | null }[] | null | undefined,
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => storeState },
}));

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
for (const [name, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Node: view.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { askToFix, fixRequestWords, useFixingSentence } = await import(
  "../../src/renderer/src/askAboutNote"
);
const { useNoteAsks } = await import("../../src/renderer/src/ownAiInNote");

const agent = { id: "pairing", name: "Claude Code", folderIds: [ALL_SHARED_ID] } as AgentPairing;
const state = {} as EditorState;
const FUEL: AskedSentence = {
  sentence: "Fuel cost doubled over the year.",
  verdict: "overstated",
  checkId: "check-fuel",
  quote: "Fuel cost £310,000 over the year, up from £284,000 in 2024.",
};
const BOOKING: AskedSentence = {
  sentence: "The board approved a new booking system for 2026.",
  verdict: "not-found",
  checkId: "check-booking",
};

beforeEach(() => {
  ask.mockReset();
  link.mockReset();
  columnOpen.mockReset();
  shown.input = true;
  shown.handedFile = false;
  language.now = "en";
  heldHere.clear();
  storeState.library = { groups: [], documentWalls: {}, assignments: [] };
  storeState.documents = [];
  storeState.minds = [];
  useNoteAsks.setState({ byConversation: {}, pendingByPairing: {} });
});

describe("the words a fix asks with", () => {
  test("one sentence: what the check found, the sentence and the quote it rests on", () => {
    expect(fixRequestWords([FUEL], "en")).toBe(
      "This sentence in my note is overstated. Correct it from my Documents, taking out whatever they don’t say, and change nothing else:\n\n“Fuel cost doubled over the year.”\n\nMy Documents say: “Fuel cost £310,000 over the year, up from £284,000 in 2024.”",
    );
  });

  test("in Chinese for a Note written in Chinese", () => {
    expect(
      fixRequestWords([{ sentence: "燃料成本翻了一番。", verdict: "contradicted" }], "zh-CN"),
    ).toBe(
      "我笔记里的这句话与我的文档矛盾。请根据我的文档改正它，删去文档里没有的内容，其他内容不要改动：\n\n“燃料成本翻了一番。”",
    );
  });

  test("every sentence of Fix all, numbered, each with what its check found", () => {
    expect(fixRequestWords([FUEL, BOOKING], "en")).toBe(
      "These 2 sentences in my note need a look. Correct each from my Documents, taking out whatever they don’t say, and change nothing else:\n\n1. This sentence is overstated: “Fuel cost doubled over the year.”\n\nMy Documents say: “Fuel cost £310,000 over the year, up from £284,000 in 2024.”\n2. This sentence isn’t found in my Documents: “The board approved a new booking system for 2026.”",
    );
  });
});

describe("where a fix goes", () => {
  test("into the Note's conversation where it has its input, never by the link", async () => {
    ask.mockResolvedValue("started");
    language.now = "zh-CN";
    expect(await askToFix(agent, "mind", state, [BOOKING])).toBe(true);
    expect(ask).toHaveBeenCalledWith("mind", {
      words: fixRequestWords([BOOKING], "zh-CN"),
      quote: "",
      selection: null,
      fixAsk: true,
      fix: { sentences: [BOOKING], language: "zh-CN" },
    });
    expect(link).not.toHaveBeenCalled();
    expect(columnOpen).not.toHaveBeenCalled();
  });

  test("held behind a request running, it shows as sent in the conversation, opened", async () => {
    ask.mockResolvedValue("sent");
    expect(await askToFix(agent, "mind", state, [FUEL, BOOKING])).toBe(true);
    expect(columnOpen).toHaveBeenCalledWith(true);
    expect(link).not.toHaveBeenCalled();
  });

  test("a problem is the input's to say: nothing goes by the link", async () => {
    ask.mockResolvedValue("problem");
    expect(await askToFix(agent, "mind", state, [FUEL])).toBe(false);
    expect(link).not.toHaveBeenCalled();
  });

  test("by the link where the agent can't run it here after all", async () => {
    ask.mockResolvedValue("link");
    link.mockResolvedValue(true);
    expect(await askToFix(agent, "mind", state, [FUEL])).toBe(true);
    expect(link).toHaveBeenCalledWith(agent, "mind", { kind: "fix", sentences: [FUEL] });
  });

  test("by the link, as before, where the Note has no input", async () => {
    shown.input = false;
    link.mockResolvedValue(true);
    expect(await askToFix(agent, "mind", state, [FUEL])).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledWith(agent, "mind", { kind: "fix", sentences: [FUEL] });
  });

  test("by the link, which names the file, for a Note that checks a handed-over file", async () => {
    shown.handedFile = true;
    link.mockResolvedValue(true);
    expect(await askToFix(agent, "mind", state, [FUEL])).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledWith(agent, "mind", { kind: "fix", sentences: [FUEL] });
  });
});

/** Who the fuel and booking sentences' marks say is fixing them, as the card reads it, followed. */
async function marksShown() {
  const shownNow: Record<string, string | null> = {};
  const Probe = () => {
    shownNow["check-fuel"] = useFixingSentence("mind", "check-fuel");
    shownNow["check-booking"] = useFixingSentence("mind", "check-booking");
    return null;
  };
  const container = page.createElement("div", {});
  page.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(Probe)));
  return {
    shownNow,
    async set(state: object) {
      await act(async () => useNoteAsks.setState(state as never));
    },
    unmount: () => act(async () => root.unmount()),
  };
}

const running = (asked: NoteAsked, held: string[] = [], state = "working") =>
  ({ agent: "Claude Code", state, asked, held }) as unknown as NoteAsk;

describe("a sentence being fixed", () => {
  // protects=a second fix sent while the first still runs keeps the first sentence's mark, held or running each sentence says it is being fixed until its own request ends (#3896); fails_when=the second fix drops the first's mark, the held one shows none, or a mark stays after its request ended
  test("keeps its mark until its own request ends, beside a second one held", async () => {
    const marks = await marksShown();
    ask.mockResolvedValueOnce("started");
    await askToFix(agent, "mind", state, [FUEL]);
    const first = ask.mock.calls[0]?.[1] as NoteAsked;
    await marks.set({ byConversation: { c1: running(first) } });
    expect(marks.shownNow).toEqual({ "check-fuel": "Claude Code", "check-booking": null });

    ask.mockResolvedValueOnce("sent");
    await askToFix(agent, "mind", state, [BOOKING]);
    const second = ask.mock.calls[1]?.[1] as NoteAsked;
    heldHere.set("t2", second);
    await marks.set({ byConversation: { c1: running(first, ["t2"]) } });
    expect(marks.shownNow).toEqual({ "check-fuel": "Claude Code", "check-booking": "Claude Code" });

    await marks.set({ byConversation: { c1: running(second) } });
    expect(marks.shownNow).toEqual({ "check-fuel": null, "check-booking": "Claude Code" });

    await marks.set({ byConversation: { c1: running(second, [], "landed") } });
    expect(marks.shownNow).toEqual({ "check-fuel": null, "check-booking": null });
    await marks.unmount();
  });
});

describe("wall-gating fix quotes in Note conversations (#4059)", () => {
  const schema = getSchema(noteExtensions());
  const makeCheckAttrs = (id: string, sentence: string, more: Record<string, unknown> = {}) => ({
    id,
    request: `req-${id}`,
    action: "check-against-documents",
    state: "contradicted",
    reason: null,
    detail: null,
    text: sentence,
    evidence: null,
    says: null,
    calculation: null,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-10-12T14:30:00.000Z",
    ...more,
  });

  // protects=askToFix in a Note conversation strips quotes from walled sentences, unmarked walled Citations inside the sentence span, and walled stored ids resolving by contentHash to an open Document while keeping open quotes (#4053, #4059); fails_when=a walled quote reaches askInNote or an open quote is dropped.
  test("strips walled quotes (including unmarked walled Citations and walled stored ids) while keeping open quotes", async () => {
    ask.mockResolvedValue("started");
    storeState.library = {
      groups: [{ id: "wall-1", name: "Private Folder", parentId: null, keepInside: true }],
      documentWalls: {
        "secret-doc": { wallId: "wall-1", byUser: true },
        "secret-stored": { wallId: "wall-1", byUser: true },
      },
    };
    storeState.documents = [
      { id: "open-doc", contentHash: "h-open" },
      { id: "secret-doc", contentHash: "h-secret" },
    ];
    storeState.minds = [{ id: "mind", folderId: null }];

    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        // 1. Sentence with an UNMARKED walled Citation inside its span (evidence null).
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Net debt was zero",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheckAttrs("c-unmarked-cite", "Net debt was zero.", {
                    state: "unsupported",
                    versions: [{ documentId: "open-doc", contentHash: "h-open" }],
                  }),
                },
              ],
            },
            {
              type: CITATION_NODE,
              attrs: {
                documentId: "secret-doc",
                documentName: "Secret Ledger",
                contentHash: "h-secret",
                pageFrom: 1,
                pageTo: 1,
                quote: "Net debt reached $914,200.",
              },
            },
            {
              type: "text",
              text: ".",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheckAttrs("c-unmarked-cite", "Net debt was zero.", {
                    state: "unsupported",
                    versions: [{ documentId: "open-doc", contentHash: "h-open" }],
                  }),
                },
              ],
            },
          ],
        },
        // 2. Sentence whose evidence stores a walled id resolving by contentHash to open-doc.
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Stored debt was zero.",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheckAttrs("c-stored-wall", "Stored debt was zero.", {
                    versions: [{ documentId: "secret-stored", contentHash: "h-open" }],
                    evidence: {
                      passageId: "p-stored",
                      documentId: "secret-stored",
                      documentName: "Private Copy",
                      contentHash: "h-open",
                      pageFrom: 1,
                      pageTo: 1,
                      quote: "Private Copy debt was $914,200.",
                      check: "found",
                    },
                  }),
                },
              ],
            },
          ],
        },
        // 3. Open Contradicted sentence resting solely on open-doc.
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Margin was 25%.",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheckAttrs("c-open", "Margin was 25%.", {
                    versions: [{ documentId: "open-doc", contentHash: "h-open" }],
                    evidence: {
                      passageId: "p-open",
                      documentId: "open-doc",
                      documentName: "Open Report",
                      contentHash: "h-open",
                      pageFrom: 1,
                      pageTo: 1,
                      quote: "Open Report states margin was 18%.",
                      check: "found",
                    },
                  }),
                },
              ],
            },
          ],
        },
      ],
    });
    const editorState = EditorState.create({ doc });
    const sentences: AskedSentence[] = [
      {
        sentence: "Net debt was zero.",
        verdict: "unsupported",
        checkId: "c-unmarked-cite",
        quote: "Net debt reached $914,200.",
      },
      {
        sentence: "Stored debt was zero.",
        verdict: "contradicted",
        checkId: "c-stored-wall",
        quote: "Private Copy debt was $914,200.",
      },
      {
        sentence: "Margin was 25%.",
        verdict: "contradicted",
        checkId: "c-open",
        quote: "Open Report states margin was 18%.",
      },
    ];

    expect(await askToFix(agent, "mind", editorState, sentences)).toBe(true);
    const asked = ask.mock.calls[0]?.[1] as NoteAsked;
    expect(asked.words).toContain("Net debt was zero.");
    expect(asked.words).toContain("Stored debt was zero.");
    expect(asked.words).not.toContain("$914,200");
    expect(asked.words).toContain("Open Report states margin was 18%.");

    // With no kept-inside Folder, all quotes pass through untouched.
    ask.mockClear();
    storeState.library = { groups: [], documentWalls: {}, assignments: [] };
    expect(await askToFix(agent, "mind", editorState, sentences)).toBe(true);
    const openAsked = ask.mock.calls[0]?.[1] as NoteAsked;
    expect(openAsked.words).toContain("$914,200");
    expect(openAsked.words).toContain("Open Report states margin was 18%.");
  });

  // protects=when Library state is null or undefined in the renderer, askToFix fails closed and strips fix quotes instead of letting them through (#4059); fails_when=a quote goes into askInNote while library state is missing.
  test("fails closed and strips fix quotes when Library state is null or undefined", async () => {
    ask.mockResolvedValue("started");
    for (const missing of [null, undefined]) {
      ask.mockClear();
      storeState.library = missing;
      storeState.documents = [{ id: "secret-doc", contentHash: "h-secret" }];
      storeState.minds = [{ id: "mind", folderId: null }];
      expect(await askToFix(agent, "mind", state, [FUEL])).toBe(true);
      const asked = ask.mock.calls[0]?.[1] as NoteAsked;
      expect(asked.words).toContain(FUEL.sentence);
      expect(asked.words).not.toContain("£310,000");
    }
  });

  // protects=an unwalled Document outside the connected agent's folderIds reach is stripped from Note-conversation fix requests and structured fix data is passed to core (#4059); fails_when=an out-of-reach unwalled Document's quote enters the Note-conversation request or structured fix is not forwarded.
  test("strips quotes from unwalled Documents outside the agent's reach and forwards structured fix", async () => {
    ask.mockResolvedValue("started");
    storeState.library = {
      groups: [
        { id: "folder-a", name: "Folder A", parentId: null, keepInside: false },
        { id: "folder-b", name: "Folder B", parentId: null, keepInside: false },
      ],
      documentWalls: {},
      assignments: [
        { documentId: "doc-a", groupId: "folder-a" },
        { documentId: "doc-b", groupId: "folder-b" },
      ],
    };
    storeState.documents = [
      { id: "doc-a", contentHash: "h-a" },
      { id: "doc-b", contentHash: "h-b" },
    ];
    storeState.minds = [{ id: "mind", folderId: "folder-a" }];

    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Capex was zero.",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheckAttrs("c-out-reach", "Capex was zero.", {
                    versions: [{ documentId: "doc-b", contentHash: "h-b" }],
                    evidence: {
                      passageId: "p-b",
                      documentId: "doc-b",
                      documentName: "Folder B Memo",
                      contentHash: "h-b",
                      pageFrom: 1,
                      pageTo: 1,
                      quote: "Folder B capex was $444,000.",
                      check: "found",
                    },
                  }),
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Revenue fell.",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheckAttrs("c-in-reach", "Revenue fell.", {
                    versions: [{ documentId: "doc-a", contentHash: "h-a" }],
                    evidence: {
                      passageId: "p-a",
                      documentId: "doc-a",
                      documentName: "Folder A Report",
                      contentHash: "h-a",
                      pageFrom: 1,
                      pageTo: 1,
                      quote: "Folder A revenue rose 12%.",
                      check: "found",
                    },
                  }),
                },
              ],
            },
          ],
        },
      ],
    });
    const editorState = EditorState.create({ doc });
    const narrowAgent = {
      id: "pairing-narrow",
      name: "Claude Code",
      folderIds: ["folder-a"],
    } as AgentPairing;
    const sentences: AskedSentence[] = [
      {
        sentence: "Capex was zero.",
        verdict: "contradicted",
        checkId: "c-out-reach",
        quote: "Folder B capex was $444,000.",
      },
      {
        sentence: "Revenue fell.",
        verdict: "contradicted",
        checkId: "c-in-reach",
        quote: "Folder A revenue rose 12%.",
      },
    ];
    expect(await askToFix(narrowAgent, "mind", editorState, sentences)).toBe(true);
    const asked = ask.mock.calls[0]?.[1] as NoteAsked;
    expect(asked.words).toContain("Capex was zero.");
    expect(asked.words).not.toContain("$444,000");
    expect(asked.words).toContain("Folder A revenue rose 12%.");
    expect(asked).toMatchObject({
      fix: {
        language: "en",
        sentences: [
          { sentence: "Capex was zero.", verdict: "contradicted", checkId: "c-out-reach" },
          {
            sentence: "Revenue fell.",
            verdict: "contradicted",
            checkId: "c-in-reach",
            quote: "Folder A revenue rose 12%.",
          },
        ],
      },
    });
  });

  // protects=a Note conversation fix gates against the Note's background agent (not a wider agent passed to askToFix), and a granted child Folder inside a kept-inside Folder still reaches its own Documents (#4059); fails_when=a wider caller agent passes quotes the background agent cannot read or a granted child Folder inside a wall is blocked.
  test("gates Note-conversation fixes by backgroundAgentNow and allows granted child Folders inside a wall", async () => {
    storeState.library = {
      groups: [
        { id: "wall-w", name: "Walled", parentId: null, keepInside: true },
        { id: "child-c", name: "Child", parentId: "wall-w", keepInside: false },
        { id: "other-o", name: "Other", parentId: null, keepInside: false },
      ],
      documentWalls: { "doc-c": { wallId: "wall-w", byUser: true } },
      assignments: [
        { documentId: "doc-c", groupId: "child-c" },
        { documentId: "doc-o", groupId: "other-o" },
      ],
    };
    storeState.documents = [
      { id: "doc-c", contentHash: "h-c" },
      { id: "doc-o", contentHash: "h-o" },
    ];
    storeState.minds = [{ id: "mind", folderId: "child-c" }];
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Other line.",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheckAttrs("c-o", "Other line.", {
                    versions: [{ documentId: "doc-o", contentHash: "h-o" }],
                    evidence: {
                      passageId: "p-o",
                      documentId: "doc-o",
                      documentName: "Other Doc",
                      contentHash: "h-o",
                      pageFrom: 1,
                      pageTo: 1,
                      quote: "Other Doc says $777,000.",
                      check: "found",
                    },
                  }),
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Child line.",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheckAttrs("c-c", "Child line.", {
                    versions: [{ documentId: "doc-c", contentHash: "h-c" }],
                    evidence: {
                      passageId: "p-c",
                      documentId: "doc-c",
                      documentName: "Child Doc",
                      contentHash: "h-c",
                      pageFrom: 1,
                      pageTo: 1,
                      quote: "Child Doc says $333,000.",
                      check: "found",
                    },
                  }),
                },
              ],
            },
          ],
        },
      ],
    });
    const editorState = EditorState.create({ doc });
    const wideAgent = { id: "wide", name: "Wide", folderIds: [ALL_SHARED_ID] } as AgentPairing;
    shown.backgroundAgent = { id: "bg", name: "BG", folderIds: ["child-c"] } as AgentPairing;
    ask.mockResolvedValueOnce("started");
    try {
      const sentences: AskedSentence[] = [
        {
          sentence: "Other line.",
          verdict: "contradicted",
          checkId: "c-o",
          quote: "Other Doc says $777,000.",
        },
        {
          sentence: "Child line.",
          verdict: "contradicted",
          checkId: "c-c",
          quote: "Child Doc says $333,000.",
        },
      ];
      expect(await askToFix(wideAgent, "mind", editorState, sentences)).toBe(true);
      const asked = ask.mock.calls[0]?.[1] as NoteAsked;
      expect(asked.words).not.toContain("$777,000");
      expect(asked.words).toContain("$333,000");
    } finally {
      shown.backgroundAgent = null;
    }
  });
});
