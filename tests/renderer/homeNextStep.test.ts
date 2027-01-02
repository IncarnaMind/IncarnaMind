import { describe, expect, test } from "vitest";
import type { NoteHealth } from "../../src/renderer/src/editor/healthCounts";
import {
  chooseHomeNextStep,
  type HomeFile,
  type HomeNote,
} from "../../src/renderer/src/homeNextStep";
import { nextStepParts } from "../../src/renderer/src/homeNextStepWords";
import { checkAgainWords } from "../../src/renderer/src/notCheckedWords";
import { noteStateOf } from "../../src/renderer/src/noteState";
import { translate } from "../../src/shared/i18n";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";

const health = (parts: Partial<NoteHealth> = {}): NoteHealth => ({
  found: [],
  notFound: [],
  lookClaims: [],
  lookNotFound: [],
  notFoundClaims: [],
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
  worksOut: [],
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

const initial = { note: null, exported: false, saved: null };
const choose = (over: Partial<Parameters<typeof chooseHomeNextStep>[0]>) =>
  chooseHomeNextStep({ ...initial, ...over });

describe("Home's next step", () => {
  test("offers no step before the User has a note, a handed-over file, or a saved export", () => {
    expect(choose({})).toBeNull();
    expect(choose({ exported: true })).toBeNull();
    expect("home.next.add" in en).toBe(false);
    expect("home.next.ask" in en).toBe(false);
    expect("home.next.add" in zhCN).toBe(false);
    expect("home.next.ask" in zhCN).toBe(false);
  });

  test("wording starts with the action and distinguishes one from several sentences in both languages (#2163)", () => {
    expect(translate("en", "home.next.check", { mind: "Tides" })).toBe("Check “Tides”");
    expect(translate("zh-CN", "home.next.check", { mind: "潮汐" })).toBe("核对“潮汐”");
    expect(translate("en", "home.next.look.one", { mind: "Tides" })).toBe(
      "Look at 1 sentence in “Tides”",
    );
    expect(translate("en", "home.next.look", { mind: "Tides", count: "3" })).toBe(
      "Look at 3 sentences in “Tides”",
    );
    expect(translate("zh-CN", "home.next.look.one", { mind: "潮汐" })).toBe(
      "查看“潮汐”中需要留意的 1 处",
    );
    expect(translate("zh-CN", "home.next.look", { mind: "潮汐", count: "3" })).toBe(
      "查看“潮汐”中需要留意的 3 处",
    );
    expect(translate("en", "home.next.export", { mind: "Tides" })).toBe("Export “Tides” to Word");
    expect(translate("zh-CN", "home.next.export", { mind: "潮汐" })).toBe("将“潮汐”导出为 Word");
    expect(translate("en", "home.next.exported")).toBe("Open the Word file");
    expect(translate("zh-CN", "home.next.exported")).toBe("打开导出的 Word 文件");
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

  // protects=Home's number is what its press asks again (#5027); fails_when=a sentence too long to check is counted with those out of date
  test("those out of date are counted without the sentences no check can settle", () => {
    const step = choose({
      note: note({
        toCheck: [1, 2, 3],
        recheck: [1, 2],
        outdated: [1, 2],
        failed: [3],
        uncheckable: [3],
        checkable: 3,
      }),
    });
    expect(step).toMatchObject({ kind: "check", count: 2, again: true });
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
    expect(choose({ exported: true })).toBeNull();
    expect(choose({ exported: true, note: note({ checkable: 1, toCheck: [2] }) })).toMatchObject({
      kind: "check",
    });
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
    expect(translate("en", "home.next.check", { mind: "Budget" })).toBe("Check “Budget”");
    expect(translate("zh-CN", "home.next.check", { mind: "预算" })).toBe("核对“预算”");
  });

  test("part of it checked and nothing found: Home offers Check for the lines that wait", () => {
    const partly = { kind: "checked", total: 2, done: 1, partly: true } as const;
    expect(choose(handed(partly))).toMatchObject({ kind: "check", count: 0 });
    expect(choose(handed({ ...partly, look: 1 }))).toMatchObject({ kind: "look", count: 1 });
  });

  const aboutFile = (step: ReturnType<typeof choose>) => step !== null && "file" in step;

  test("while it is checked, all of it fine, or older than the newest note, Home speaks of the note", () => {
    expect(aboutFile(choose(handed({ kind: "checking", total: 2, done: 1 })))).toBe(false);
    expect(aboutFile(choose(handed({ kind: "checked", total: 2, done: 2 })))).toBe(false);
    expect(aboutFile(choose(handed({}, "2026-10-20T09:00:00.000Z")))).toBe(false);
  });

  // protects=a workbook's results are of cells, so Home counts places (#5027); fails_when=it says sentences
  test.each([
    ["en", ["Check 3 places in “Budget” again", "Look at 1 place in “Budget”"]],
    ["zh-CN", ["重新核对“Budget”中的 3 处", "查看“Budget”中需要留意的 1 处"]],
  ] as const)("a workbook's step counts places (%s)", (language, words) => {
    const said = (state: Partial<HomeFile["state"]>) => {
      const step = choose({
        ...handed({ kind: "checked", total: 4, done: 4, ...state }),
        workbook: true,
      });
      if (!step) throw new Error("No step.");
      const { before, name, after } = nextStepParts(
        step,
        (key, params) => translate(language, key, params),
        language,
      );
      return `${before}${name}${after}`;
    };
    expect([said({ outdated: 3 }), said({ look: 1 })]).toEqual(words);
    expect(
      checkAgainWords(3, (key, params) => translate(language, key, params), language, true),
    ).toBe(language === "en" ? "Check 3 again" : "重新核对 3 处");
  });
});
