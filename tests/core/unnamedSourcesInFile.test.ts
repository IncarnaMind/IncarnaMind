/**
 * The Saved line says how many sources a file leaves unnamed: only the ones that file holds
 * (#5062), whatever else was read to make it.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
import { CHART_NODE, type Core } from "../../src/core";
import { COMPARISON_TABLE_NODE } from "../../src/core/api";
import type { NodeJSON } from "../../src/shared/blockJson";
import { chartFromTable, gridOfTable } from "../../src/shared/charts";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";

interface Source {
  id: string;
  name: string;
  contentHash: string;
}

const words = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const cite = (source: Source, attrs: Record<string, unknown> = {}): JSONContent => ({
  type: "citation",
  attrs: {
    passageId: randomUUID(),
    documentId: source.id,
    documentName: source.name,
    contentHash: source.contentHash,
    pageFrom: 1,
    pageTo: 1,
    quote: "Revenue was 10.",
    check: "found",
    checkReason: null,
    ...attrs,
  },
});

function chartOf(source: Source): JSONContent {
  const cell = (type: string, ...content: JSONContent[]) => ({
    type,
    attrs: { colspan: 1, rowspan: 1 },
    content: [paragraph(...content)],
  });
  const row = (...content: JSONContent[]) => ({ type: "tableRow", content });
  const table = {
    type: "table",
    content: [
      row(cell("tableHeader", words("Quarter")), cell("tableHeader", words("Revenue"))),
      row(cell("tableCell", words("Q1")), cell("tableCell", words("10 "), cite(source))),
      row(cell("tableCell", words("Q2")), cell("tableCell", words("12 "), cite(source))),
    ],
  };
  const made = chartFromTable(gridOfTable(table as NodeJSON), {
    blockId: null,
    title: "Revenue",
    language: "en",
  });
  if (!made) throw new Error("The table made no Chart.");
  return { type: CHART_NODE, attrs: { id: randomUUID(), ...made } };
}

/** A Note of these Blocks, beside a Document anyone may read and one kept inside a Folder. */
async function noteWith(blocks: (open: Source, secret: Source) => JSONContent[]) {
  const core: Core = startCore(await createTempDataFolder(), { printer: fakePrinter().printer });
  const folder = await createTempDataFolder();
  const [open, secret] = await addAndProcess(core, [
    await writeSourceFile(folder, "Open Report.txt", "Revenue was 10."),
    await writeSourceFile(folder, "Secret Ledger.txt", "Revenue was 10. The ledger says so."),
  ]);
  if (!open || !secret) throw new Error("The Documents weren't added.");
  const kept = await core.createLibraryGroup({ name: "Client", description: "" });
  await core.updateLibraryGroup(kept.id, { name: "Client", description: "", keepInside: true });
  await core.assignDocumentGroup(secret.id, kept.id);
  const mind = await core.createMind({ title: "Memo" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, blocks(open, secret));
  await client.settled();
  return { core, mindId: mind.id, open, secret };
}

function unnamedIn<Saved extends { status: string }>(saved: Saved) {
  if (saved.status !== "saved") throw new Error("Expected a saved file");
  return "unnamedSources" in saved ? saved.unnamedSources : null;
}

const ONE = { count: 1, folders: ["Client"] };

// protects=a comparison saved with some rows left out counts only the sources of the rows in the file; fails_when=a source of a row that was left out is counted.
test("a comparison's rows left out of the file aren't counted", async () => {
  const tableId = randomUUID();
  const { core, mindId, open, secret } = await noteWith((...sources) => [
    {
      type: COMPARISON_TABLE_NODE,
      attrs: { id: tableId, title: "Revenue", questions: [{ id: "q", text: "Revenue?" }] },
      content: sources.map((source) => ({
        type: "comparisonRow",
        attrs: { documentId: source.id, documentName: source.name },
        content: [
          {
            type: "comparisonCell",
            attrs: { questionId: "q", status: "done" },
            content: [paragraph(words("10 "), cite(source))],
          },
        ],
      })),
    },
  ]);
  const save = (documentIds?: string[]) =>
    core.saveComparisonCsvExport({ mindId, tableId, ...(documentIds && { documentIds }) });

  const some = await save([open.id]);
  expect(unnamedIn(some)).toBeNull();
  if (some.status !== "saved") throw new Error("Expected a saved file");
  const csv = await readFile(some.file.path, "utf8");
  expect(csv).toContain("Open Report");
  expect(csv).not.toContain("Kept inside");

  expect(unnamedIn(await save([secret.id]))).toEqual(ONE);
  expect(unnamedIn(await save())).toEqual(ONE);
});

// protects=a source pack counts a kept source only when it lists it; fails_when=a source only a Chart cites, which the pack leaves out, is counted, or one it lists isn't.
test("a source pack counts only the sources it lists", async () => {
  const charted = await noteWith((open, secret) => [
    paragraph(words("Revenue was 10."), cite(open)),
    chartOf(secret),
  ]);
  const save = (note: typeof charted, format: "source-pack" | "docx") =>
    note.core.saveMindExport(note.mindId, { format });
  expect(unnamedIn(await save(charted, "source-pack"))).toBeNull();
  expect(unnamedIn(await save(charted, "docx"))).toEqual(ONE);

  const cited = await noteWith((open, secret) => [
    paragraph(words("Revenue was 10."), cite(open), cite(secret)),
  ]);
  expect(unnamedIn(await save(cited, "source-pack"))).toEqual(ONE);
});

// protects=a Document only a Citation's check read, which no file names or lists, isn't counted as a source of the file; fails_when=it is.
test("a Document only a check read isn't a source of the file", async () => {
  const { core, mindId } = await noteWith((open, secret) => [
    paragraph(
      words("Revenue was 25."),
      cite(open, {
        check: "contradicted",
        verdict: "Both say 10.",
        verdictDocuments: [open.id, secret.id],
      }),
    ),
  ]);
  for (const format of ["docx", "pdf", "html", "source-pack"] as const) {
    expect(unnamedIn(await core.saveMindExport(mindId, { format })), format).toBeNull();
  }
});
