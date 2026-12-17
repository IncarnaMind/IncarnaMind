import { expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import { createElement } from "../../src/core/answers/blocks";
import { figuresInMind } from "../../src/core/answers/checks/figureOccurrences";
import {
  everySentence,
  markSentence,
  textOf,
  wordsOf,
} from "../../src/core/answers/checks/sentences";
import { type AnswerDocuments, createCitationSession } from "../../src/core/answers/citations";
import { figureCitations } from "../../src/core/answers/citedVersions";
import type {
  Citation,
  ClaimCheckAttributes,
  ClaimJudgment,
  FigureCheckAttributes,
  FigureCheckResult,
  FigureFinding,
  FigureInput,
} from "../../src/core/api";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { figureScheduleBook } from "../../src/core/exports/figureScheduleBook";
import { augmentFigureFooting, figureSchedule } from "../../src/core/figureSchedule";
import type { NodeJSON } from "../../src/shared/blockJson";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { partWithResult, resultFromParts } from "../../src/shared/claimParts";
import { aggregateFigureResults } from "../../src/shared/figureChecks";
import { childrenOf, lineShows, rowOpens } from "../../src/shared/figureSchedule";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { addSignOff, figureSignOffBasis } from "../../src/shared/signOffs";
import { NO_SOURCE_DOCUMENTS } from "../helpers/documents";

const paragraph = (id: string, text: string, attrs: Record<string, string> = {}): NodeJSON => ({
  type: "paragraph",
  attrs: { id, ...attrs },
  content: [{ type: "text", text }],
});
function note(...nodes: NodeJSON[]) {
  const doc = new Y.Doc();
  onTestFinished(() => doc.destroy());
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  blocks.push(nodes.map(createElement));
  return blocks;
}
const project = (blocks: Y.XmlFragment) => figureSchedule(scheduleInput(blocks));
function basis(text: string): ClaimCheckAttributes {
  return {
    id: "check",
    request: "request",
    action: "check-against-documents",
    state: "supported",
    reason: null,
    detail: null,
    providerId: "provider",
    modelId: "model",
    text,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: true },
    versions: [],
    excluded: [],
    checkedAt: "2026-10-27T00:00:00.000Z",
  };
}
const finding = (occurrence: ReturnType<typeof figuresInMind>[number]): FigureFinding => ({
  ...occurrence,
  sourceInput: null,
  source: null,
  roundedFrom: null,
  difference: null,
  footing: [],
});

test("the empty schedule is a read-only projection of the supplied Note basis", () => {
  const blocks = note();
  const before = Y.encodeStateAsUpdate(blocks.doc ?? new Y.Doc());
  expect(project(blocks)).toMatchObject({
    mindId: "note",
    basis: "exact-basis",
    rows: [],
    counts: { total: 0, supported: 0, needsLook: 0, notChecked: 0, checking: 0, kept: 0 },
  });
  expect(Y.encodeStateAsUpdate(blocks.doc ?? new Y.Doc())).toEqual(before);
});

test("a selected child Keep cannot leak the parent's verdict to a missing equal occurrence", () => {
  const blocks = note(paragraph("p", "Revenue £20 and costs £20."));
  const occurrences = figuresInMind(blocks);
  const block = blocks.get(0);
  const first = occurrences[0];
  if (!(block instanceof Y.XmlElement) || !first) throw new Error("Missing fixture");
  const parent = basis(textOf(block));
  const child: FigureCheckAttributes = { ...parent, ...finding(first), kept: true };
  markSentence(block, 0, textOf(block).length, { ...parent, figures: [child], remainder: null });
  expect(project(blocks).rows.map((row) => row.shown.state)).toEqual(["kept", "not-checked"]);
});

test.each(["supported", "unsupported", "contradicted"] as const)(
  "a figure with no result of its own shows its sentence's %s check",
  (state) => {
    const blocks = note(paragraph("p", "Revenue £20."));
    const block = blocks.get(0);
    if (!(block instanceof Y.XmlElement)) throw new Error("Missing fixture");
    markSentence(block, 0, textOf(block).length, { ...basis(textOf(block)), state });
    expect(project(blocks).rows[0]?.shown.state).toBe(state);
  },
);

test.each(["checking", "kept", "stale"] as const)(
  "a legacy owner's truthful %s state still projects",
  (state) => {
    const blocks = note(paragraph("p", "Revenue £20."));
    const block = blocks.get(0);
    if (!(block instanceof Y.XmlElement)) throw new Error("Missing fixture");
    markSentence(block, 0, textOf(block).length, {
      ...basis(state === "stale" ? "Other words £20." : textOf(block)),
      ...(state === "checking" && { state: "checking" }),
      ...(state === "kept" && { kept: true }),
    });
    expect(project(blocks).rows[0]?.shown.state).toBe(state === "stale" ? "needs-recheck" : state);
  },
);

test("the schedule exposes only its DTO rather than duplicating raw Check verdict fields", () => {
  const blocks = note(paragraph("p", "Revenue £20."));
  const block = blocks.get(0);
  const occurrence = figuresInMind(blocks)[0];
  if (!(block instanceof Y.XmlElement) || !occurrence) throw new Error("Missing fixture");
  const parent = basis(textOf(block));
  markSentence(block, 0, textOf(block).length, {
    ...parent,
    figures: [{ ...parent, ...finding(occurrence) }],
    remainder: null,
  });
  expect(project(blocks).rows[0]).not.toHaveProperty("state");
  expect(project(blocks).rows[0]).not.toHaveProperty("evidence");
});

test("ordinary per-figure and atom-owned Check sources join the same retention closure", () => {
  const blocks = note(paragraph("p", "Revenue £20."));
  const block = blocks.get(0);
  const occurrence = figuresInMind(blocks)[0];
  if (!(block instanceof Y.XmlElement) || !occurrence) throw new Error("Missing fixture");
  const source = {
    passageId: "source-p",
    documentId: "source",
    documentName: "Accounts",
    contentHash: "v1",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page" as const, from: 1, to: 1 },
    quote: "Revenue £20",
    check: "not-found" as const,
    checkReason: "quote-not-on-pages" as const,
  };
  const parent = basis(textOf(block));
  markSentence(block, 0, textOf(block).length, {
    ...parent,
    figures: [{ ...parent, ...finding(occurrence), source }],
    remainder: null,
  });
  expect(figureCitations(blocks) ?? []).toContainEqual(source);
});

