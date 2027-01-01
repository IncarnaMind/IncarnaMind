import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, expect, test } from "vitest";
import { CLAIM_CHECK_MARK } from "../../src/core/api";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { buildAgentShim } from "../helpers/agents";
import { createTempDataFolder } from "../helpers/core";
import { recordRows } from "../helpers/csv";
import { checkOnOwnAi } from "../helpers/ownCheckAnswers";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const cell = (value: string, heading = false): JSONContent => ({
  type: heading ? "tableHeader" : "tableCell",
  content: [
    {
      type: "paragraph",
      attrs: { id: randomUUID() },
      content: value ? [{ type: "text", text: value }] : [],
    },
  ],
});
const row = (values: string[], heading = false): JSONContent => ({
  type: "tableRow",
  content: values.map((value) => cell(value, heading)),
});
const table = (rows: JSONContent[]): JSONContent => ({
  type: "table",
  attrs: { id: randomUUID() },
  content: rows,
});

test.each([
  ["en", ["Supplier", "Status"], ["Harbour Ltd", "Paid"], ["North Line", "Due"]],
  ["zh-CN", ["供应商", "状态"], ["临江", "已付"], ["北港", "待付"]],
])(
  "a Note asks for statuses with their row and column, without asking row names (%s)",
  async (_language, heading, first, second) => {
    const result = await checkOnOwnAi(
      table([row(heading, true), row(first), row(second)]),
      async (_agent, given) =>
        (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found" })),
      { "Evidence.md": "The supplier was paid." },
    );
    const sent = result.pages.flatMap(({ sentences }) => sentences ?? []);
    expect(sent.map(({ text }) => text)).toEqual([first[1], second[1]]);
    expect(sent).toMatchObject([
      { text: first[1], row: first[0], column: heading[1] },
      { text: second[1], row: second[0], column: heading[1] },
    ]);
    const { claims, kept } = claimsOf(result.note, {
      footing: "not-yet-known",
      versions: null,
      folderId: result.folderId,
      scope: null,
    });
    const health = noteHealth(result.note, {
      claims,
      kept,
      skipped: new Set(result.skipped),
      citationCheck: () => "found",
    });
    expect(health.toCheck).toEqual([]);
    expect(health.unsupported).toHaveLength(2);
    const out = await createTempDataFolder();
    await result.core.setOutputLocation(out);
    await result.core.saveCheckRecord(result.mindId);
    const csv = (await readdir(out)).find((name) => name.endsWith(".csv"));
    if (!csv) throw new Error("No check record was saved");
    expect(
      recordRows(await readFile(join(out, csv), "utf8"))
        .filter((entry) => entry.Kind === "Sentence")
        .map((entry) => entry.Sentence),
    ).toEqual([
      `${first[0]} — ${heading[1]}: ${first[1]}`,
      `${second[0]} — ${heading[1]}: ${second[1]}`,
    ]);
  },
  120_000,
);

test.each([
  ["Harbour", "Paid"],
  ["临江", "已付"],
])(
  "a first cell with a Citation is still offered (%s)",
  async (words, value) => {
    const name = cell(words);
    name.content?.[0]?.content?.push({
      type: "citation",
      attrs: {
        documentId: "missing",
        documentName: "Evidence",
        quote: "The supplier was paid.",
        check: "found",
      },
    });
    const result = await checkOnOwnAi(
      table([{ type: "tableRow", content: [name, cell(value)] }]),
      async (_agent, given) =>
        (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found" })),
      { "Evidence.md": "The supplier was paid." },
    );
    expect(
      result.pages.flatMap(({ sentences }) => sentences ?? []).map(({ text }) => text),
    ).toContain(words);
  },
  120_000,
);

test.each([false, true])(
  "a result already standing on a row name stays in the Note and record (kept: %s)",
  async (kept) => {
    const name = cell("North");
    const first = name.content?.[0]?.content?.[0];
    if (!first) throw new Error("Missing row name");
    first.marks = [
      {
        type: CLAIM_CHECK_MARK,
        attrs: {
          id: "old-check",
          request: "old",
          action: "check-against-documents",
          state: "unsupported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: null,
          text: "North",
          evidence: null,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-10-12T09:00:00.000Z",
          ...(kept && { kept: true }),
        },
      },
    ];
    const result = await checkOnOwnAi(
      table([{ type: "tableRow", content: [name, cell("Paid")] }]),
      async (_agent, given) =>
        (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found" })),
      { "Evidence.md": "The supplier was paid." },
    );
    expect(result.claims.map(({ check }) => [check.text, check.state])).toContainEqual([
      "North",
      "unsupported",
    ]);
    const out = await createTempDataFolder();
    await result.core.setOutputLocation(out);
    await result.core.saveCheckRecord(result.mindId);
    const csv = (await readdir(out)).find((file) => file.endsWith(".csv"));
    if (!csv) throw new Error("No check record was saved");
    expect(
      recordRows(await readFile(join(out, csv), "utf8")).some(
        (entry) => entry.Sentence === "North",
      ),
    ).toBe(true);
  },
  120_000,
);

test("short total and quarter names are not asked", async () => {
  const result = await checkOnOwnAi(
    table([row(["Item", "Status"], true), row(["Total", "Paid"]), row(["第一季度", "Due"])]),
    async (_agent, given) => (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found" })),
    { "Evidence.md": "The supplier was paid." },
  );
  const sent = result.pages.flatMap(({ sentences }) => sentences ?? []);
  expect(sent.map(({ text }) => text)).toEqual(["Paid", "Due"]);
  expect(sent).toMatchObject([
    { text: "Paid", row: "Total", column: "Status" },
    { text: "Due", row: "第一季度", column: "Status" },
  ]);
}, 120_000);

test.each([
  ["one column", ["Paid"]],
  ["one Chinese column", ["已付"]],
  ["only filled cell", ["Harbour", ""]],
  ["only filled Chinese cell", ["临江", ""]],
  ["figure and words", ["12 kilns", "Paid"]],
  ["Chinese figure and words", ["12座窑炉", "已付"]],
  ["quarter and year", ["Q3 2026", "Paid"]],
  ["a longer sentence", ["Revenue rose in the north", "Paid"]],
])(
  "a Note still checks %s",
  async (_what, values) => {
    const result = await checkOnOwnAi(
      table([row(values)]),
      async (_agent, given) =>
        (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found" })),
      { "Evidence.md": "The supplier was paid." },
    );
    const sent = result.pages.flatMap(({ sentences }) => sentences ?? []).map(({ text }) => text);
    expect(sent).toContain(values[0]);
    if (values[1]) expect(sent).toContain(values[1]);
  },
  120_000,
);
