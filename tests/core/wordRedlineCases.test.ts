import { expect, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import { changesOf, decidedCopy, importDrafts, noteOf, shownOf } from "../helpers/redlines";
import {
  NUMBERING,
  note,
  noteMark,
  PNG,
  paragraph as p,
  picture,
  run,
  table,
  tracked,
  type WordFileInput,
  wordFile,
} from "../helpers/word";

const file = (body: string[], more: Partial<WordFileInput> = {}) =>
  wordFile({ numbering: NUMBERING, body: body.join(""), ...more });
const math = (text: string) =>
  `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>${text}</m:t></m:r></m:oMath>`;
const across = (columns: number, text: string) =>
  `<w:tcPr><w:gridSpan w:val="${columns}"/></w:tcPr>${p(text)}`;
const media = (data = PNG) => ({ media: { rId9: { name: "media/image1.png", data } } });
const footnote = (text: string) => ({ footnotes: note("footnote", 1, [text]) });
const bullets = (...items: string[]) => items.map((item) => p(item, { numId: 1 }));

const A = "The Borrower shall deliver audited accounts within ninety days of each year end.";
const B = "The Lender may charge default interest at two per cent above the agreed rate.";
const C = "Either party may terminate this agreement by giving three months written notice.";
const D = "This agreement is governed by the laws of England and Wales in every respect.";
const SIXTY = A.replace("ninety", "sixty");
const LIMITS = [
  ["Metric", "Limit"],
  ["Debt", "3.5"],
  ["Cover", "4.0"],
];

const ratio = (inside: string, on = "each") =>
  p(`${run("The ratio is ")}${inside}${run(` on ${on} test date.`)}`);
const rent = (author: string, from: string, to: string) =>
  p(
    `${run("The rent is ")}${tracked("del", 1, "Ann", from)}${tracked("ins", 2, author, to)}${run(" pounds a month.")}`,
  );

type Shown = "words" | "whole" | "none";

/** What the User changed, both drafts, and how the redline shows it. */
const CASES: [what: string, one: Buffer, two: Buffer, shown: Shown[]][] = [
  ["words", file([p(A), p(B)]), file([p(SIXTY), p(B)]), ["words"]],
  [
    "a number",
    file([p(A), p("Limit is $3,500,000 (3.5%).")]),
    file([p(A), p("Limit is $3,250,000 (3.25%).")]),
    ["words"],
  ],
  [
    "Chinese words",
    file([
      p("借款人应当在每年结束后九十日内提交经审计的财务报表。"),
      p("贷款人可以收取违约利息。"),
    ]),
    file([
      p("借款人应当在每年结束后六十日内提交经审计的财务报表。"),
      p("贷款人可以收取违约利息和费用。"),
    ]),
    ["words", "words"],
  ],
  [
    "words after a line break",
    file([p("<w:r><w:t>Line one</w:t><w:br/><w:t>Line two</w:t></w:r>")]),
    file([p("<w:r><w:t>Line one</w:t><w:br/><w:t>Line three</w:t></w:r>")]),
    ["words"],
  ],
  [
    "a paragraph moved",
    file([p(A), p(B), p(C), p(D)]),
    file([p(B), p(C), p(D), p(A)]),
    ["whole", "whole"],
  ],
  ["a paragraph replaced", file([p(A)]), file([p(D)]), ["words"]],
  ["a paragraph split", file([p(`${A} ${B}`), p(C)]), file([p(A), p(B), p(C)]), ["words", "whole"]],
  [
    "two paragraphs joined",
    file([p(A), p(B), p(C)]),
    file([p(`${A} ${B}`), p(C)]),
    ["words", "whole"],
  ],
  [
    "a list item added",
    file(bullets("One item", "Two item", "Three item")),
    file(bullets("One item", "New here", "Two item", "Three item")),
    ["whole"],
  ],
  [
    "a list item removed",
    file(bullets("One item", "Two item", "Three item")),
    file(bullets("One item", "Three item")),
    ["whole"],
  ],
  ["a list added", file([p(A)]), file([p(A), ...bullets("Alpha", "Beta")]), ["whole"]],
  ["a list removed", file([p(A), ...bullets("Alpha", "Beta")]), file([p(A)]), ["whole"]],
  [
    "an item of a nested list",
    file([
      ...bullets("Top"),
      p("Sub one", { numId: 1, ilvl: 1 }),
      p("Sub two", { numId: 1, ilvl: 1 }),
    ]),
    file([
      ...bullets("Top"),
      p("Sub one", { numId: 1, ilvl: 1 }),
      p("Sub three", { numId: 1, ilvl: 1 }),
    ]),
    ["words"],
  ],
  [
    "bullets to numbers",
    file(bullets("Alpha", "Beta")),
    file([p("Alpha", { numId: 2 }), p("Beta", { numId: 2 })]),
    ["whole"],
  ],
  [
    "a row added",
    file([table(LIMITS)]),
    file([table([...LIMITS.slice(0, 2), ["Leverage", "2.0"], ...LIMITS.slice(2)])]),
    ["whole"],
  ],
  [
    "a row removed",
    file([table(LIMITS)]),
    file([table([...LIMITS.slice(0, 1), ...LIMITS.slice(2)])]),
    ["whole"],
  ],
  [
    "a cell's words",
    file([table(LIMITS)]),
    file([table([...LIMITS.slice(0, 2), ["Cover", "4.5"]])]),
    ["words"],
  ],
  [
    "a column added",
    file([table(LIMITS)]),
    file([table(LIMITS.map(([metric, limit]) => [metric ?? "", "yearly", limit ?? ""]))]),
    ["whole"],
  ],
  [
    "a column removed",
    file([table(LIMITS.map(([metric, limit]) => [metric ?? "", "yearly", limit ?? ""]))]),
    file([table(LIMITS)]),
    ["whole"],
  ],
  [
    "cells merged",
    file([table([...LIMITS, ["Total", "x"]])]),
    file([table([...LIMITS, [across(2, "Total")]], 2)]),
    ["whole"],
  ],
  [
    "a cell split",
    file([table([...LIMITS, [across(2, "Total")]], 2)]),
    file([table([...LIMITS, ["Total", "x"]])]),
    ["whole"],
  ],
  ["a table added", file([p(A)]), file([p(A), table(LIMITS)]), ["whole"]],
  ["a table removed", file([p(A), table(LIMITS), p(B)]), file([p(A), p(B)]), ["whole"]],
  [
    "a picture replaced",
    file([p(A), p(picture("rId9", "Old chart")), p(B)], media()),
    file(
      [p(A), p(picture("rId9", "New chart")), p(B)],
      media(Buffer.concat([PNG, Buffer.from([0])])),
    ),
    ["whole"],
  ],
  [
    "a picture removed",
    file([p(A), p(picture("rId9", "Old chart")), p(B)], media()),
    file([p(A), p(B)]),
    ["whole"],
  ],
  [
    "a picture added",
    file([p(A), p(B)]),
    file([p(A), p(picture("rId9", "New chart")), p(B)], media()),
    ["whole"],
  ],
  [
    "a footnote's text",
    file([p(run(A) + noteMark("footnote", 1))], footnote("See the 2024 schedule.")),
    file([p(run(A) + noteMark("footnote", 1))], footnote("See the 2025 schedule.")),
    ["whole"],
  ],
  [
    "words before a footnote",
    file([p(run(A) + noteMark("footnote", 1))], footnote("See the 2024 schedule.")),
    file([p(run(SIXTY) + noteMark("footnote", 1))], footnote("See the 2024 schedule.")),
    ["words"],
  ],
  [
    "a footnote added",
    file([p(A)]),
    file([p(run(A) + noteMark("footnote", 1))], footnote("See the 2024 schedule.")),
    ["whole"],
  ],
  [
    "words after an equation",
    file([ratio(math("a+b"))]),
    file([ratio(math("a+b"), "every")]),
    ["words"],
  ],
  ["an equation", file([ratio(math("a+b"))]), file([ratio(math("a-b"))]), ["whole"]],
  [
    "a paragraph to a heading",
    file([p("Fees"), p(A)]),
    file([p("Fees", { style: "Heading1" }), p(A)]),
    ["whole"],
  ],
  ["bold", file([p(run(A))]), file([p(run(A, { b: true }))]), ["whole"]],
  [
    "words in both drafts' own tracked changes",
    file([rent("Ann", "ten", "twenty"), p(B)]),
    file([rent("Bob", "twenty", "thirty"), p(B)]),
    ["words"],
  ],
];

test.each(CASES)(
  "%s: accept all is draft 2, reject all draft 1",
  async (_what, one, two, kinds) => {
    const core = startCore(await createTempDataFolder());
    const drafts = await importDrafts(core, one, two);
    const { mind } = await core.compareWordVersions(drafts.document.id);
    const redline = await noteOf(core, mind.id);
    expect(shownOf(decidedCopy(redline, "accept"))).toEqual(shownOf(drafts.second));
    expect(shownOf(decidedCopy(redline, "reject"))).toEqual(shownOf(drafts.first));
    expect([...changesOf(redline).values()]).toEqual(kinds);
    core.close();
  },
);
