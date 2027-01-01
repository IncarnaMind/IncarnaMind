import { expect, test } from "vitest";
import { notKept } from "../helpers/stoppedApp/compare";
import { planOf } from "../helpers/stoppedApp/plan";
import type { View } from "../helpers/stoppedApp/view";

test("a namespaced day can make a new version of its files", () => {
  const namespace = "Walk42D0 ";
  const steps = planOf(42, 1_000, namespace);
  const versions = steps.filter((step) => step.do === "newVersion");
  expect(versions.length).toBeGreaterThan(0);
  for (const step of versions) {
    if (step.do !== "newVersion") continue;
    expect(step.file).toMatch(/^Walk42D0 Log /);
    expect(step.added).toMatch(/^Walk42D0 Log /);
  }
});

test("the walk catches a waiting Deck suggestion lost at a restart or during another request", () => {
  const before: View = {
    notes: {},
    documents: {},
    folders: [],
    linked: [],
    deleted: [],
    settings: {},
    tabs: [],
    requests: [],
    calls: {},
    output: {},
    decks: { Deck: { says: "17 boats", before: null, suggestions: ["first", "second"] } },
  };
  const lost = {
    ...before,
    decks: { Deck: { says: "17 boats", before: null, suggestions: ["first"] } },
  };
  expect(notKept(lost, before, undefined)).not.toEqual([]);
  expect(
    notKept(lost, before, undefined, {
      do: "askForDeckChange",
      note: "Note",
      deck: "Deck",
      text: "19 boats",
    }),
  ).not.toEqual([]);
  expect(
    notKept(lost, before, undefined, { do: "answerDeckChange", deck: "Deck", accept: false }),
  ).not.toEqual([]);
});

test("after checkNote, not-checked stands only with reason evidence-unkept and within ownCheck unkept count", () => {
  const note = (marks: string[]) => ({
    folder: null,
    text: ["paragraph: Station 114 logged 124 high tides in March."],
    marks,
    versions: [],
    suggestions: 0,
  });
  const viewWith = (marks: string[], otherMarks: string[] = []): View => ({
    notes: { "Note 15": note(marks), "Other Note": note(otherMarks) },
    documents: {},
    folders: [],
    linked: [],
    deleted: [],
    settings: {},
    tabs: [],
    requests: [],
    calls: {},
    output: {},
    decks: {},
  });
  const expected = viewWith(
    [
      "unsupported: Station 59 logged 69 high tides in March.",
      "supported: Station 114 logged 124 high tides in March.",
      "supported: Station 389 logged 399 high tides in March.",
    ],
    ["supported: Harbour depth is 14 metres."],
  );
  const oneUnkept = viewWith(
    [
      "unsupported: Station 59 logged 69 high tides in March.",
      "not-checked (evidence-unkept): Station 114 logged 124 high tides in March.",
      "supported: Station 389 logged 399 high tides in March.",
    ],
    ["supported: Harbour depth is 14 metres."],
  );
  const twoUnkept = viewWith(
    [
      "unsupported: Station 59 logged 69 high tides in March.",
      "not-checked (evidence-unkept): Station 114 logged 124 high tides in March.",
      "not-checked (evidence-unkept): Station 389 logged 399 high tides in March.",
    ],
    ["supported: Harbour depth is 14 metres."],
  );
  const noReason = viewWith(
    [
      "unsupported: Station 59 logged 69 high tides in March.",
      "not-checked: Station 114 logged 124 high tides in March.",
      "supported: Station 389 logged 399 high tides in March.",
    ],
    ["supported: Harbour depth is 14 metres."],
  );
  const otherReason = viewWith(
    [
      "unsupported: Station 59 logged 69 high tides in March.",
      "not-checked (failed): Station 114 logged 124 high tides in March.",
      "supported: Station 389 logged 399 high tides in March.",
    ],
    ["supported: Harbour depth is 14 metres."],
  );
  const wrongNote = viewWith(
    [
      "unsupported: Station 59 logged 69 high tides in March.",
      "supported: Station 114 logged 124 high tides in March.",
      "supported: Station 389 logged 399 high tides in March.",
    ],
    ["not-checked (evidence-unkept): Harbour depth is 14 metres."],
  );
  const extraSlip = viewWith(
    [
      "supported: Station 59 logged 69 high tides in March.",
      "not-checked (evidence-unkept): Station 114 logged 124 high tides in March.",
      "supported: Station 389 logged 399 high tides in March.",
    ],
    ["supported: Harbour depth is 14 metres."],
  );

  expect(notKept(oneUnkept, expected, undefined, undefined, { "Note 15": 1 })).toEqual([]);
  expect(notKept(oneUnkept, expected, undefined)).not.toEqual([]);
  expect(notKept(oneUnkept, expected, undefined, undefined, { "Note 15": 0 })).not.toEqual([]);
  expect(notKept(twoUnkept, expected, undefined, undefined, { "Note 15": 1 })).not.toEqual([]);
  expect(notKept(twoUnkept, expected, undefined, undefined, { "Note 15": 2 })).toEqual([]);
  expect(notKept(noReason, expected, undefined, undefined, { "Note 15": 1 })).not.toEqual([]);
  expect(notKept(otherReason, expected, undefined, undefined, { "Note 15": 1 })).not.toEqual([]);
  expect(notKept(wrongNote, expected, undefined, undefined, { "Note 15": 1 })).not.toEqual([]);
  expect(notKept(extraSlip, expected, undefined, undefined, { "Note 15": 1 })).not.toEqual([]);
});

test("an interrupted check may say not found when it records the source it missed", () => {
  const sentence = "Station 128 logged 138 high tides in March.";
  const note = (marks: string[], unreadByMark?: string[][]) => ({
    folder: null,
    text: [`paragraph: ${sentence}`],
    marks,
    versions: [],
    suggestions: 0,
    ...(unreadByMark && { unreadByMark }),
  });
  const view = (marks: string[], unread?: string[][]): View => ({
    notes: { Report: note(marks, unread) },
    documents: { "Log 17": { folder: null, status: "ready", text: sentence, notes: [] } },
    folders: [],
    linked: [],
    deleted: [],
    settings: {},
    tabs: [],
    requests: [],
    calls: {},
    output: {},
    decks: {},
  });
  const before = view([]);
  const after = view([`supported: ${sentence}`]);
  const step = { do: "checkNote", note: "Report" } as const;
  expect(notKept(view([`unsupported: ${sentence}`], [["Log 17"]]), before, after, step)).toEqual(
    [],
  );
  expect(notKept(view([`unsupported: ${sentence}`]), before, after, step)).not.toEqual([]);
  expect(notKept(view([`unsupported: ${sentence}`], [["Other"]]), before, after, step)).not.toEqual(
    [],
  );
  expect(
    notKept(view([`not-checked (failed): ${sentence}`], [["Log 17"]]), before, after, step),
  ).not.toEqual([]);
});
