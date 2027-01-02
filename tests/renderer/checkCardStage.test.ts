/**
 * The check card's first line (#3840): where the Note's check stands, said once. Not checked yet
 * before the Note's first whole check; Checking with how far it has got; Check done and when;
 * All supported and when, only with nothing left. The rows the head, its line or its foot already
 * count are not drawn again.
 */

import { describe, expect, test } from "vitest";
import type { MindCheckRun } from "../../src/core/api";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import {
  askedAgain,
  cardHeadWords,
  cardStageOf,
  checkAgainOffer,
  readLess,
  rowShownAt,
  wholeCheckStands,
} from "../../src/renderer/src/editor/checkCardStage";
import type { NoteHealth } from "../../src/renderer/src/editor/healthCounts";
import { allOutdated } from "../../src/renderer/src/notCheckedWords";
import { noteStateOf } from "../../src/renderer/src/noteState";
import { formatDateTime } from "../../src/shared/dates";
import { withoutTitles } from "../../src/shared/deckTitles";
import { emptyHealth } from "../../src/shared/emptyHealth";
import { translate } from "../../src/shared/i18n";
import { CHECK_READS } from "../../src/shared/mindCheck";
import { checkRows, countSentence } from "../../src/shared/noteHealth";
import type { Verification } from "../../src/shared/verification";

const CHECKED_AT = "2026-11-02T21:00:00.000Z";
const RUN_AT = "2026-11-02T21:04:00.000Z";

