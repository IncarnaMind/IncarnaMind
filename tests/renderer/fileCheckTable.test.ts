import { getSchema } from "@tiptap/core";
import { expect, test } from "vitest";
import type { ShownClaim } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { checkedRowCells } from "../../src/renderer/src/editor/rowResults";

const schema = getSchema(noteExtensions());

const row = (...cells: string[]) => ({
  type: "tableRow",
  content: cells.map((text) => ({
    type: "tableCell",
    content: [{ type: "paragraph", ...(text && { content: [{ type: "text", text }] }) }],
  })),
});

const doc = schema.nodeFromJSON({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Trips by quarter are below." }] },
    {
      type: "table",
      content: [
        row("Quarter", "Trips", "Share"),
        row("January to March", "74,200", "18%"),
        row("Summer months", "", ""),
        row("", "142,900", "34%"),
      ],
    },
  ],
});

const placeOf = (words: string) => {
  let found = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === words) found = pos;
  });
  return found;
};

const claimOn = (words: string) => {
  const from = placeOf(words);
  return {
    from,
    to: from + words.length,
    shown: { state: "supported" },
    check: { id: words, state: "supported", checkedAt: "2026-12-22T09:00:00.000Z" },
  } as unknown as ShownClaim;
};

const toCheck = (claims: readonly ShownClaim[], headings: boolean) =>
  noteHealth(doc, { claims, headings, citationCheck: () => "found" }).toCheck;

test("a table's row in a file counts once, as its check reads it", () => {
  const sentence = placeOf("Trips by quarter are below.");
  // The check is sent its heading row too, which holds words only: "Quarter — Trips; Share".
  expect(toCheck([], true)).toEqual([
    sentence,
    placeOf("Quarter"),
    placeOf("January to March"),
    placeOf("142,900"),
  ]);
  expect(toCheck(["Quarter", "January to March", "142,900"].map(claimOn), true)).toEqual([
    sentence,
  ]);
});

test("a Note's own table still counts each cell with a figure", () => {
  expect(toCheck([claimOn("January to March")], false)).toContain(placeOf("74,200"));
});

test("a row's result stands for its filled cells, on the first one alone", () => {
  expect(checkedRowCells(doc, placeOf("January to March"))).toEqual([
    "January to March",
    "74,200",
    "18%",
  ]);
  expect(checkedRowCells(doc, placeOf("142,900"))).toEqual(["142,900", "34%"]);
  expect(checkedRowCells(doc, placeOf("74,200"))).toBeNull();
  expect(checkedRowCells(doc, placeOf("Trips by quarter are below."))).toBeNull();
});
