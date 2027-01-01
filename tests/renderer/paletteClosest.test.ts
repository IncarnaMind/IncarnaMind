import { beforeAll, expect, test } from "vitest";
import type { ClosestMatch, Mind } from "../../src/core/api";
import type { Translate } from "../../src/renderer/src/objects";
import type { Findings, NamedDocument, PaletteGroup } from "../../src/renderer/src/palette";
import type * as Closest from "../../src/renderer/src/paletteClosest";
import { translate } from "../../src/shared/i18n";

let closest: typeof Closest;

beforeAll(async () => {
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  closest = await import("../../src/renderer/src/paletteClosest");
});

const en: Translate = (key, params) => translate("en", key, params);
const AT = "2026-12-01T09:00:00.000Z";
const note: Mind = {
  id: "m1",
  title: "Lin",
  autoTitle: "",
  kind: "mind",
  createdAt: AT,
  updatedAt: AT,
  folderId: null,
};
const file = (id: string): NamedDocument => ({
  id,
  name: `Report ${id}`,
  title: null,
  kind: "text",
  meetingMindId: null,
});

const inFile = (id: string): ClosestMatch => ({
  kind: "document",
  documentId: id,
  found: {
    documentId: id,
    passageId: `p-${id}`,
    pageFrom: null,
    pageTo: null,
    excerpt: "Prepared for Lin",
    highlights: [],
    atMs: null,
  },
});

test("the closest matches keep their order, one found by its name only is itself, and five show", () => {
  const files = ["1", "2", "3", "4", "5", "6"].map(file);
  const objects = {
    kinds: [
      {
        kind: {},
        objects: [
          { ref: { kind: "document", id: "1" }, name: "Report 1", meta: "", icon: () => null },
        ],
      },
    ],
    names: new Map(),
  } as unknown as Findings;
  const found: ClosestMatch[] = [
    { kind: "document", documentId: "1", found: null },
    {
      kind: "note",
      mindId: "m1",
      found: { mindId: "m1", blockId: "b", heading: "", excerpt: "November", highlights: [] },
    },
    { kind: "document", documentId: "gone", found: null },
    ...["2", "3", "4", "5", "6"].map(inFile),
  ];
  const [group] = closest.closestGroup(found, [note], files, objects, en, new Map());
  expect(group?.items.map((item) => [item.kind, item.name])).toEqual([
    ["object", "Report 1"],
    ["note", "Lin"],
    ["passage", "Report 2"],
    ["passage", "Report 3"],
    ["passage", "Report 4"],
  ]);
  expect(closest.closestGroup([], [note], files, objects, en, new Map())).toEqual([]);
});

test("only an action that holds the words leaves room for the closest matches", () => {
  const group = (id: string): PaletteGroup => ({ id, items: [] });
  expect(closest.nothingHolds([])).toBe(true);
  expect(closest.nothingHolds([group("actions")])).toBe(true);
  expect(closest.nothingHolds([group("actions"), group("documentText")])).toBe(false);
});
