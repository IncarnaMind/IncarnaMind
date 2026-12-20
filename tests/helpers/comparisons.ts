/**
 * Comparison tables in tests (#98). No version makes or fills one now (#4689), so a test
 * writes its table into the Mind as the last version that filled them stored it: every
 * cell answered from one line of its Document, with that line's Citation.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import {
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  type Document,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
} from "../../src/core";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { plainText } from "../../src/core/mindText";
import { targetHash } from "../../src/shared/proposals";
import { setUpWithDocuments, unaskedModel } from "./citations";
import type { MindClient } from "./mindClient";

type Setup = Awaited<ReturnType<typeof setUpWithDocuments>>;

/** A cell as a fill left it: answered from one line of its Document, or failed with a problem. */
type FilledCell =
  | { answer: string; quote: string; line: number }
  | { problem: string; message?: string };

interface StoredTable {
  /** The table still waits for the User's Accept all or Reject all, as a fill left it. */
  waiting?: boolean;
  /** The Block the table goes after; absent: at the end of the Mind. */
  afterBlockId?: string;
}

/** Writes a filled comparison table of the setup's Documents into its Mind; gives back its id. */
async function storeComparison(
  { core, client, documents }: Setup,
  questions: readonly string[],
  cellOf: (document: Document, question: string) => FilledCell,
  { waiting = false, afterBlockId }: StoredTable = {},
): Promise<string> {
  const tableId = randomUUID();
  const columns = questions.map((text) => ({ id: randomUUID(), text }));
  const rows = await Promise.all(
    documents.map(async (document): Promise<NodeJSON> => {
      const cells = await Promise.all(
        columns.map(async (column): Promise<NodeJSON> => {
          const cell = cellOf(document, column.text);
          if ("problem" in cell) {
            return {
              type: COMPARISON_CELL_NODE,
              attrs: {
                questionId: column.id,
                status: "failed",
                problem: cell.problem,
                ...(cell.message && { message: cell.message }),
              },
              content: [{ type: "paragraph", attrs: { id: randomUUID() } }],
            };
          }
          const found = await core.findPassages({ text: cell.quote, mindId: null, scope: null });
          const passage = found.find((each) => each.documentId === document.id);
          if (!passage) throw new Error(`No Passage of ${document.name} holds "${cell.quote}".`);
          return {
            type: COMPARISON_CELL_NODE,
            attrs: { questionId: column.id, status: "done" },
            content: [
              {
                type: "paragraph",
                attrs: { id: randomUUID() },
                content: [
                  {
                    type: "text",
                    text: `${cell.answer} `,
                    marks: [{ type: "generated", attrs: {} }],
                  },
                  {
                    type: "citation",
                    attrs: {
                      passageId: passage.passageId,
                      documentId: document.id,
                      documentName: document.name,
                      contentHash: document.contentHash,
                      pageFrom: 1,
                      pageTo: 1,
                      location: { kind: "lines", from: cell.line, to: cell.line },
                      quote: cell.quote,
                      check: "found",
                      id: randomUUID(),
                    },
                  },
                ],
              },
            ],
          };
        }),
      );
      return {
        type: COMPARISON_ROW_NODE,
        attrs: { documentId: document.id, documentName: document.name },
        content: cells,
      };
    }),
  );
  const request = randomUUID();
  const providerId = randomUUID();
  client.doc.transact(() => {
    const table = createElement({
      type: COMPARISON_TABLE_NODE,
      attrs: {
        id: tableId,
        questions: columns,
        providerId,
        modelId: "local-model",
        ...(waiting && {
          proposal: { id: randomUUID(), request, target: targetHash(""), kind: "insert" },
        }),
      },
      content: rows,
    });
    if (waiting) {
      client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
        source: "comparison-table",
        tableId,
        providerId,
        modelId: "local-model",
        createdAt: new Date().toISOString(),
      });
    }
    const after = client.blocks
      .toArray()
      .findIndex(
        (block) => block instanceof Y.XmlElement && block.getAttribute("id") === afterBlockId,
      );
    if (afterBlockId && after < 0) throw new Error("The Block to go after isn't in the Mind.");
    client.blocks.insert(afterBlockId ? after + 1 : client.blocks.length, [table]);
  });
  await client.settled();
  return tableId;
}

/** A file whose lines each give one fact as "Question: answer." */
interface FactsFile {
  name: string;
  contents: string;
}

/**
 * A table of the setup's Documents, which are `files` in order, by `questions`: each cell
 * answered from its file's line that starts with its Question, and "not found" with none.
 */
export function storeLineAnswers(
  setup: Setup,
  files: readonly FactsFile[],
  questions: readonly string[],
  options?: StoredTable,
): Promise<string> {
  return storeComparison(
    setup,
    questions,
    (document, question) => {
      const lines = files[setup.documents.indexOf(document)]?.contents.split("\n") ?? [];
      const line = lines.findIndex((each) => each.startsWith(`${question}: `));
      const quote = lines[line];
      if (quote === undefined) return { problem: "not-found" };
      return {
        answer: quote.slice(question.length + 2).replace(/\.$/, ""),
        quote,
        line: line + 1,
      };
    },
    options,
  );
}

