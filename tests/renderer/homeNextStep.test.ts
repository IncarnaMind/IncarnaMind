import { describe, expect, test } from "vitest";
import type { ConversationAnswer, ConversationQuestion } from "../../src/core/api";
import type { NoteHealth } from "../../src/renderer/src/editor/healthCounts";
import {
  chooseHomeNextStep,
  type HomeFile,
  type HomeNote,
  ownAnswer,
  shownAnswer,
} from "../../src/renderer/src/homeNextStep";
import { noteStateOf } from "../../src/renderer/src/noteState";
import { translate } from "../../src/shared/i18n";

const health = (parts: Partial<NoteHealth> = {}): NoteHealth => ({
  found: [],
  notFound: [],
  lookClaims: [],
  lookNotFound: [],
  unsupported: [],
  contradicted: [],
  toCheck: [],
  failed: [],
  uncheckable: [],
  notRecalculated: [],
  recheck: [],
  edited: [],
  checking: [],
  kept: [],
  keptCharts: [],
  tableCells: [],
  noCitation: [],
  ownNotes: [],
  supportedAt: [],
  notYetCited: [],
  citable: [],
  ownViews: [],
  checkable: 0,
  supported: 0,
  checkedAt: null,
  unexamined: [],
  unchecked: [],
  skipped: 0,
  ...parts,
});

const note = (
  parts: Partial<NoteHealth> = {},
  mind: Partial<HomeNote["mind"]> = {},
  unread = 0,
  narrowUnread = 0,
): HomeNote => {
  const readings = health(parts);
  return {
    mind: {
      id: "own",
      title: "Tides",
      autoTitle: "",
      kind: "mind",
      folderId: null,
      createdAt: "2026-10-20T09:00:00.000Z",
      updatedAt: "2026-10-20T09:10:00.000Z",
      ...mind,
    },
    health: readings,
    state: noteStateOf(readings, unread, narrowUnread),
  };
};

const initial = { hasDocuments: false, answers: [], note: null, exported: false, saved: null };
const answer = (id: string, updatedAt: string) => ({
  id,
  conversationId: "conversation",
  updatedAt,
});
const choose = (over: Partial<Parameters<typeof chooseHomeNextStep>[0]>) =>
  chooseHomeNextStep({ ...initial, ...over });