test("malformed per-figure inventories throw before replacing retained sources", () => {
  const blocks = note(paragraph("p", "Revenue £20."));
  const block = blocks.get(0);
  if (!(block instanceof Y.XmlElement)) throw new Error("Missing fixture");
  const text = block.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
  text.format(0, text.length, {
    claimCheck: { ...basis(text.toString()), figures: [{ id: "broken" }] },
  });
  expect(() => figureCitations(blocks)).toThrow(/check/i);
});

const cell = (
  id: string,
  text: string,
  header = false,
  attrs: Record<string, string> = {},
): NodeJSON => ({
  type: header ? "tableHeader" : "tableCell",
  content: [paragraph(id, text, attrs)],
});
const row = (...content: NodeJSON[]): NodeJSON => ({ type: "tableRow", content });
const table = (...content: NodeJSON[]): NodeJSON => ({
  type: "table",
  attrs: { id: "table" },
  content,
});

test("a corner total preserves both axes when only one does not add up", () => {
  const blocks = note(
    table(
      row(
        cell("h0", "Item", true),
        cell("h1", "A", true),
        cell("h2", "B", true),
        cell("h3", "Total", true),
      ),
      row(cell("l1", "Revenue"), cell("a1", "10"), cell("b1", "20"), cell("t1", "30")),
      row(cell("l2", "Costs"), cell("a2", "5"), cell("b2", "7"), cell("t2", "12")),
      row(cell("l3", "Total"), cell("a3", "15"), cell("b3", "28"), cell("t3", "43")),
    ),
  );
  const corner = project(blocks).rows.find(
    (figure) => figure.locator.kind === "text" && figure.locator.from.blockId === "t3",
  );
  expect(corner?.footing.map((axis) => [axis.axis, axis.sum, axis.agrees])).toEqual([
    ["row", 42, false],
    ["column", 43, true],
  ]);
  expect(corner?.shown.state).toBe("unsupported");
  expect(corner?.reason).toBe("doesnt-add-up");
});

test("explicit Treat as total and Not a total override literal row labels", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "Amount", true)),
      row(cell("l1", "Revenue"), cell("a1", "10")),
      { ...row(cell("l2", "Total"), cell("a2", "20")), attrs: { figureRowRole: "detail" } },
      { ...row(cell("l3", "Net"), cell("a3", "30")), attrs: { figureRowRole: "total" } },
    ),
  );
  const rows = project(blocks).rows;
  expect(rows[1]?.footing).toEqual([]);
  expect(rows[2]?.footing).toMatchObject([{ axis: "row", sum: 30, agrees: true }]);
});

test("an unavailable nonblank numeric cell is unknown while a blank row contributes nothing", () => {
  const blocks = note(
    table(
      row(cell("h0", "项目", true), cell("h1", "金额", true)),
      row(cell("l1", "收入"), cell("a1", "10")),
      row(cell("empty0", ""), cell("empty1", "")),
      row(cell("l2", "支出"), cell("a2", "N/A")),
      row(cell("l3", "合计"), cell("a3", "10")),
    ),
  );
  expect(project(blocks).rows.at(-1)?.footing).toMatchObject([
    { axis: "row", agrees: null, inability: "missing-figure" },
  ]);
});

/** A sheet's rows as a source Passage; `stored` gives a cell's number where it isn't the one shown. */
function sourceTable(lines: string[], stored: Readonly<Record<string, number>> = {}) {
  const text = lines.join("\n");
  const documents: AnswerDocuments = {
    searchableCount: () => 1,
    async search() {
      throw new Error("Source footing must not search or ask a model");
    },
    citationSource: (id) =>
      id === "passage"
        ? {
            passageId: id,
            documentId: "accounts",
            documentName: "Accounts",
            contentHash: "v1",
            documentKind: "xlsx",
            documentDeleted: false,
            notCited: false,
            citedBy: null,
            yourNoteAt: null,
            text,
            pageFrom: 1,
            pageTo: 1,
          }
        : null,
    pageTexts: () => [
      {
        kind: "rows",
        page: 1,
        text,
        label: {
          sheet: "Accounts",
          from: 1,
          to: lines.length,
          rows: lines.map((_, index) => index + 1),
          column: 0,
          values: stored,
        },
      },
    ],
    documentDate: () => null,
  };
  const citations = createCitationSession(documents, { onRecord: () => undefined });
  const passage = documents.citationSource("passage");
  if (!passage) throw new Error("Missing source Passage");
  citations.show([{ ...passage, seq: 0, position: 0, windowFrom: 0, windowTo: 0 }]);
  // A source input as a check recorded one before #3081: the cell's number with its Citation.
  const input = (row: number, position = 1): FigureInput => {
    const quote = lines[row - 1] ?? "";
    const cells = quote.split("\t");
    const numbered = cells.flatMap((cell, column) => (/^\d/.test(cell) ? [column] : []));
    const column = numbered[position - 1];
    const chars = column === undefined ? undefined : cells[column];
    if (column === undefined || chars === undefined)
      throw new Error(`No number ${position} in row ${row}`);
    const quoted = citations.quotes.quote({
      passage: "passage",
      location: `Accounts, row ${row}`,
      quote,
      pageFrom: null,
      pageTo: null,
    });
    if ("problem" in quoted) throw new Error(quoted.problem);
    const ref = `${String.fromCharCode(65 + column)}${row}`;
    return {
      name: "source",
      label: cells[0] ?? "",
      citation: { ...quoted.citation, ...quoted.check() },
      number: {
        chars,
        at: cells.slice(0, column).join("\t").length + 1,
        value: stored[ref] ?? Number(chars),
        scale: 1,
        scaleWord: null,
        unit: { kind: "plain" },
        decimals: 0,
        approximate: false,
        reading: null,
      },
      cell: { sheet: "Accounts", ref, stored: stored[ref] ?? null },
      unitStatement: null,
    };
  };
  return { documents, input };
}