/** Two companies' reports whose lines are single figures, a day and a sentence: what an Excel export makes numbers of. */
export const ACME_REPORT = [
  "Acme annual report.",
  "Revenue: $1.2m.",
  "Operating result: (3,400).",
  "Gross margin: 12.5%.",
  "Year end: 31 March 2026.",
  "Auditor: Smith & Partners, appointed in 2019.",
].join("\n");
export const BRANDT_REPORT = [
  "Brandt Jahresbericht.",
  "Revenue: 1,2 Mio. €.",
  "Operating result: (1,250).",
  "Gross margin: 9.0%.",
  "Year end: 31 December 2025.",
  "Auditor: Keller AG.",
].join("\n");
export const REPORT_QUESTIONS = [
  "Revenue",
  "Operating result",
  "Gross margin",
  "Year end",
  "Auditor",
];

/** A Mind ("Tides") with the two reports compared by the five Questions, its table filled. */
export async function compareReports() {
  const reports = [
    { name: "Acme.txt", contents: ACME_REPORT },
    { name: "Brandt.txt", contents: BRANDT_REPORT },
  ];
  const setup = await setUpWithDocuments(unaskedModel(), reports);
  const tableId = await storeLineAnswers(setup, reports, REPORT_QUESTIONS);
  return { ...setup, tableId };
}

/** The Mind's comparison table as its rows read: each row's Document, name and cells. */
export function comparisonRowsIn(client: MindClient) {
  const table = client.doc
    .getXmlFragment(MIND_CONTENT_FIELD)
    .toArray()
    .find(
      (block): block is Y.XmlElement =>
        block instanceof Y.XmlElement && block.nodeName === COMPARISON_TABLE_NODE,
    );
  if (!table) throw new Error("There is no comparison table in the Mind.");
  return table.toArray().flatMap((row) =>
    row instanceof Y.XmlElement && row.nodeName === COMPARISON_ROW_NODE
      ? [
          {
            documentId: String(row.getAttribute("documentId") ?? ""),
            name: String(row.getAttribute("documentName") ?? ""),
            cells: row.toArray().flatMap((cell) =>
              cell instanceof Y.XmlElement
                ? [
                    {
                      questionId: String(cell.getAttribute("questionId") ?? ""),
                      status: String(cell.getAttribute("status") ?? ""),
                      problem: cell.getAttribute("problem") ?? null,
                      text: plainText(cell).trim(),
                    },
                  ]
                : [],
            ),
          },
        ]
      : [],
  );
}

/** Copies the table's first row until it has `rows` rows, for a table as long as no fill would make. */
export async function copyRows(client: MindClient, tableId: string, rows: number): Promise<void> {
  client.doc.transact(() => {
    const table = client.doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .toArray()
      .find(
        (block): block is Y.XmlElement =>
          block instanceof Y.XmlElement &&
          block.nodeName === COMPARISON_TABLE_NODE &&
          block.getAttribute("id") === tableId,
      );
    const row = table?.toArray().find((each) => each instanceof Y.XmlElement);
    if (!table || !(row instanceof Y.XmlElement) || row.nodeName !== COMPARISON_ROW_NODE) {
      throw new Error("No row to copy.");
    }
    table.push(Array.from({ length: rows - table.length }, () => row.clone()));
  });
  await client.settled();
}

/** The final workbook of #1798, its amounts in GBP thousands in a Unit column, beside a draft in GBP million. */
export const CEDAR_FINAL = "Cedar Q3 2026 final.xlsx";
const CEDAR_DRAFT = {
  name: "Cedar Q3 2026 draft.txt",
  contents: "Cedar Q3 2026 draft, superseded.\nAll amounts in GBP million.\nNet debt: 340.\n",
};

/**
 * The final workbook and the draft compared by their net debt, as a careless model's fill left
 * the table: the workbook's cell failed, its "310,000 GBP million" being the Document's GBP
 * thousands at another scale, and the draft's cell answered.
 */
export async function compareCedar() {
  const book = await readFile(join(import.meta.dirname, "../fixtures/comparisons", CEDAR_FINAL));
  const setup = await setUpWithDocuments(unaskedModel(), [
    { name: CEDAR_FINAL, contents: new Uint8Array(book) },
    CEDAR_DRAFT,
  ]);
  const tableId = await storeComparison(
    setup,
    ["Net debt at Q3 2026, in GBP millions"],
    (document) =>
      document === setup.documents[0]
        ? { problem: "scale-changed", message: "310000 GBP thousands" }
        : { answer: "GBP 340 million", quote: "Net debt: 340.", line: 3 },
  );
  return { ...setup, tableId };
}