const health = (parts: Partial<NoteHealth>): NoteHealth => ({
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

const run = (over: Partial<MindCheckRun> = {}): MindCheckRun => ({
  at: RUN_AT,
  sentences: 6,
  stop: null,
  skipped: [],
  unexamined: [],
  ...over,
});

function stageOf(
  note: NoteHealth,
  last: MindCheckRun | null,
  progress: { words: string; done: number; total: number } | null = null,
) {
  const state = noteStateOf(note, 0);
  return cardStageOf({
    progress,
    state,
    wholeCheck: wholeCheckStands(last, note),
    health: note,
    problem: false,
  });
}

const WAITING = health({ checkable: 3, toCheck: [1, 5, 9] });
const CLEAN = health({ checkable: 3, supported: 3, supportedAt: [1, 5, 9], checkedAt: CHECKED_AT });
const LOOK = health({
  checkable: 3,
  supported: 2,
  supportedAt: [1, 5],
  unsupported: [9],
  lookClaims: [9],
  checkedAt: CHECKED_AT,
});

describe("where the card says the Note's check stands", () => {
  // protects=#3840: a whole check speaks for the Note only when one ran to its end, a result still holds and the model decided every sentence it read; one stopped by a cost cap or a plan limit, one that left a sentence undecided (#1682), or none, does not; fails_when=a stopped run keeps the verdict, an undecided sentence stops waiting for the Note's Check, or a Note never checked reads done
  test("a whole check stands only when it ran to its end and decided every sentence", () => {
    expect(wholeCheckStands(run(), CLEAN)).toBe(true);
    expect(wholeCheckStands(run({ stop: { reason: "cost-cap" } }), CLEAN)).toBe(false);
    expect(wholeCheckStands(null, CLEAN)).toBe(false);
    expect(wholeCheckStands(run(), WAITING)).toBe(false);
    const undecided = health({ ...CLEAN, toCheck: [12], unexamined: [12] });
    expect(wholeCheckStands(run({ unexamined: ["sentence"] }), undecided)).toBe(false);
    const uncheckedAi = health({ ...CLEAN, toCheck: [12], unchecked: [12] });
    expect(wholeCheckStands(run({ unchecked: ["sentence"] }), uncheckedAi)).toBe(false);
    // Once the AI's unchecked sentence is gone (undone or deleted), the whole check stands again (#3840).
    expect(wholeCheckStands(run({ unchecked: ["sentence"] }), CLEAN)).toBe(true);
  });

  // protects=#3840: before any check the card says Not checked yet and counts the sentences on its line, with no row repeating them; fails_when=the head says done, or the not-checked row counts them a second time
  test("before any check: Not checked yet, counted on the line, not in a row", () => {
    const stage = stageOf(WAITING, null);
    expect(stage).toEqual({ kind: "not-checked", sentences: 3, inRow: false });
    if (stage === null) throw new Error("No stage.");
    expect(rowShownAt(stage, "toCheck")).toBe(false);
    expect(cardHeadWords(stage, (key) => translate("en", key), "en")).toEqual({
      words: "Not checked yet",
      aside: null,
    });
  });

  // protects=#4853: a Note never checked with a not-found Citation or a kept-inside sentence still says Not checked yet, never Partly checked; fails_when=non-check rows (notFound, uncheckable) make hadCheck true
  test("never checked with a not-found Citation or kept-inside sentence stays Not checked yet", () => {
    const withNotFoundCitation = health({
      checkable: 3,
      toCheck: [1, 5, 9],
      notFound: [1],
      lookNotFound: [1],
    });
    const notFoundStage = stageOf(withNotFoundCitation, null);
    expect(notFoundStage).toEqual({ kind: "not-checked", sentences: 3, inRow: false });
    if (notFoundStage === null) throw new Error("No stage.");
    expect(cardHeadWords(notFoundStage, (key) => translate("en", key), "en")).toEqual({
      words: "Not checked yet",
      aside: null,
    });

    const withKeptInside = health({
      checkable: 3,
      toCheck: [1, 5, 9],
      uncheckable: [1],
    });
    const keptInsideStage = stageOf(withKeptInside, null);
    expect(keptInsideStage).toEqual({ kind: "not-checked", sentences: 2, inRow: false });
    if (keptInsideStage === null) throw new Error("No stage.");
    expect(cardHeadWords(keptInsideStage, (key) => translate("en", key), "en")).toEqual({
      words: "Not checked yet",
      aside: null,
    });
  });

  // protects=#4853: a check stopped part-way (e.g. cost-cap), or results with no whole check, never say Not checked yet or Checked; they say Partly checked / 部分已核对 with when and keep the waiting row beside the results so far; fails_when=the waiting row goes, or the head says Not checked yet or Checked on a partly checked Note
  test("results so far with sentences waiting: Partly checked with when, and the waiting row stays", () => {
    const partial = health({
      checkable: 3,
      supported: 1,
      supportedAt: [1],
      toCheck: [5, 9],
      checkedAt: CHECKED_AT,
    });
    for (const last of [null, run({ stop: { reason: "cost-cap" } })]) {
      const stage = stageOf(partial, last);
      expect(stage).toEqual({ kind: "partly-checked", at: CHECKED_AT, edited: 0, sentences: 2 });
      if (stage === null) throw new Error("No stage.");
      expect(cardHeadWords(stage, (key) => translate("en", key), "en")).toEqual({
        words: "Partly checked",
        aside: formatDateTime(CHECKED_AT, "en"),
      });
      expect(cardHeadWords(stage, (key) => translate("zh-CN", key), "zh-CN")).toEqual({
        words: "部分已核对",
        aside: formatDateTime(CHECKED_AT, "zh-CN"),
      });
      expect(rowShownAt(stage, "toCheck")).toBe(true);
      expect(rowShownAt(stage, "supported")).toBe(true);
    }
    const aiUnchecked = health({ ...partial, unchecked: [5, 9] });
    const aiStage = stageOf(aiUnchecked, run({ unchecked: ["s1", "s2"] }));
    expect(aiStage).toEqual({ kind: "partly-checked", at: CHECKED_AT, edited: 0, sentences: 2 });
    expect(rowShownAt(aiStage, "toCheck")).toBe(true);
    expect(rowShownAt(aiStage, "supported")).toBe(true);
  });

  // protects=#4853: partly-checked uses Partly checked / 部分已核对 when some waiting sentences were never checked (e.g. example Note after Change to 38.6%), and Checked / 已核对 when the only waiting sentences changed since their check; fails_when=either head says Not checked yet or overclaims Checked when unchecked sentences remain
  test("partly-checked chooses Partly checked when unchecked sentences remain, and Checked when only edited sentences wait", () => {
    const afterCorrection = health({
      checkable: 7,
      toCheck: [1, 5, 9, 13, 17, 21, 25],
      recheck: [1],
      edited: [1],
      checkedAt: null,
      lastCheckedAt: CHECKED_AT,
    });
    const stage = stageOf(afterCorrection, null);
    expect(stage).toEqual({ kind: "partly-checked", at: CHECKED_AT, edited: 1, sentences: 7 });
    if (stage === null) throw new Error("No stage.");
    expect(cardHeadWords(stage, (key) => translate("en", key), "en")).toEqual({
      words: "Partly checked",
      aside: formatDateTime(CHECKED_AT, "en"),
    });
    expect(cardHeadWords(stage, (key) => translate("zh-CN", key), "zh-CN")).toEqual({
      words: "部分已核对",
      aside: formatDateTime(CHECKED_AT, "zh-CN"),
    });
    expect(rowShownAt(stage, "toCheck")).toBe(true);

    // When every waiting sentence is one that changed since its check, the head says Checked and its line counts it once.
    const onlyEdited = health({
      checkable: 1,
      toCheck: [1],
      recheck: [1],
      edited: [1],
      checkedAt: null,
      lastCheckedAt: CHECKED_AT,
    });
    const editedOnlyStage = stageOf(onlyEdited, run());
    expect(editedOnlyStage).toEqual({
      kind: "partly-checked",
      at: CHECKED_AT,
      edited: 1,
      sentences: 1,
    });
    if (editedOnlyStage === null) throw new Error("No stage.");
    expect(cardHeadWords(editedOnlyStage, (key) => translate("en", key), "en")).toEqual({
      words: "Checked",
      aside: formatDateTime(CHECKED_AT, "en"),
    });
    expect(cardHeadWords(editedOnlyStage, (key) => translate("zh-CN", key), "zh-CN")).toEqual({
      words: "已核对",
      aside: formatDateTime(CHECKED_AT, "zh-CN"),
    });
    expect(rowShownAt(editedOnlyStage, "toCheck")).toBe(false);
  });

  // protects=#3840: a run going says Checking and how far it has got at the head's end, and no row counts what is being checked or waiting; one not counted yet says only its own words; fails_when=a row repeats the head's count, or a count shows before it is known
  test("a run going: Checking and its count at the head, no row repeating it", () => {
    const counted = stageOf(WAITING, null, { words: "Checking this Note…", done: 3, total: 12 });
    if (counted === null) throw new Error("No stage.");
    expect(cardHeadWords(counted, (key, params) => translate("en", key, params), "en")).toEqual({
      words: "Checking…",
      aside: "3 of 12",
    });
    expect(
      cardHeadWords(counted, (key, params) => translate("zh-CN", key, params), "zh-CN"),
    ).toEqual({ words: "正在核对…", aside: "3/12" });
    expect(rowShownAt(counted, "checking")).toBe(false);
    expect(rowShownAt(counted, "toCheck")).toBe(false);
    expect(rowShownAt(counted, "supported")).toBe(true);

    const uncounted = stageOf(WAITING, null, {
      words: "Checking in your own AI.",
      done: 0,
      total: 0,
    });
    if (uncounted === null) throw new Error("No stage.");
    expect(cardHeadWords(uncounted, (key) => translate("en", key), "en")).toEqual({
      words: "Checking in your own AI.",
      aside: null,
    });
  });

  // protects=#3840: once done with something to look at, the head says Check done and when the newest check ended, as Home and the Saved line say it, with no other count; fails_when=the head counts what needs a look, or gives a time the Note's other places don't
  test.each(["en", "zh-CN"] as const)(
    "done with things to look at: Check done and when (%s)",
    (language) => {
      const stage = stageOf(LOOK, run());
      expect(stage).toEqual({ kind: "done", at: CHECKED_AT });
      if (stage === null) throw new Error("No stage.");
      expect(cardHeadWords(stage, (key) => translate(language, key), language)).toEqual({
        words: translate(language, "checks.head.done"),
        aside: formatDateTime(CHECKED_AT, language),
      });
    },
  );

  // protects=#3840: a Note all supported says All supported and when, once, and no row says the same count again; fails_when=a supported row repeats the line's count, or All supported shows over anything left
  test("all supported: All supported and when, and no supported row", () => {
    const stage = stageOf(CLEAN, run());
    expect(stage).toEqual({ kind: "clean", at: CHECKED_AT, sentences: 3 });
    if (stage === null) throw new Error("No stage.");
    expect(rowShownAt(stage, "supported")).toBe(false);
    expect(rowShownAt(stage, "notYetCited")).toBe(true);
    expect(cardHeadWords(stage, (key) => translate("en", key), "en").words).toBe("All supported");
  });

  // protects=#3840: a sentence a check is reading with no run of the Note's counted here, as one from another device, has the head say Checking with no count and no row repeating it; fails_when=the head says done over a sentence being checked, or a row counts it
  test("a sentence being checked with no run here: Checking, with no count", () => {
    const stage = stageOf(health({ ...CLEAN, checking: [9] }), run());
    expect(stage).toEqual({ kind: "checking", words: null, done: 0, total: 0 });
    if (stage === null) throw new Error("No stage.");
    expect(cardHeadWords(stage, (key) => translate("en", key), "en")).toEqual({
      words: "Checking…",
      aside: null,
    });
    expect(rowShownAt(stage, "checking")).toBe(false);
  });

  // protects=#3840: after a whole check, a sentence edited or added since keeps the card done, never Not checked yet, and leaves All supported off; its count goes to the foot's Check N new, not a row; fails_when=the card goes back to Not checked yet over one edit, still says All supported, or counts the edit twice
  test("a sentence edited after a whole check: Check done, the count left to the foot", () => {
    const edited = health({
      checkable: 3,
      supported: 2,
      supportedAt: [1, 5],
      toCheck: [9],
      checkedAt: CHECKED_AT,
    });
    const stage = stageOf(edited, run());
    expect(stage).toEqual({ kind: "done", at: CHECKED_AT });
    expect(rowShownAt(stage, "toCheck")).toBe(false);
  });

  // protects=#3961,#4853: when a check ends in a problem with sentences still not checked on a previously checked Note, the card says Partly checked and shows the not-checked row; fails_when=a failed check hides what was not checked or calls a checked Note Not checked yet
  test("a failed check with unchecked sentences shows Partly checked and the not-checked row", () => {
    const edited = health({
      checkable: 3,
      supported: 2,
      supportedAt: [1, 5],
      toCheck: [9],
      checkedAt: CHECKED_AT,
    });
    const stage = cardStageOf({
      progress: null,
      state: noteStateOf(edited, 0),
      wholeCheck: wholeCheckStands(run(), edited),
      health: edited,
      problem: true,
    });
    expect(stage).toEqual({ kind: "partly-checked", at: CHECKED_AT, edited: 0, sentences: 1 });
    if (stage === null) throw new Error("No stage.");
    expect(cardHeadWords(stage, (key) => translate("en", key), "en").words).toBe("Partly checked");
    expect(cardHeadWords(stage, (key) => translate("zh-CN", key), "zh-CN").words).toBe(
      "部分已核对",
    );
    expect(rowShownAt(stage, "toCheck")).toBe(true);
  });

  // protects=countSentence tracks sentences skipped by a check as nothing-to-check so CheckBadge and HealthCard can show Checked / Check done instead of unavailable (#4278); fails_when=health.skipped stays 0 for skippedByCheck sentences
  test("countSentence increments health.skipped only when skippedByCheck is true (#4278)", () => {
    const counted = emptyHealth();
    countSentence(counted, {
      from: 1,
      text: "Thank you for reading.",
      claim: null,
      citations: [],
      inTable: false,
      state: { kind: "not-claim" },
      skippedByCheck: true,
    });
    countSentence(counted, {
      from: 21,
      text: "Thanks!",
      claim: null,
      citations: [],
      inTable: false,
      state: { kind: "not-claim" },
    });
    expect(counted.skipped).toBe(1);
    expect(counted.checkable).toBe(0);
    expect(noteStateOf(counted, 0)).toBeNull();
  });

  // protects=#4972: a deck's titles that only name their slides, which most checks give no result, are never counted as not checked, before its check or after, and a longer title and a bullet are; fails_when=a checked deck says such a title is not checked, a title that makes a claim goes unsaid, a bullet nobody reported goes unsaid, or a deck of titles alone counts nothing
  test("a deck's titles are left out of what isn't checked (#4972)", () => {
    const deck = (...lines: { text: string; heading?: boolean; checked?: boolean }[]) => {
      const counted = emptyHealth();
      lines.forEach(({ text, heading = false, checked = false }, at) => {
        countSentence(counted, {
          from: at,
          text,
          claim: null,
          citations: [],
          inTable: false,
          heading,
          state: checked ? { kind: "checking" } : { kind: "to-check", fresh: false, why: "none" },
        });
      });
      const health = withoutTitles(counted, { slides: {} } as Verification);
      return {
        rows: checkRows(health).find(({ row }) => row === "toCheck")?.places,
        waiting: health.toCheck,
        said: noteStateOf(health, 0)?.notChecked,
      };
    };
    const title = { text: "Harbour plan", heading: true };
    const claim = { text: "The office closes on Sundays." };
    expect(deck(title, claim, { text: "Market leader in northern ports" })).toEqual({
      rows: [1, 2],
      waiting: [1, 2],
      said: 2,
    });
    expect(deck(title, { ...claim, checked: true })).toEqual({
      rows: undefined,
      waiting: [],
      said: 0,
    });
    const figure = { text: "Cargo grew 9% in 2023.", heading: true };
    expect(deck(title, figure, { ...claim, checked: true })).toMatchObject({ rows: [1], said: 1 });
    expect(deck(title, { text: "Tides", heading: true })).toMatchObject({ rows: [0, 1], said: 2 });
    for (const text of ["Exports overtook imports in the north", "北部地区出口超过进口"])
      expect(deck({ text, heading: true }, { ...claim, checked: true })).toMatchObject({ said: 1 });
    expect(deck({ text: "港口规划", heading: true }, { ...claim, checked: true }).said).toBe(0);
  });

  // protects=#4863: when two sentences were checked at different times and the later one was edited since, the card shows the newest check's time (lastCheckedAt); fails_when=cardStageOf keeps the older checkedAt
  test("shows the newest check's time when a later-checked sentence was edited since (#4863)", () => {
    const earlier = "2026-11-02T10:00:00.000Z";
    const later = "2026-11-02T11:30:00.000Z";
    const mixed = health({
      checkable: 2,
      supported: 1,
      supportedAt: [1],
      toCheck: [20],
      recheck: [20],
      edited: [20],
      checkedAt: earlier,
      lastCheckedAt: later,
    });
    const stage = stageOf(mixed, null);
    expect(stage).toEqual({ kind: "partly-checked", at: later, edited: 1, sentences: 1 });
  });

  // protects=#4884: once a check has finished (done or clean), cardStageOf reports the newest check's time across checkedAt and lastCheckedAt; fails_when=finished stages keep the older checkedAt instead of newestCheckAt
  test("finished done and clean stages show the newest check's time (#4884)", () => {
    const earlier = "2026-11-02T10:00:00.000Z";
    const later = "2026-11-02T11:30:00.000Z";

    const cleanNewerLast = health({
      ...CLEAN,
      checkedAt: earlier,
      lastCheckedAt: later,
    });
    expect(stageOf(cleanNewerLast, run())).toEqual({
      kind: "clean",
      at: later,
      sentences: 3,
    });

    const cleanNewerStanding = health({
      ...CLEAN,
      checkedAt: later,
      lastCheckedAt: earlier,
    });
    expect(stageOf(cleanNewerStanding, run())).toEqual({
      kind: "clean",
      at: later,
      sentences: 3,
    });

    const doneNewerLast = health({
      checkable: 3,
      supported: 2,
      supportedAt: [1, 5],
      toCheck: [9],
      checkedAt: earlier,
      lastCheckedAt: later,
    });
    expect(stageOf(doneNewerLast, run())).toEqual({
      kind: "done",
      at: later,
    });
  });

  // protects=#4863: a changed sentence whose Citation isn't found is counted in look only (never twice as waiting) and never hides the row for a never-checked sentence; fails_when=edited includes lookClaims positions and hides toCheck row
  test("a changed sentence whose Citation isn't found is not counted twice and does not hide a never-checked sentence (#4863)", () => {
    const mixed = health({
      checkable: 2,
      lookClaims: [10],
      lookNotFound: [12],
      notFound: [12],
      toCheck: [10, 50],
      recheck: [10],
      edited: [10],
      checkedAt: null,
      lastCheckedAt: CHECKED_AT,
    });
    const stage = stageOf(mixed, null);
    expect(stage).toEqual({ kind: "partly-checked", at: CHECKED_AT, edited: 0, sentences: 1 });
    expect(rowShownAt(stage, "toCheck")).toBe(true);
    if (stage === null) throw new Error("No stage.");
    expect(cardHeadWords(stage, (key) => translate("en", key), "en").words).toBe("Partly checked");
  });

  // protects=#5003: a check that ran to its end and left some sentences has one way to check them: the Note's button while it reads Check, else Check the rest in the card, beside what the check found; fails_when=the button says what the check found and the card offers no check, so the rest can't be checked
  test.each([
    {
      found: "something to look at",
      lookClaims: [20],
      unsupported: [20],
      button: "look",
      offer: "rest",
    },
    { found: "nothing to look at", lookClaims: [], unsupported: [], button: "check", offer: null },
  ])(
    "a check that left sentences and found $found: the rest is one press away",
    ({ lookClaims, unsupported, button, offer }) => {
      const left = health({
        checkable: 3,
        lookClaims,
        unsupported,
        toCheck: [40],
        unchecked: [40],
        supported: 1,
        supportedAt: [1],
        checkedAt: CHECKED_AT,
      });
      const state = noteStateOf(left);
      const stage = stageOf(left, run());
      expect(stage?.kind).toBe("partly-checked");
      const view = checkButtonOf(
        {
          state,
          running: null,
          asked: null,
          waiting: false,
          justChecked: false,
          wholeCheck: wholeCheckStands(run(), left),
          ranToEnd: true,
        },
        (key) => translate("en", key),
        "en",
      );
      expect(view?.kind).toBe(button);
      expect(checkAgainOffer(stage, view?.kind === "check", state?.notChecked ?? 0, run())).toBe(
        offer,
      );
    },
  );

  // protects=#5003: a sentence a check by an older release never read isn't called new; fails_when=after an update the card of a Note nobody edited says "Check 5 new"
  test.each([
    { by: "this version", reads: CHECK_READS, waiting: 5, offer: 5 },
    { by: "an older release", reads: undefined, waiting: 5, offer: "rest" },
    { by: "an older release", reads: undefined, waiting: 0, offer: 0 },
  ])(
    "a done check by $by, with $waiting sentences to check, offers $offer",
    ({ reads, waiting, offer }) => {
      const done = { kind: "done", at: CHECKED_AT } as const;
      const last = { ...run(), reads };
      expect(checkAgainOffer(done, false, waiting, last)).toBe(offer);
      expect(rowShownAt(done, "toCheck", readLess(last))).toBe(reads === undefined);
    },
  );
});

describe("What the card's press asks where every result out of date already needs a look (#5027)", () => {
  const button = (state: ReturnType<typeof noteStateOf>) =>
    checkButtonOf(
      {
        state,
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        wholeCheck: true,
        ranToEnd: true,
      },
      (key) => translate("en", key),
      "en",
    );
  const offered = (parts: Partial<NoteHealth>) => {
    const left = health({ checkable: 4, supportedAt: [9], supported: 1, ...parts });
    const state = noteStateOf(left);
    const view = button(state);
    const again = askedAgain(state);
    const done = { kind: "done", at: CHECKED_AT } as const;
    return {
      again,
      checks: view?.kind === "check",
      offer: checkAgainOffer(done, view?.kind === "check", state?.notChecked ?? 0, run(), again),
      allOutdated: state !== null && allOutdated(state),
    };
  };

  // protects=Check again on the card asks what is out of date; fails_when=it asks every sentence of the Note because the one out of date is counted among those that need a look
  test("the header's Check again asks it, and the card offers nothing that asks everything", () => {
    expect(
      offered({ lookClaims: [1], outdated: [1], outdatedLook: [1], toCheck: [1], recheck: [1] }),
    ).toEqual({ again: 1, checks: true, offer: null, allOutdated: false });
  });

  // protects=the card's count is what its press asks; fails_when=a result out of date whose Citation isn't found either is left out of it
  test("one whose Citation isn't found either is counted, beside another out of date", () => {
    const cited = { lookClaims: [1], notFound: [1], lookNotFound: [1] };
    expect(offered({ ...cited, outdated: [1], toCheck: [1], recheck: [1] })).toEqual({
      again: 1,
      checks: false,
      offer: { again: 1 },
      allOutdated: false,
    });
    expect(offered({ ...cited, outdated: [1, 5], toCheck: [1, 5], recheck: [1, 5] })).toEqual({
      again: 2,
      checks: false,
      offer: { again: 2 },
      allOutdated: true,
    });
  });
});