test("a matching source total names an omitted source row only from a checked exact cell", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "Amount", true)),
      row(cell("l1", "A"), cell("a1", "10")),
      row(cell("l2", "B"), cell("a2", "20")),
      row(cell("lt", "Total"), cell("at", "35")),
    ),
  );
  const source = sourceTable(["Item\tAmount", "A\t10", "B\t20", "C\t5", "Total\t35"]);
  const results = figuresInMind(blocks).map((occurrence, index): FigureCheckResult => {
    const input = source.input(index === 2 ? 5 : index + 2);
    return {
      ...finding(occurrence),
      sourceInput: input,
      result: {
        verdict: "supported",
        evidence: input.citation,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [{ documentId: "accounts", contentHash: "v1" }],
        excluded: [],
      },
    };
  });
  const result = augmentFigureFooting(
    blocks,
    { ...aggregateFigureResults(results, null), figures: results, remainder: null },
    source.documents,
  );
  const total = result.figures?.at(-1);
  expect(total?.result.verdict).toBe("supported");
  expect(total?.footing).toMatchObject([{ axis: "row", sum: 30, agrees: false }]);
  expect(total?.sourceFooting).toMatchObject([
    {
      axis: "row",
      componentIds: results.slice(0, 2).map((row) => row.id),
      sum: 35,
      agrees: true,
      inputs: [
        { label: "C", number: { value: 5 }, cell: { ref: "B4" }, citation: { check: "found" } },
      ],
    },
  ]);
  expect(result.verdict).toBe("unsupported");
  const owned = augmentFigureFooting(
    blocks,
    resultFromParts([
      partWithResult(
        { kind: "fact", span: { start: 0, end: 2 } },
        { ...aggregateFigureResults(results, null), figures: results, remainder: null },
      ),
    ]),
    source.documents,
  );
  expect(owned.verdict).toBe("unsupported");
  expect(owned.parts?.[0]?.figures?.at(-1)?.footing).toEqual(total?.footing);
  expect(owned.parts?.[0]?.figures?.at(-1)?.sourceFooting).toEqual(total?.sourceFooting);
  expect(resultFromParts(owned.parts ?? [])).toEqual(owned);
});

test("a source row whose cell stores more than it shows still foots the source total", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "Amount", true)),
      row(cell("l1", "A"), cell("a1", "10")),
      row(cell("l2", "B"), cell("a2", "20")),
      row(cell("lt", "Total"), cell("at", "35")),
    ),
  );
  const source = sourceTable(["Item\tAmount", "A\t10", "B\t20", "C\t5", "Total\t35"], {
    B2: 10.4,
    B4: 4.6,
  });
  const results = figuresInMind(blocks).map((occurrence, index): FigureCheckResult => {
    const input = source.input(index === 2 ? 5 : index + 2);
    return {
      ...finding(occurrence),
      sourceInput: input,
      result: {
        verdict: "supported",
        evidence: input.citation,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [{ documentId: "accounts", contentHash: "v1" }],
        excluded: [],
      },
    };
  });
  const result = augmentFigureFooting(
    blocks,
    { ...aggregateFigureResults(results, null), figures: results, remainder: null },
    source.documents,
  );
  expect(result.figures?.at(-1)?.sourceFooting).toMatchObject([
    {
      axis: "row",
      sum: 35,
      agrees: true,
      inputs: [{ label: "C", number: { value: 4.6 }, cell: { ref: "B4", stored: 4.6 } }],
    },
  ]);
});

test("the writer's own view beside its figures leaves the sentence its figures' result, a total that doesn't add up included", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "Amount", true)),
      row(cell("l1", "A"), cell("a1", "10")),
      row(cell("l2", "B"), cell("a2", "20")),
      row(cell("lt", "Total"), cell("at", "35")),
    ),
  );
  const source = sourceTable(["Item\tAmount", "A\t10", "B\t20", "C\t5", "Total\t35"]);
  const results = figuresInMind(blocks).map((occurrence, index): FigureCheckResult => {
    const input = source.input(index === 2 ? 5 : index + 2);
    return {
      ...finding(occurrence),
      sourceInput: input,
      result: {
        verdict: "supported",
        evidence: input.citation,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [{ documentId: "accounts", contentHash: "v1" }],
        excluded: [],
      },
    };
  });
  const view: ClaimJudgment = {
    verdict: "unsupported",
    evidence: null,
    says: null,
    unsupported: {
      reason: "The accounts say nothing of what to do.",
      covered: null,
      uncovered: null,
      word: "own-view",
    },
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    versions: [{ documentId: "accounts", contentHash: "v1" }],
    excluded: [],
  };
  const aggregate = aggregateFigureResults(results, view);
  expect(aggregate).toMatchObject({ verdict: "supported", unsupported: null });
  const owned = augmentFigureFooting(
    blocks,
    resultFromParts([
      partWithResult(
        { kind: "fact", span: { start: 0, end: 2 } },
        { ...aggregate, figures: results, remainder: view },
      ),
    ]),
    source.documents,
  );
  expect(owned.parts?.[0]?.figures?.at(-1)?.footing).toMatchObject([{ sum: 30, agrees: false }]);
  expect(owned).toMatchObject({ verdict: "unsupported", unsupported: { reason: null } });
  expect(owned.remainder).toMatchObject({ unsupported: { word: "own-view" } });
});

test("a sentence's record cites and the versions they read stay through the footing", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "Amount", true)),
      row(cell("l1", "A"), cell("a1", "10")),
      row(cell("lt", "Total"), cell("at", "10")),
    ),
  );
  const source = sourceTable(["Item\tAmount", "A\t10", "Total\t10"]);
  const results = figuresInMind(blocks).map((occurrence, index): FigureCheckResult => {
    const input = source.input(index + 2);
    return {
      ...finding(occurrence),
      sourceInput: input,
      result: {
        verdict: "supported",
        evidence: input.citation,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [{ documentId: "accounts", contentHash: "v1" }],
        excluded: [],
      },
    };
  });
  const aggregate = aggregateFigureResults(results, null);
  const recordCites = [
    {
      raw: "Ex. 7 at 3",
      outcome: "not-found" as const,
      documentId: "exhibit",
      contentHash: "e1",
    },
  ];
  const result = augmentFigureFooting(
    blocks,
    {
      ...aggregate,
      versions: [...aggregate.versions, { documentId: "exhibit", contentHash: "e1" }],
      recordCites,
      figures: results,
      remainder: null,
    },
    source.documents,
  );
  expect(result.recordCites).toEqual(recordCites);
  expect(result.versions).toEqual(
    expect.arrayContaining([
      { documentId: "accounts", contentHash: "v1" },
      { documentId: "exhibit", contentHash: "e1" },
    ]),
  );
});

