import { describe, expect,  test } from "vitest";
import {  mergeSearches, searchLanguage } from "../../src/core/answers/engine";
















describe("Searching across languages without Tools", { timeout: 30_000 }, () => {





  test("the language searched again is the Documents' most common one the Question isn't in", () => {
    const english = { language: "English", documents: 7 };
    const chinese = { language: "Chinese", documents: 5 };
    expect(searchLanguage("大潮在什么时候发生？", [english])).toBe("English");
    expect(searchLanguage("大潮在什么时候发生？", [chinese, english])).toBe("English");
    expect(searchLanguage("What is the size of the data that is used?", [english])).toBeNull();
    expect(searchLanguage("What is the size of the data that is used?", [english, chinese])).toBe(
      "Chinese",
    );
    // Too short to tell it is English, but it can't be Chinese: it has no Chinese characters.
    expect(searchLanguage("When are spring tides?", [english, chinese])).toBe("Chinese");
    expect(
      searchLanguage("When are spring tides?", [english, { language: "French", documents: 1 }]),
    ).toBeNull();
    expect(searchLanguage("When are spring tides?", [])).toBeNull();
  });

  test("two searches' Passages are given once each, ranked alternately so a small window keeps the best of each", () => {
    const shown = (id: string) =>
      `<passage id="${id}" document="Tides" pages="1">\nText ${id}\n</passage>`;
    const merged = mergeSearches([
      { text: [shown("P1"), shown("P2")].join("\n\n"), passageCount: 2, ranks: [1, 0] },
      { text: [shown("P2"), shown("P3")].join("\n\n"), passageCount: 2, ranks: [0, 1] },
    ]);
    expect(merged).toEqual({
      text: [shown("P1"), shown("P2"), shown("P3")].join("\n\n"),
      passageCount: 3,
      ranks: [2, 0, 3],
    });
    const none = {
      text: "No Passages in the User's Documents match this search.",
      passageCount: 0,
    };
    expect(mergeSearches([none, none])).toBe(none);
  });

  test("merged searches keep which Passage each is, so a whole read counts what it was given", () => {
    const shown = (id: string) =>
      `<passage id="${id}" document="Tides" pages="1">\nText ${id}\n</passage>`;
    const merged = mergeSearches([
      { text: [shown("P1"), shown("P2")].join("\n\n"), passageCount: 2, passageIds: ["a", "b"] },
      { text: [shown("P2"), shown("P3")].join("\n\n"), passageCount: 2, passageIds: ["b", "c"] },
    ]);
    expect(merged.passageIds).toEqual(["a", "b", "c"]);
  });
});