describe("Home's next step", () => {
  test("starts with files, then a question, once the User has their own", () => {
    expect(choose({})).toEqual({ kind: "add" });
    expect(choose({ hasDocuments: true })).toEqual({ kind: "ask" });
    expect(choose({ exported: true })).toBeNull();
    expect(choose({ exported: true, hasDocuments: true })).toBeNull();
  });

  test("follows the newer of an unfiled Answer and the most recently updated note", () => {
    const latest = answer("new", "2026-10-20T09:20:00.000Z");
    expect(
      choose({ answers: [latest, answer("old", "2026-10-20T09:00:00.000Z")], note: note() }),
    ).toEqual({ kind: "write", answer: latest });
    expect(
      choose({
        answers: [answer("old", "2026-10-20T09:05:00.000Z")],
        note: note({ checkable: 1, toCheck: [2] }),
      }),
    ).toMatchObject({ kind: "check", count: 1 });
    expect(
      choose({
        answers: [answer("same", "2026-10-20T09:10:00.000Z")],
        note: note({ checkable: 1, toCheck: [2] }),
      })?.kind,
    ).toBe("check");
  });

  test("counts the claims the badge counts, table cells and duplicates included", () => {
    expect(choose({ note: note({ checkable: 1, toCheck: [2] }) })).toMatchObject({
      kind: "check",
      count: 1,
    });
    expect(choose({ note: note({ checkable: 3, toCheck: [1, 10, 24] }) })).toMatchObject({
      kind: "check",
      count: 3,
    });
    expect(
      choose({ note: note({ checkable: 3, toCheck: [1, 10, 24], tableCells: [24] }) }),
    ).toMatchObject({ kind: "check", count: 3 });
  });

  test("something that needs a look comes before anything not checked, and is named by its count", () => {
    expect(
      choose({
        note: note({
          checkable: 4,
          unsupported: [1],
          contradicted: [10],
          notFound: [20],
          lookClaims: [1, 10, 20],
          toCheck: [30],
        }),
      }),
    ).toMatchObject({ kind: "look", count: 3 });
    expect(choose({ note: note({ checkable: 1, toCheck: [1] }) })?.kind).toBe("check");
    expect(choose({ note: note({ checkable: 1, contradicted: [1], lookClaims: [1] }) })?.kind).toBe(
      "look",
    );
  });

  test("every claim covered: ready to export, or done", () => {
    expect(choose({ note: note({ checkable: 2, found: [1, 2] }) })).toEqual({
      kind: "export",
      note: note({ checkable: 2, found: [1, 2] }),
      count: 0,
    });
    // A note a check reads nothing in has no export step: there is nothing it checked.
    expect(choose({ note: note() })).toBeNull();
    expect(choose({ note: note({ checkable: 1, checking: [1] }) })).toBeNull();
    // A sentence a change left to check is not ready to send, though the Note reads Checked; the
    // count is that sentence alone, never one a check cannot settle beside it (#2313).
    expect(
      choose({
        note: note({
          checkable: 3,
          supported: 1,
          toCheck: [10, 18],
          edited: [10],
          recheck: [10],
          failed: [18],
          uncheckable: [18],
          checkedAt: "2026-10-20T09:00:00.000Z",
        }),
      }),
    ).toMatchObject({ kind: "check", count: 1 });
  });

  test("an own export ends the first path: only the latest note's check states, and none when it is done", () => {
    expect(
      choose({ exported: true, answers: [answer("new", "2026-10-20T09:20:00.000Z")] }),
    ).toBeNull();
    expect(
      choose({
        exported: true,
        answers: [answer("new", "2026-10-20T09:20:00.000Z")],
        note: note({ checkable: 1, toCheck: [2] }),
      }),
    ).toMatchObject({ kind: "check" });
    expect(
      choose({ exported: true, note: note({ checkable: 1, unsupported: [2], lookClaims: [2] }) }),
    ).toMatchObject({
      kind: "look",
    });
    expect(choose({ exported: true, note: note({ checkable: 1, found: [1] }) })).toBeNull();
    expect(choose({ exported: true, note: note() })).toBeNull();
  });

  test("this session's saved Word export stands in until Open, then falls back to the check state", () => {
    const saved = { mindId: "own", path: "/output/Tides.docx", at: 1 };
    expect(choose({ exported: true, note: note({ checkable: 1, toCheck: [2] }), saved })).toEqual({
      kind: "exported",
      saved,
    });
    // Home passes only a saved Word export of the User's own note here.
    expect(
      choose({ exported: true, note: note({ checkable: 1, toCheck: [2] }), saved: null }),
    ).toMatchObject({ kind: "check" });
  });

  test("a check running, or one that gave no marks, leaves the row to the note's card", () => {
    expect(choose({ note: { ...note({ checkable: 1, toCheck: [1] }), busy: true } })).toBeNull();
    expect(choose({ note: { ...note({ checkable: 1, toCheck: [1] }), problem: true } })).toBeNull();
    expect(choose({ note: { ...note({ checkable: 1, found: [1] }), problem: true } })).toBeNull();
  });

  test("a file that couldn't be read inside the check's own scope keeps the note amber, before and after the first export", () => {
    // Every claim holds, but the narrowed check (a Folder, a Tag, or picked Documents) could not
    // read a file that may hold the evidence: the shared state is amber, with no claim to look at.
    const narrowed = note(
      { checkable: 1, found: [1], checkedAt: "2026-10-20T09:00:00.000Z" },
      {},
      1,
      1,
    );
    expect(narrowed.state).toMatchObject({
      kind: "needs-look",
      look: 0,
      unread: 1,
      unreadMatters: true,
    });
    expect(choose({ note: narrowed })).toMatchObject({ kind: "look", count: 0 });
    expect(choose({ note: narrowed, exported: true })).toMatchObject({ kind: "look", count: 0 });
    expect(
      translate("en", "home.next.unread", {
        mind: "Tides",
        files: translate("en", "unread.count.one", { count: "1" }),
      }),
    ).toBe("“Tides” · 1 file couldn’t be read");
    expect(
      translate("zh-CN", "home.next.unread", {
        mind: "Tides",
        files: translate("zh-CN", "unread.count.one", { count: "1" }),
      }),
    ).toBe("“Tides” · 1 个文件未能读取");
  });

  test("all Documents searched: an unread file leaves the note green, ready before the first export and done after it", () => {
    const allDocuments = note(
      { checkable: 1, found: [1], checkedAt: "2026-10-20T09:00:00.000Z" },
      {},
      1,
      0,
    );
    expect(allDocuments.state).toMatchObject({ kind: "checked", unread: 1, unreadMatters: false });
    expect(choose({ note: allDocuments })).toMatchObject({ kind: "export" });
    expect(choose({ note: allDocuments, exported: true })).toBeNull();
  });

  test("without the shared state the row never calls the note ready", () => {
    const onlyHealth = { mind: note().mind, health: health({ checkable: 1, found: [1] }) };
    expect(choose({ note: onlyHealth })).toMatchObject({ kind: "look" });
  });
});

describe("An own Answer", () => {
  const base = { id: "a", status: "done", steps: null } satisfies Pick<
    ConversationAnswer,
    "id" | "status" | "steps"
  >;

  test("is one that arrived, not the example's and not one that failed", () => {
    expect(ownAnswer(base, new Set())).toBe(true);
    expect(ownAnswer({ ...base, status: "failed" }, new Set())).toBe(false);
    expect(ownAnswer({ ...base, status: "streaming" }, new Set())).toBe(false);
    expect(ownAnswer(base, new Set(["a"]))).toBe(false);
    expect(
      ownAnswer(
        {
          ...base,
          steps: { sentAt: null, finishedAt: null, phases: [], reasoning: null, example: true },
        },
        new Set(),
      ),
    ).toBe(false);
  });
});