function findBlock(blocks: Y.XmlFragment | Y.XmlElement, id: string): Y.XmlElement {
  const pending = [...blocks.toArray()];
  while (pending.length > 0) {
    const element = pending.shift();
    if (!(element instanceof Y.XmlElement)) continue;
    if (element.getAttribute("id") === id) return element;
    pending.push(...element.toArray());
  }
  throw new Error(`No fixture block ${id}`);
}

function markOccurrence(
  blocks: Y.XmlFragment,
  occurrence: ReturnType<typeof figuresInMind>[number],
  overrides: Partial<FigureCheckAttributes> = {},
) {
  if (occurrence.locator.kind !== "text") throw new Error("Not a text occurrence");
  const element = findBlock(blocks, occurrence.locator.from.blockId);
  const parent = { ...basis(wordsOf(element)), id: `check-${String(element.getAttribute("id"))}` };
  const child = { ...parent, ...finding(occurrence), ...overrides };
  markSentence(element, 0, textOf(element).length, {
    ...parent,
    request: child.request,
    state: child.state,
    figures: [child],
    remainder: null,
  });
  return child;
}

function checkedResult(
  occurrence: ReturnType<typeof figuresInMind>[number],
  input: ReturnType<ReturnType<typeof sourceTable>["input"]>,
): FigureCheckResult {
  return {
    ...finding(occurrence),
    sourceInput: input,
    result: {
      verdict: "supported",
      evidence: input.citation,
      says: null,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      versions: [{ documentId: "accounts", contentHash: "v1" }],
      excluded: [],
    },
  };
}

const joinedResult = (figures: FigureCheckResult[]) => ({
  ...aggregateFigureResults(figures, null),
  figures,
  remainder: null,
});

test.each([false, true])("a changed header does not reuse a resolved scale (kept=%s)", (kept) => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "£m", true)),
      row(cell("l1", "Revenue"), cell("a1", "10")),
    ),
  );
  const occurrence = figuresInMind(blocks)[0];
  if (!occurrence) throw new Error("No fixture figure");
  const selected = occurrence.reading.ambiguous
    .flatMap((ambiguity) => ambiguity.readings)
    .find((reading) => reading.scale === 1_000_000);
  if (!selected) throw new Error("No offered scale reading");
  markOccurrence(blocks, occurrence, {
    reading: { ...occurrence.reading, ...selected, ambiguous: [] },
    ...(kept && { kept: true }),
  });
  expect(project(blocks).rows[0]?.reading.scale).toBe(1_000_000);
  const header = findBlock(blocks, "h1").get(0);
  if (!(header instanceof Y.XmlText)) throw new Error("No fixture header text");
  header.delete(0, header.length);
  header.insert(0, "£ thousand");
  const current = figuresInMind(blocks)[0];
  const projected = project(blocks).rows[0];
  expect(projected?.context).toBe(current?.context);
  expect(projected?.reading.ambiguous.length).toBeGreaterThan(0);
  expect(projected?.shown.state).toBe(kept ? "kept" : "needs-recheck");
});

test("progress counts raw targets even when a checking total already needs a look", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "Amount", true)),
      row(cell("l1", "A"), cell("a1", "10")),
      row(cell("l2", "B"), cell("a2", "20")),
      row(cell("lt", "Total"), cell("at", "40")),
    ),
    paragraph("outside", "Other £99."),
  );
  const occurrences = figuresInMind(blocks);
  for (const occurrence of occurrences.slice(0, 3))
    markOccurrence(blocks, occurrence, {
      state:
        occurrence.locator.kind === "text" && occurrence.locator.from.blockId === "at"
          ? "checking"
          : "supported",
      request: "active",
    });
  const schedule = project(blocks);
  expect(schedule.rows[2]?.shown.state).toBe("unsupported");
  expect(schedule.progress).toEqual({ done: 2, total: 3 });
  expect(schedule.counts.checking).toBe(0);
});

test("a selected-only run excludes the unselected child's earlier request from progress", () => {
  const blocks = note(paragraph("p", "Revenue £20 and costs £20."));
  const element = findBlock(blocks, "p");
  const parent = basis(textOf(element));
  const children = figuresInMind(blocks).map(
    (occurrence, index): FigureCheckAttributes => ({
      ...parent,
      ...finding(occurrence),
      state: index === 0 ? "checking" : "supported",
      request: index === 0 ? "active" : "earlier",
      ...(index === 1 && { kept: true }),
    }),
  );
  markSentence(element, 0, textOf(element).length, {
    ...parent,
    request: "active",
    figures: children,
    remainder: null,
  });
  expect(project(blocks).progress).toEqual({ done: 0, total: 1 });
});

test("horizontal source proof uses actual source columns rather than matching equal values", () => {
  const blocks = note(
    table(
      row(
        cell("h0", "Item", true),
        cell("h1", "A", true),
        cell("h2", "B", true),
        cell("ht", "Total", true),
      ),
      row(cell("l1", "Revenue"), cell("a1", "10"), cell("b1", "20"), cell("t1", "40")),
    ),
  );
  const source = sourceTable(["Item\tA\tB\tC\tTotal", "Revenue\t10\t20\t10\t40"]);
  const results = figuresInMind(blocks).map((occurrence, index) =>
    checkedResult(occurrence, source.input(2, index === 2 ? 4 : index + 1)),
  );
  const result = augmentFigureFooting(blocks, joinedResult(results), source.documents);
  expect(result.figures?.at(-1)?.sourceFooting).toMatchObject([
    {
      axis: "column",
      sum: 40,
      agrees: true,
      inputs: [{ label: "C", number: { value: 10 }, cell: { ref: "D2" } }],
    },
  ]);
});

