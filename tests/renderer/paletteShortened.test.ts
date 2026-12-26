import { expect, test } from "vitest";
import type { Translate } from "../../src/renderer/src/objects";
import type { PaletteGroup, PaletteItem } from "../../src/renderer/src/palette";
import { fullGroups, MOST_FOUND, shortened } from "../../src/renderer/src/paletteShortened";
import { translate } from "../../src/shared/i18n";

const en: Translate = (key, params) => translate("en", key, params);

const group = (id: string, count: number): PaletteGroup => ({
  id,
  items: Array.from(
    { length: count },
    (_, at): PaletteItem => ({
      kind: "note",
      key: `note:${id}-${at}`,
      mindId: `${id}-${at}`,
      blockId: "",
      name: `Note ${at}`,
      meta: "",
      excerpt: "",
      highlights: [],
    }),
  ),
});

const names = (groups: readonly PaletteGroup[]) =>
  groups.map(({ items }) => [items.length, items.at(-1)?.name]);

// protects=a list in Search that is cut says how many there are and where the rest starts (#5078); fails_when=it is cut without a word, or a count is given as all of them when the search stopped there.
test("a cut list ends with a row for the rest, unless that row would stand for one item", () => {
  const groups = [group("notes", 6), group("documentText", 8), group("actions", 8)];
  const listed = shortened(groups, new Set(), en);
  expect(names(listed)).toEqual([
    [6, "Note 5"],
    [6, "Show all 8"],
    [8, "Note 7"],
  ]);
  expect(listed[1]?.items.at(-1)).toMatchObject({ kind: "more", next: "note:documentText-5" });
  expect(names(shortened(groups, new Set(["documentText"]), en))[1]).toEqual([8, "Note 7"]);
  expect(names(shortened(groups, new Set(), en, ["documentText"]))[1]).toEqual([
    6,
    "Show the first 8",
  ]);
});

test("fullGroups identifies capped groups and palette.moreNotShown formats in EN and ZH (#5248)", () => {
  const full = { items: Array.from({ length: MOST_FOUND }, (_, i) => i) };
  const small = { items: [1, 2] };
  expect(fullGroups(small, full, small)).toEqual(["meetingText", "documentText"]);
  expect(fullGroups(full, small, full)).toEqual(["notes", "annotations"]);
  expect(translate("en", "palette.moreNotShown", { count: "100" })).toContain("100");
  expect(translate("zh-CN", "palette.moreNotShown", { count: "100" })).toContain("100");
});