describe("The Answer Home offers to write", () => {
  const question: ConversationQuestion = {
    kind: "question",
    id: "q1",
    conversationId: "shown",
    text: "What are the payment terms?",
    askedFrom: null,
    focus: null,
    scope: null,
    model: null,
    forcedSkill: null,
    analyse: false,
    quotes: [],
    createdAt: "2026-10-20T09:00:00.000Z",
  };
  const said = (
    id: string,
    updatedAt: string,
    text = "Payment is due in 30 days.",
  ): ConversationAnswer => ({
    kind: "answer",
    id,
    conversationId: "shown",
    questionId: "q1",
    text,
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
    toolCalls: [],
    textOrigin: null,
    read: null,
    steps: null,
    createdAt: updatedAt,
    updatedAt,
  });
  const none = new Set<string>();
  const older = said("older", "2026-10-20T09:20:00.000Z");
  const newer = said("newer", "2026-10-20T09:30:00.000Z");
  const thread = [question, older, question, newer];
  const shown = { folded: false, onItsWay: false, examples: none, filed: none };

  test("is the newest one in the conversation the assistant shows", () => {
    expect(shownAnswer(thread, shown)).toEqual({
      id: "newer",
      conversationId: "shown",
      updatedAt: "2026-10-20T09:30:00.000Z",
    });
    expect(shownAnswer(thread, { ...shown, filed: new Set(["newer"]) })?.id).toBe("older");
    expect(shownAnswer([question, said("empty", newer.updatedAt, " "), older], shown)?.id).toBe(
      "older",
    );
  });

  test("is none in a new chat, as after a relaunch, so Home says to ask, in English and Chinese", () => {
    const after = shownAnswer([], shown);
    expect(after).toBeNull();
    const step = choose({ hasDocuments: true, answers: after ? [after] : [] });
    expect(step).toEqual({ kind: "ask" });
    expect(translate("en", "home.next.ask")).toBe("Ask about your files");
    expect(translate("zh-CN", "home.next.ask")).toBe("向你的文件提问");
  });

  test("is none while the assistant is folded, the example's, or filed", () => {
    expect(shownAnswer(thread, { ...shown, folded: true })).toBeNull();
    expect(shownAnswer(thread, { ...shown, examples: new Set(["older", "newer"]) })).toBeNull();
    expect(shownAnswer(thread, { ...shown, filed: new Set(["older", "newer"]) })).toBeNull();
  });

  test("is none while a follow-up's Answer is on its way, then that new Answer once it is done", () => {
    const followUp = said("follow-up", "2026-10-20T09:40:00.000Z", "Payment is due in 60 days.");
    const asking = [question, older, question];
    expect(shownAnswer(asking, { ...shown, onItsWay: true })).toBeNull();
    const streaming = [...asking, { ...followUp, status: "streaming" as const }];
    expect(shownAnswer(streaming, { ...shown, onItsWay: true })).toBeNull();
    expect(shownAnswer([...asking, followUp], shown)?.id).toBe("follow-up");
    expect(translate("en", "home.next.write")).toBe("Write the Answer as a note");
    expect(translate("zh-CN", "home.next.write")).toBe("把回答写成笔记");
  });
});

describe("A file the User's AI handed over (#4170)", () => {
  const handed = (
    state: Partial<HomeFile["state"]>,
    at = "2026-10-20T09:30:00.000Z",
  ): HomeFile => ({
    documentId: "budget",
    name: "Budget",
    at,
    state: {
      item: { kind: "file", documentId: "budget" },
      targetId: "file:budget",
      kind: "not-checked",
      done: 0,
      total: 0,
      look: 0,
      checkedAt: null,
      ...state,
    },
  });
  const choose = (file: HomeFile, mine: HomeNote | null = note({ toCheck: [] })) =>
    chooseHomeNextStep({
      hasDocuments: true,
      answers: [],
      note: mine,
      file,
      exported: false,
      saved: null,
    });

  test("handed over after the newest note: Home offers to check it, then to look at what its check found", () => {
    expect(choose(handed({}))).toMatchObject({ kind: "check", file: { name: "Budget" } });
    expect(choose(handed({}), null)).toMatchObject({ kind: "check", file: { name: "Budget" } });
    expect(choose(handed({ kind: "checked", total: 2, done: 2, look: 1 }))).toMatchObject({
      kind: "look",
      count: 1,
    });
    expect(translate("en", "home.next.checkFile", { mind: "Budget" })).toBe("Check “Budget”");
    expect(translate("zh-CN", "home.next.checkFile", { mind: "预算" })).toBe("核对“预算”");
  });

  const aboutFile = (step: ReturnType<typeof choose>) => step !== null && "file" in step;

  test("while it is checked, all of it fine, or older than the newest note, Home speaks of the note", () => {
    expect(aboutFile(choose(handed({ kind: "checking", total: 2, done: 1 })))).toBe(false);
    expect(aboutFile(choose(handed({ kind: "checked", total: 2, done: 2 })))).toBe(false);
    expect(aboutFile(choose(handed({}, "2026-10-20T09:00:00.000Z")))).toBe(false);
  });
});