test("a source's own inconsistent sum is proved rather than inferred from a residual", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "Amount", true)),
      row(cell("l1", "A"), cell("a1", "10")),
      row(cell("l2", "B"), cell("a2", "20")),
      row(cell("lt", "Total"), cell("at", "35")),
    ),
  );
  const source = sourceTable(["Item\tAmount", "A\t10", "B\t20", "C\t4", "Total\t35"]);
  const results = figuresInMind(blocks).map((occurrence, index) =>
    checkedResult(occurrence, source.input(index === 2 ? 5 : index + 2)),
  );
  expect(
    augmentFigureFooting(blocks, joinedResult(results), source.documents).figures?.at(-1)
      ?.sourceFooting,
  ).toMatchObject([
    { sum: 34, agrees: false, inputs: [{ number: { value: 4 }, cell: { ref: "B4" } }] },
  ]);
});

test.each(["unrelated-version", "unread-row", "over-limit"] as const)(
  "%s source evidence never produces an invented omission",
  (problem) => {
    const extra =
      problem === "over-limit"
        ? Array.from({ length: 31 }, (_, index) => `C${index}\t1`)
        : [`C\t${problem === "unread-row" ? "N/A" : "5"}`];
    const total = problem === "over-limit" ? "61" : "35";
    const blocks = note(
      table(
        row(cell("h0", "Item", true), cell("h1", "Amount", true)),
        row(cell("l1", "A"), cell("a1", "10")),
        row(cell("l2", "B"), cell("a2", "20")),
        row(cell("lt", "Total"), cell("at", total)),
      ),
    );
    const lines = ["Item\tAmount", "A\t10", "B\t20", ...extra, `Total\t${total}`];
    const source = sourceTable(lines);
    const results = figuresInMind(blocks).map((occurrence, index) => {
      const read = source.input(index === 2 ? lines.length : index + 2);
      const input =
        problem === "unrelated-version" && index === 0
          ? { ...read, citation: { ...read.citation, contentHash: "another-version" } }
          : read;
      return checkedResult(occurrence, input);
    });
    expect(
      augmentFigureFooting(blocks, joinedResult(results), source.documents).figures?.at(-1)
        ?.sourceFooting,
    ).toEqual([]);
  },
);

test("atom-owned Check closure retains source, unit and supplemental references", () => {
  const source = sourceTable(["Item\tAmount", "A\t10"]);
  const input = source.input(2);
  const figure = calculatedFigureNode(
    {
      label: "A",
      formula: "source",
      inputs: [input],
      value: 10,
      unit: { kind: "plain" },
      approximate: false,
      shown: "10",
      show: { language: "en", as: "number", decimals: 0, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    },
    "atom",
    null,
  );
  const blocks = note({ type: "paragraph", attrs: { id: "p" }, content: [figure] });
  const occurrence = figuresInMind(blocks)[0];
  if (!occurrence) throw new Error("No atom occurrence");
  const unit = { ...input.citation, documentId: "unit", contentHash: "unit-v1" };
  const omitted = {
    ...input,
    citation: { ...input.citation, documentId: "omitted", contentHash: "omitted-v1" },
  };
  const attempted = {
    ...input.citation,
    documentId: "attempted",
    contentHash: "attempted-v1",
    check: "not-found" as const,
    checkReason: "quote-not-on-pages" as const,
  };
  markOccurrence(blocks, occurrence, {
    source: attempted,
    sourceInput: {
      ...input,
      unitStatement: { citation: unit, scale: 1, scaleWord: null, currency: null },
    },
    footing: [
      {
        id: occurrence.id,
        axis: "row",
        role: "total",
        componentIds: [],
        excludedIds: [],
        sum: 0,
        difference: -10,
        agrees: false,
      },
    ],
    sourceFooting: [{ axis: "row", componentIds: [], inputs: [omitted], sum: 10, agrees: true }],
  });
  const atom = findBlock(blocks, "p").get(0);
  expect(atom instanceof Y.XmlElement && atom.getAttribute("claimCheck")).toBeTruthy();
  expect(new Set((figureCitations(blocks) ?? []).map((citation) => citation.documentId))).toEqual(
    new Set(["accounts", "unit", "omitted", "attempted"]),
  );
  expect(project(blocks).rows[0]?.locator).toMatchObject({
    from: { offset: 0 },
    to: { offset: 1 },
  });
});

test("concurrent visible copies of one Check id retain both source closures", () => {
  const blocks = note(paragraph("p1", "Revenue £20."), paragraph("p2", "Costs £30."));
  const source = sourceTable(["Item\tAmount", "A\t20", "B\t30"]);
  for (const [index, occurrence] of figuresInMind(blocks).entries()) {
    if (occurrence.locator.kind !== "text") throw new Error("No text figure");
    const element = findBlock(blocks, occurrence.locator.from.blockId);
    const parent = basis(textOf(element));
    const input = source.input(index + 2);
    markSentence(element, 0, textOf(element).length, {
      ...parent,
      figures: [
        {
          ...parent,
          ...finding(occurrence),
          sourceInput: { ...input, citation: { ...input.citation, documentId: `source-${index}` } },
        },
      ],
      remainder: null,
    });
  }
  expect(new Set((figureCitations(blocks) ?? []).map((citation) => citation.documentId))).toEqual(
    new Set(["source-0", "source-1"]),
  );
});

test("an Analysis table whose run is gone is a typed table: what the Note's other figures rest on is still kept (#2378)", () => {
  const unkept: NodeJSON = {
    ...table(
      row(cell("h0", "Region", true), cell("h1", "Amount", true)),
      row(cell("l1", "North"), cell("a1", "9,450")),
    ),
    attrs: { id: "table", analysisTable: { id: "gone", table: { result: "totals" } } },
  };
  const blocks = note(paragraph("p1", "Revenue £20."), unkept);
  const source = sourceTable(["Item\tAmount", "A\t20"]);
  const [occurrence] = figuresInMind(blocks);
  if (occurrence?.locator.kind !== "text") throw new Error("No text figure");
  const element = findBlock(blocks, occurrence.locator.from.blockId);
  const parent = basis(textOf(element));
  markSentence(element, 0, textOf(element).length, {
    ...parent,
    figures: [{ ...parent, ...finding(occurrence), sourceInput: source.input(2) }],
    remainder: null,
  });
  expect(figureCitations(blocks)).not.toBeNull();
  expect((figureCitations(blocks) ?? []).length).toBeGreaterThan(0);
});

test("the existing Citation session checks quotes with only its read port and refuses search", async () => {
  const source = sourceTable(["Item\tAmount", "A\t10"]);
  const { citationSource, pageTexts, documentDate } = source.documents;
  const session = createCitationSession(
    { citationSource, pageTexts, documentDate },
    { onRecord: () => undefined },
  );
  const passage = citationSource("passage");
  if (!passage) throw new Error("No source Passage");
  session.show([{ ...passage, seq: 0, position: 0, windowFrom: 0, windowTo: 0 }]);
  const quote = session.quotes.quote(
    {
      passage: "P1",
      location: "Accounts, row 2",
      quote: "A\t10",
    },
    { structured: true },
  );
  expect("check" in quote && quote.check().check).toBe("found");
  expect(() => session.tools.documentCount).toThrow(/unavailable/);
  expect(() => session.find("A")).toThrow(/unavailable/);
  await expect(session.tools.searchDocuments("A")).rejects.toThrow(/unavailable/);
  await expect(session.tools.searchDocuments("A")).rejects.toThrow(/unavailable/);
});

test("whole-parent Keep applies to every stored child until a selected recheck reopens it", () => {
  const blocks = note(paragraph("p", "Revenue £20 and costs £30."));
  const element = findBlock(blocks, "p");
  const parent = basis(textOf(element));
  const figures = figuresInMind(blocks).map(
    (occurrence, index): FigureCheckAttributes => ({
      ...parent,
      ...finding(occurrence),
      state: index === 1 ? "contradicted" : "supported",
    }),
  );
  markSentence(element, 0, textOf(element).length, {
    ...parent,
    kept: true,
    figures,
    remainder: null,
  });
  expect(project(blocks).rows.map((row) => row.shown.state)).toEqual(["kept", "kept"]);
});

test("an inserted cell inherits the explicit column role from its visual column", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "A", true), cell("h2", "B", true), {
        ...cell("ht", "Net", true),
        attrs: { figureColumnRole: "total" },
      }),
      row(cell("l1", "Revenue"), cell("a1", "10"), cell("b1", "20"), cell("t1", "30")),
    ),
  );
  expect(project(blocks).rows.at(-1)?.footing).toMatchObject([
    { axis: "column", sum: 30, agrees: true },
  ]);
});

