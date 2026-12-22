import { describe, expect, test } from "vitest";
import type { SlideOutline } from "../../src/core/documents/formats/pptx";
import type { Item, SlideDrawing } from "../../src/core/documents/formats/pptxDrawing";
import type { FileCheckMark } from "../../src/renderer/src/fileCheck";
import {
  slideCheckRanges,
  withCheckRanges,
} from "../../src/renderer/src/viewer/slides/slidePlaces";

const mark = (checkId: string, text: string, row?: string): FileCheckMark => ({
  checkId,
  blockId: checkId,
  text,
  ...(row !== undefined && { row }),
  state: "look",
  page: 3,
  heading: "claim.why.unsupported",
  quiet: false,
  wash: "unsupported",
});
const body = (...lines: string[]) => ({
  paragraphs: lines.map((text) => ({ runs: [{ text, lineBreak: false }] })),
});
const own = { origin: "slide" as const };
const box = { x: 0, y: 0, w: 100, h: 50 };
const shape = (...lines: string[]) => ({ ...own, kind: "shape", box, text: body(...lines) });
const table = (...rows: string[][]) => ({
  ...own,
  kind: "table",
  box,
  rows: rows.map((cells) => ({ height: 10, cells: cells.map((text) => ({ text: body(text) })) })),
});
const chart = (...lines: string[]) => ({ ...own, kind: "chart", box, lines });
const slide = (...items: object[]) =>
  ({ number: 3, items: items as unknown as Item[] }) as SlideDrawing;
const outline = (notes: string[] = []): SlideOutline =>
  ({ number: 3, title: null, blocks: [], tables: [], charts: [], images: [], notes }) as never;

const placesOf = (at: ReturnType<typeof slideCheckRanges>) =>
  at.marks.map(({ mark: { checkId }, place }) => [checkId, place.where]);
const keysOf = (ranges: ReadonlyMap<string, readonly { check?: { id: string } }[]>) =>
  [...ranges].flatMap(([key, each]) => each.map(({ check }) => [check?.id, key]));

describe("where a deck's check marks its sentences (#4972)", () => {
  // protects=a line that stands twice on a slide has each of its results on its own line; fails_when=both results mark the first line, or one is lost
  test("a line that reads the same twice takes one place each", () => {
    const at = slideCheckRanges(
      outline(),
      slide(shape("Members made 61% of trips."), shape("Members made 61% of trips.")),
      [mark("a", "Members made 61% of trips."), mark("b", "Members made 61% of trips.")],
    );
    const [first, second] = keysOf(at.text);
    expect([first?.[0], second?.[0]]).toEqual(["a", "b"]);
    expect(first?.[1]).not.toBe(second?.[1]);
  });

  // protects=a sentence in the speaker notes that the slide also says keeps its own result, card and place in the notes; fails_when=the notes' result marks the slide's line, which then shows two
  test("a sentence the slide and its notes both say has each result in its own place", () => {
    const berths = "Berth 4 handles 60 ships a year.";
    const fares = "Fares rose 5% in 2024.";
    const title = "Cargo grew 9% in 2023.";
    const own = (id: string, text: string): FileCheckMark => ({
      ...mark(id, text),
      state: "own-view",
      wash: null,
    });
    const at = slideCheckRanges(
      outline([`${berths} ${fares}`, title]),
      slide(shape(title), shape(berths), shape(`${fares} Ferries ran late in winter.`)),
      [
        mark("title", title),
        mark("berths", berths),
        mark("fares", fares),
        own("berths-notes", berths),
        own("fares-notes", fares),
        own("title-notes", title),
      ],
    );
    expect(placesOf(at)).toEqual([
      ["title", "text"],
      ["berths", "text"],
      ["fares", "text"],
      ["berths-notes", "notes"],
      ["fares-notes", "notes"],
      ["title-notes", "notes"],
    ]);
    expect([...at.text.values()].map((each) => each.map(({ check }) => check))).toEqual([
      [{ id: "title", wash: "unsupported", of: title }],
      [{ id: "berths", wash: "unsupported", of: berths }],
      [{ id: "fares", wash: "unsupported", of: `${fares} Ferries ran late in winter.` }],
    ]);
    expect([...at.notes.values()].map((each) => each.map(({ check }) => check?.id))).toEqual([
      ["berths-notes", "fares-notes"],
      ["title-notes"],
    ]);
  });

  // protects=a table row's result is on its row, not on a title with the row's first word; fails_when=the row's mark goes to the text box above
  test("a table's row is marked in the table, and a text line in its box", () => {
    const at = slideCheckRanges(
      outline(),
      slide(shape("Mill Lane"), table(["Station", "Cost"], ["Mill Lane", "48,500"])),
      [mark("line", "Mill Lane"), mark("row", "Mill Lane", "Mill Lane · 48,500")],
    );
    const keys = new Map(keysOf(at.text).map(([id, key]) => [id, key]));
    expect(keys.get("row")).toContain("/");
    expect(keys.get("line")).not.toContain("/");
  });

  // protects=text in a group, in the speaker notes and in a chart each has its result; fails_when=any of them loses its place, or one not found takes another's words
  test("a group, a chart, the speaker notes, and words found nowhere", () => {
    const at = slideCheckRanges(
      outline(["We recommend opening two more."]),
      slide(
        {
          ...own,
          kind: "group",
          box,
          children: [shape("Four stations opened."), chart("Q1: 12,100")],
        },
        chart("Q3: 39,900"),
      ),
      [
        mark("group", "Four stations opened."),
        mark("chart", "Q1: 12,100"),
        mark("notes", "We recommend opening two more."),
      ],
    );
    expect(placesOf(at)).toEqual([
      ["group", "text"],
      ["chart", "chart"],
      ["notes", "notes"],
    ]);
    expect(at.marks[1]?.place.chart).toBe("0.1");
    expect(keysOf(at.notes)).toEqual([["notes", expect.any(String)]]);
    const none = slideCheckRanges(outline(), slide(shape("Another line.")), [
      mark("gone", "Lost."),
    ]);
    expect(placesOf(none)).toEqual([["gone", "slide"]]);
    expect(none.text.size).toBe(0);
  });

  test("a Citation's highlight and a check's wash are drawn together", () => {
    const quote = new Map([["0:0", [{ start: 0, end: 4 }]]]);
    const check = new Map([
      ["0:0", [{ start: 0, end: 9, check: { id: "a", wash: null, of: "Mill Lane" } }]],
    ]);
    expect(withCheckRanges(quote, check)?.get("0:0")).toHaveLength(2);
    expect(withCheckRanges(null, undefined)).toBeNull();
  });
});
