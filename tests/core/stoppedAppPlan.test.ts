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