test("the schedule includes compact used Analysis closure once and isolates a corrupt run", async () => {
  const { installFigureRuns } = await import("../../src/shared/figureRuns");
  const source = sourceTable(["Item\tAmount", "A\t10", "B\t20"]);
  const input = source.input(2);
  const atom = (id: string, value: number) =>
    calculatedFigureNode(
      {
        label: id,
        formula: "",
        inputs: [],
        value,
        unit: { kind: "plain" },
        approximate: false,
        shown: String(value),
        show: { language: "en", as: "number", decimals: 0, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
        analysis: { analysis: 1, result: "total" },
      },
      `figure-${id}`,
      id,
    );
  const blocks = note(
    { type: "paragraph", attrs: { id: "a" }, content: [atom("run-a", 10)] },
    { type: "paragraph", attrs: { id: "b" }, content: [atom("run-b", 20)] },
  );
  const doc = blocks.doc;
  if (!doc) throw new Error("No Note document");
  installFigureRuns(
    doc,
    [10, 20].map((value) => ({
      id: value === 10 ? "run-a" : "run-b",
      title: "Revenue",
      language: "python",
      code: "result('total', inputs['sales'].sum())",
      inputs: [
        {
          kind: "range",
          name: "sales",
          citation: input.citation,
          range: "A1:B3",
          rows: 2,
          columns: 2,
          rowCount: 2,
          cut: false,
          sha256: "range",
        },
      ],
      versions: null,
      codeSha256: "code",
      ranAt: "2026-10-27T00:00:00.000Z",
      values: [
        // Worked out again when it ran: only the core's own record shows it checked (#2378).
        {
          kind: "figure",
          name: "total",
          label: "Revenue",
          unit: null,
          value,
          check: { kind: "same", value },
        },
        { kind: "figure", name: "unused", label: "Unused", unit: null, value: 999 },
      ],
    })),
  );
  for (const occurrence of figuresInMind(blocks)) markOccurrence(blocks, occurrence);
  const complete = project(blocks);
  expect(complete.analyses).toHaveLength(2);
  expect(complete.analyses[0]?.values).toHaveLength(1);
  expect(complete.analyses[0]).not.toHaveProperty("output");
  // The range its Analysis read is the figure's input, in the schedule and in the workpaper.
  const first = complete.rows[0];
  if (!first) throw new Error("No Analysis row");
  const [read] = childrenOf(first, complete);
  if (!read) throw new Error("The Analysis row has no input");
  expect(lineShows(read, "en")).toMatchObject({
    name: "sales",
    value: "A1:B3 · 2 rows",
    citation: input.citation,
    status: { word: "claim.state.supported" },
  });
  const book = figureScheduleBook(complete, { language: "en", modelName: () => "" });
  expect(book.sheets[0]?.rows.find((each) => each.id === read.id)?.cells[0]).toMatchObject({
    column: "figure",
    value: { kind: "text", text: "sales" },
  });
  doc.getMap("figureRuns").delete(JSON.stringify(["run-b"]));
  const before = Y.encodeStateAsUpdate(doc);
  const partial = figureSchedule({
    ...scheduleInput(blocks),
    versions: new Map([["accounts", "v1"]]),
  });
  expect(partial.analyses.map((run) => run.id)).toEqual(["run-a"]);
  // Before any Check the kept run's figure has no verdict; the one whose run went reads so.
  expect(
    partial.rows.map((row) =>
      row.shown.state === "not-checked" ? row.shown.reason : row.shown.state,
    ),
  ).toEqual(["unread", "analysis-gone"]);
  expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
});

test.each([
  { name: "another sentence before it is edited", edit: [0, "Overall, "], state: "supported" },
  { name: "its own sentence is edited", edit: [27, " net"], state: "needs-recheck" },
] as const)(
  "a figure's result stands when $name only if its sentence is unchanged",
  ({ edit, state }) => {
    const blocks = note(paragraph("p", "Costs were flat. Revenue was £20."));
    const block = blocks.get(0);
    const before = figuresInMind(blocks)[0];
    if (!(block instanceof Y.XmlElement) || !before) throw new Error("Missing fixture");
    const from = textOf(block).indexOf("Revenue");
    const sentence = textOf(block).slice(from);
    const parent = basis(sentence);
    markSentence(block, from, textOf(block).length, {
      ...parent,
      figures: [{ ...parent, ...finding(before) }],
      remainder: null,
    });
    expect(project(blocks).rows.map((row) => row.shown.state)).toEqual(["supported"]);
    const text = block.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("Missing text");
    text.insert(edit[0], edit[1]);
    expect(project(blocks).rows.map((row) => row.shown.state)).toEqual([state]);
  },
);

// protects=a figure the User marked Checked by me shows their mark on its row, and as changed once its sentence's words change, while the mark itself is kept (#1933); fails_when=the row has no mark, still says checked after the edit, or the mark goes; no_claim=a Document's newer version, which signOffs.test covers.
test("a figure's own check shows on its row, and as changed once its sentence changes", () => {
  const blocks = note(paragraph("p", "Revenue rose 5% in the year."));
  const doc = blocks.doc;
  if (!doc) throw new Error("No note document");
  const [row] = project(blocks).rows;
  if (!row) throw new Error("No figure row");
  addSignOff(doc, {
    id: "mark",
    target: { kind: "figure", id: row.id },
    at: "2026-10-28T09:00:00.000Z",
    contentHash: figureSignOffBasis(row),
    deletedAt: null,
    name: "Ada Lovelace",
    personId: "person-1",
  });
  const mine = (rows: ReturnType<typeof project>["rows"]) => rows[0]?.signOff ?? null;

  expect(
    mine(figureSchedule({ ...scheduleInput(blocks), personId: "person-1" }).rows),
  ).toMatchObject({ state: "checked", name: "Ada Lovelace", mine: true });
  expect(
    mine(figureSchedule({ ...scheduleInput(blocks), personId: "person-2" }).rows),
  ).toMatchObject({ state: "checked", mine: false });

  const text = blocks.get(0);
  if (!(text instanceof Y.XmlElement)) throw new Error("No paragraph");
  const words = text.get(0);
  if (!(words instanceof Y.XmlText)) throw new Error("No text");
  words.insert(0, "Group ");
  expect(
    mine(figureSchedule({ ...scheduleInput(blocks), personId: "person-1" }).rows),
  ).toMatchObject({ state: "changed", target: { kind: "figure", id: row.id } });
});

// protects=a figure's mark rests on the evidence it was checked against: once a check finds it in another Document, both versions current, the mark shows as changed, while a check that finds it where it was keeps it checked (#1933), in English and Chinese; fails_when=the mark still reads checked on the new evidence, or a same-evidence check changes it; no_claim=a newer version of the same Document, which signOffs.test covers.
test.each([
  { language: "en", text: "Revenue was £100.", label: "Revenue" },
  { language: "zh-CN", text: "营业收入为100万元。", label: "营业收入" },
])(
  "a figure's mark changes when its check finds it in another Document ($language)",
  ({ text, label }) => {
    const blocks = note(paragraph("p", text));
    const doc = blocks.doc;
    const block = blocks.get(0);
    const occurrence = figuresInMind(blocks)[0];
    if (!doc || !(block instanceof Y.XmlElement) || !occurrence) throw new Error("Missing fixture");
    const source = (documentId: string, contentHash: string): Citation => ({
      passageId: `${documentId}-passage`,
      documentId,
      documentName: `${documentId}.pdf`,
      contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1 },
      quote: `${label} ${occurrence.reading.chars}`,
      check: "found",
      checkReason: null,
    });
    const checkedIn = (citation: Citation) => {
      const parent = basis(textOf(block));
      markSentence(block, 0, textOf(block).length, {
        ...parent,
        figures: [{ ...parent, ...finding(occurrence), source: citation }],
        remainder: null,
      });
    };
    const versions = new Map([
      ["document-a", "a1"],
      ["document-b", "b1"],
    ]);
    const mark = () =>
      figureSchedule({ ...scheduleInput(blocks), versions, personId: "person-1" }).rows[0]?.signOff;
    checkedIn(source("document-a", "a1"));
    const [row] = figureSchedule({ ...scheduleInput(blocks), versions }).rows;
    if (!row) throw new Error("No figure row");
    expect(row.source?.documentId).toBe("document-a");
    addSignOff(doc, {
      id: "mark",
      target: { kind: "figure", id: row.id },
      at: "2026-10-28T09:00:00.000Z",
      contentHash: figureSignOffBasis(row),
      deletedAt: null,
      name: "Ada Lovelace",
      personId: "person-1",
    });
    expect(mark()?.state).toBe("checked");

    checkedIn(source("document-a", "a1"));
    expect(mark()?.state).toBe("checked");

    checkedIn(source("document-b", "b1"));
    expect(figureSchedule({ ...scheduleInput(blocks), versions }).rows[0]?.source?.documentId).toBe(
      "document-b",
    );
    expect(mark()?.state).toBe("changed");
  },
);

/** A Note with one Analysis figure whose run the core worked out again to the same number. */
async function checkedAnalysisFigure() {
  const { installFigureRuns } = await import("../../src/shared/figureRuns");
  const source = sourceTable(["Item\tAmount", "A\t10", "B\t20"]);
  const input = source.input(2);
  const atom = calculatedFigureNode(
    {
      label: "Total",
      formula: "",
      inputs: [],
      value: 20,
      unit: { kind: "plain" },
      approximate: false,
      shown: "20",
      show: { language: "en", as: "number", decimals: 0, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
      analysis: { analysis: 1, result: "total" },
    },
    "figure-a",
    "run-a",
  );
  const blocks = note({ type: "paragraph", attrs: { id: "a" }, content: [atom] });
  const doc = blocks.doc;
  if (!doc) throw new Error("No Note document");
  installFigureRuns(doc, [
    {
      id: "run-a",
      title: "Total",
      language: "python",
      code: 'figure("total", df["Amount"], "sum")',
      inputs: [
        {
          kind: "range",
          name: "sales",
          citation: input.citation,
          range: "A1:B3",
          rows: 2,
          columns: 2,
          rowCount: 2,
          cut: false,
          sha256: "range",
        },
      ],
      versions: null,
      codeSha256: "code",
      ranAt: "2026-11-01T00:00:00.000Z",
      values: [
        {
          kind: "figure",
          name: "total",
          label: "Total",
          unit: null,
          value: 20,
          check: { kind: "same", value: 20 },
        },
      ],
    },
  ]);
  return blocks;
}

/** The kept figure's sentence as its check left it: `child` is the figure's own check. */
async function markedAnalysisFigure(child: Partial<FigureCheckAttributes> | null) {
  const blocks = await checkedAnalysisFigure();
  const element = blocks.get(0);
  const occurrence = figuresInMind(blocks)[0];
  if (!(element instanceof Y.XmlElement) || !occurrence) throw new Error("Missing fixture");
  const parent = basis(wordsOf(element));
  markSentence(
    element,
    0,
    textOf(element).length,
    child
      ? { ...parent, figures: [{ ...parent, ...finding(occurrence), ...child }], remainder: null }
      : parent,
  );
  return blocks;
}

test("a kept Analysis figure is Supported once a check read its sentence as naming it, and needs a re-check once its Document changes", async () => {
  const blocks = await markedAnalysisFigure({ state: "supported", named: true });
  const shownWith = (versions: ReadonlyMap<string, string>) =>
    figureSchedule({ ...scheduleInput(blocks), versions }).rows[0]?.shown;
  expect(shownWith(new Map([["accounts", "v1"]]))).toEqual({ state: "supported" });
  expect(shownWith(new Map([["accounts", "v2"]]))).toEqual({
    state: "needs-recheck",
    why: "new-version",
  });
  expect(shownWith(new Map())).toEqual({ state: "needs-recheck", why: "document-removed" });
});

test("a figure copied with another's id into a sentence of its own takes no check but its own sentence's (#2378)", async () => {
  const blocks = await markedAnalysisFigure({ state: "supported", named: true });
  const checked = blocks.get(0);
  const figure = checked instanceof Y.XmlElement ? checked.get(0) : null;
  if (!(figure instanceof Y.XmlElement)) throw new Error("Missing fixture");
  const copy = new Y.XmlElement(figure.nodeName);
  for (const [name, value] of Object.entries(figure.getAttributes()))
    if (value !== undefined) copy.setAttribute(name, value);
  const line = new Y.XmlElement("paragraph");
  line.setAttribute("id", "b");
  line.insert(0, [new Y.XmlText("Also "), copy]);
  blocks.insert(1, [line]);
  const rows = figureSchedule({
    ...scheduleInput(blocks),
    versions: new Map([["accounts", "v1"]]),
  }).rows.map((row) => row.shown.state);
  expect(rows).toEqual(["supported", "not-checked"]);
});

test("before a check reads its sentence as naming it, a kept Analysis figure's row has no verdict (#2378)", async () => {
  const rowOf = async (child: Partial<FigureCheckAttributes> | null) =>
    figureSchedule({
      ...scheduleInput(await markedAnalysisFigure(child)),
      versions: new Map([["accounts", "v1"]]),
    }).rows[0]?.shown;
  const unread = { state: "not-checked", reason: "unread" };
  expect(await rowOf({ state: "not-checked", reason: "unread" })).toEqual(unread);
  // A whole-sentence check with no figure child, and a Supported no judge read the name of.
  expect(await rowOf(null)).toEqual(unread);
  expect(await rowOf({ state: "supported" })).toEqual(unread);
  const bare = await checkedAnalysisFigure();
  expect(
    figureSchedule({ ...scheduleInput(bare), versions: new Map([["accounts", "v1"]]) }).rows[0]
      ?.shown,
  ).toEqual(unread);
});

test("a Note Check reads no sentence in a table's header cell (#2378)", () => {
  const blocks = note(
    table(
      row(cell("h0", "Item", true), cell("h1", "Revenue", true)),
      row(cell("l1", "North"), cell("a1", "10")),
    ),
  );
  const every = everySentence(blocks).map((sentence) => sentence.text);
  expect(every).not.toContain("Revenue");
  expect(every).toContain("North");
});

function scheduleInput(blocks: Y.XmlFragment) {
  return {
    mindId: "note",
    name: "Figures",
    basis: "exact-basis",
    blocks,
    versions: new Map<string, string>(),
    folderId: null,
    title: "",
    scope: null,
    documents: NO_SOURCE_DOCUMENTS,
  };
}

test("an Analysis table's row opens to its columns whatever it shows (#2378)", () => {
  const columns = { title: "Total amount by region", columns: [] };
  for (const shown of [
    { state: "supported" },
    { state: "unsupported" },
    { state: "not-checked", reason: "analysis" },
  ] as const)
    expect(rowOpens({ analysisTable: columns, shown, calculated: null })).toBe("columns");
  expect(rowOpens({ shown: { state: "not-checked", reason: "unread" }, calculated: null })).toBe(
    "notice",
  );
});

// protects=a Note's Figure schedule reads each figure's checked sentence and each cell's column once, so it grows with the Note (#1741); fails_when=each figure looks through every checked sentence and every cell of its table, as on 4 times the rows it read 15 times as much
test("reads a table's figures as many times again as the table has rows again, at 40 rows or 160", () => {
  const readsFor = (rows: number) => {
    const blocks = note(
      table(
        row(
          cell("h0", "Item", true),
          cell("h1", "A", true),
          cell("h2", "B", true),
          cell("ht", "Total", true),
        ),
        ...Array.from({ length: rows }, (_, at) =>
          row(
            cell(`l${at}`, `Line ${at}`),
            cell(`a${at}`, "10"),
            cell(`b${at}`, "20"),
            cell(`t${at}`, "30"),
          ),
        ),
      ),
    );
    for (const occurrence of figuresInMind(blocks)) markOccurrence(blocks, occurrence);
    const read = vi.spyOn(Y.XmlElement.prototype, "getAttribute");
    try {
      const schedule = project(blocks);
      return { rows: schedule.rows.length, reads: read.mock.calls.length };
    } finally {
      read.mockRestore();
    }
  };
  const small = readsFor(40);
  const large = readsFor(160);
  expect(large.rows).toBe(small.rows * 4);
  expect(large.reads).toBeLessThan(small.reads * 6);
});
