/**
 * Tables with open AI suggestions edited by the User (#5192): adding/pasting rows and columns,
 * merging/splitting across suggested columns or rows, deleting a neighbour column, Undo, nested
 * tables, header rows, and two suggestions from two requests in one table.
 */
import type { JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { type NamedChange, namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import {
  type ExportMindOptions,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import {
  child,
  descendants,
  elements,
  parseXml,
  type XmlElement,
} from "../../src/core/documents/formats/xml";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, readMind, resolveChanges, writeMind } from "../helpers/minds";
import { packageFaults } from "../helpers/sentPackage";
import { WordWalk } from "../helpers/sentWordWalk";
import { paragraph, wordFile, table as wordTable } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const USER = "Robin Vale";
const NAMED = { citation: () => null, waiting: "", busy: "" };

const QUAYS = [
  ["Quay", "Cost"],
  ["North", "1,200"],
  ["South", "800"],
];

const markdownOf = (rows: readonly (readonly string[])[]) =>
  [rows[0] ?? [], (rows[0] ?? []).map(() => "---"), ...rows.slice(1)]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");

const mapped = (node: JSONContent, change: (node: JSONContent) => JSONContent): JSONContent => ({
  ...change(node),
  ...(node.content && { content: node.content.map((each) => mapped(each, change)) }),
});

function suggest(
  client: MindClient,
  changes: readonly NamedChange[],
  agent = "Codex",
  request = crypto.randomUUID(),
): string {
  const note = namedNote(client.blocks, NAMED);
  client.doc.transact(() => {
    proposeNamed(client.blocks, note, changes, {
      ...optionsWith(() => crypto.randomUUID()),
      request,
    });
    client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
      id: request,
      source: "outside-agent",
      agent,
      pairingId: "test",
      createdAt: "2026-12-01T10:00:00.000Z",
    });
  }, "agent");
  return request;
}

function makeCell(
  text: string,
  {
    header = false,
    colspan = 1,
    rowspan = 1,
    proposal,
  }: { header?: boolean; colspan?: number; rowspan?: number; proposal?: unknown } = {},
): JSONContent {
  return {
    type: header ? "tableHeader" : "tableCell",
    attrs: {
      colspan,
      rowspan,
      ...(proposal !== undefined && { [PROPOSAL_ATTRIBUTE]: proposal }),
    },
    content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
  };
}

function makeRow(cells: readonly JSONContent[], proposal?: unknown): JSONContent {
  return {
    type: "tableRow",
    ...(proposal !== undefined && { attrs: { [PROPOSAL_ATTRIBUTE]: proposal } }),
    content: [...cells],
  };
}

/**
 * Simulates Word's Accept / Reject on a `<w:tbl>`:
 * `decision(author)` returns `"accept"` or `"reject"` for each tracked change author.
 * Returns each surviving row's effective column width (counting `gridSpan`) and visible cell texts.
 */
function wordTableView(
  documentXml: string,
  decision: (author: string) => "accept" | "reject",
  tableIndex = 0,
): { widths: number[]; rows: string[][] } {
  const root = parseXml(documentXml);
  const tbl = descendants(root, "w:tbl")[tableIndex];
  if (!tbl) return { widths: [], rows: [] };
  const rows: string[][] = [];
  const widths: number[] = [];

  const textIn = (node: XmlElement): string => {
    let out = "";
    const visit = (el: XmlElement) => {
      if (
        el.name === "w:pPr" ||
        el.name === "w:rPr" ||
        el.name === "w:tcPr" ||
        el.name === "w:trPr"
      )
        return;
      if (el.name === "w:ins") {
        if (decision(el.attrs["w:author"] ?? "") === "reject") return;
      } else if (el.name === "w:del") {
        if (decision(el.attrs["w:author"] ?? "") === "accept") return;
      }
      if (el.name === "w:t" || el.name === "w:delText") {
        out += el.children.filter((c): c is string => typeof c === "string").join("");
        return;
      }
      for (const c of elements(el)) visit(c);
    };
    visit(node);
    return out.trim();
  };

  const directRows = elements(tbl).filter((el) => el.name === "w:tr");
  for (const tr of directRows) {
    const trPr = child(tr, "w:trPr");
    const trIns = trPr && child(trPr, "w:ins");
    const trDel = trPr && child(trPr, "w:del");
    if (trIns && decision(trIns.attrs["w:author"] ?? "") === "reject") continue;
    if (trDel && decision(trDel.attrs["w:author"] ?? "") === "accept") continue;

    const cells: string[] = [];
    let width = 0;
    for (const tc of elements(tr).filter((el) => el.name === "w:tc")) {
      const tcPr = child(tc, "w:tcPr");
      const cellIns = tcPr && child(tcPr, "w:cellIns");
      const cellDel = tcPr && child(tcPr, "w:cellDel");
      if (cellIns && decision(cellIns.attrs["w:author"] ?? "") === "reject") continue;
      if (cellDel && decision(cellDel.attrs["w:author"] ?? "") === "accept") continue;

      let effectiveTcPr = tcPr;
      const tcPrChange = tcPr && child(tcPr, "w:tcPrChange");
      if (tcPrChange && decision(tcPrChange.attrs["w:author"] ?? "") === "reject") {
        effectiveTcPr = child(tcPrChange, "w:tcPr") ?? undefined;
      }
      const spanEl = effectiveTcPr && child(effectiveTcPr, "w:gridSpan");
      const span = Math.max(1, Number(spanEl?.attrs["w:val"]) || 1);
      width += span;
      cells.push(textIn(tc));
    }
    widths.push(width);
    rows.push(cells);
  }
  return { widths, rows };
}

/** Parses HTML `<table>` row widths (counting colspan + rowspan) from exported HTML / share-page. */
function htmlTableWidths(html: string, tableIndex = 0): number[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tableEl = doc.querySelectorAll("table")[tableIndex];
  if (!tableEl) return [];
  const directRows = [...tableEl.children].flatMap((child) =>
    child.tagName === "TR"
      ? [child]
      : child.tagName === "TBODY" || child.tagName === "THEAD" || child.tagName === "TFOOT"
        ? [...child.children].filter((c) => c.tagName === "TR")
        : [],
  );
  const occupied: boolean[][] = directRows.map(() => []);
  return directRows.map((tr, r) => {
    const cells = [...tr.children].filter((c) => c.tagName === "TD" || c.tagName === "TH");
    let col = 0;
    for (const cell of cells) {
      while (occupied[r]?.[col]) col++;
      const colspan = Math.max(1, Number(cell.getAttribute("colspan")) || 1);
      const rowspan = Math.max(1, Number(cell.getAttribute("rowspan")) || 1);
      for (let dr = 0; dr < rowspan; dr++) {
        const line = occupied[r + dr];
        if (!line) continue;
        for (let dc = 0; dc < colspan; dc++) line[col + dc] = true;
      }
      col += colspan;
    }
    while (occupied[r]?.[col]) col++;
    return col;
  });
}

/** Note table effective row widths (counting colspan + rowspan). */
function noteTableWidths(table: JSONContent): number[] {
  const rows = table.content ?? [];
  const occupied: boolean[][] = rows.map(() => []);
  return rows.map((row, r) => {
    let col = 0;
    for (const cell of row.content ?? []) {
      while (occupied[r]?.[col]) col++;
      const colspan = Math.max(1, Number(cell.attrs?.colspan) || 1);
      const rowspan = Math.max(1, Number(cell.attrs?.rowspan) || 1);
      for (let dr = 0; dr < rowspan; dr++) {
        const line = occupied[r + dr];
        if (!line) continue;
        for (let dc = 0; dc < colspan; dc++) line[col + dc] = true;
      }
      col += colspan;
    }
    while (occupied[r]?.[col]) col++;
    return col;
  });
}

const firstTableOf = (client: MindClient): JSONContent => {
  const blocks = (readMind(client).toJSON().content ?? []) as JSONContent[];
  return blocks.find((b) => b.type === "table") as JSONContent;
};

async function openNativeNote(rows: readonly (readonly string[])[] = QUAYS) {
  const core = startCore(await createTempDataFolder());
  await core.updateSettings({ user: { authorName: USER, language: "en" } });
  const { id } = await core.createMind({ title: "Table test" });
  const client = await connectToMind(core, id);
  writeMind(
    client,
    (markdownToBlocks(markdownOf(rows)) as JSONContent[]).map((block) =>
      mapped(block, (node) =>
        /^(?:table|paragraph)$/.test(node.type ?? "")
          ? { ...node, attrs: { ...node.attrs, id: crypto.randomUUID() } }
          : node,
      ),
    ),
  );
  await client.settled();
  const undo = withProposalUndo(
    new Y.UndoManager(client.blocks, {
      trackedOrigins: new Set([null, "editor"]),
      captureTimeout: 0,
    }),
  );
  return { core, id, client, undo };
}

async function openWordNote(rows: readonly (readonly string[])[] = QUAYS) {
  const core = startCore(await createTempDataFolder());
  await core.updateSettings({ user: { authorName: USER, language: "en" } });
  const { mindId: id, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile({ body: wordTable(rows.map((r) => [...r])) + paragraph("After.") }),
    { name: "Report.docx", origin: "own" },
  );
  await client.settled();
  const undo = withProposalUndo(
    new Y.UndoManager(client.blocks, {
      trackedOrigins: new Set([null, "editor"]),
      captureTimeout: 0,
    }),
  );
  return { core, id, client, undo };
}

async function exportAll(
  core: ReturnType<typeof startCore>,
  id: string,
  extraDocx: Partial<ExportMindOptions> = {},
) {
  const cleanRes = await core.exportMind(id, { format: "docx", cleanCopy: true });
  const cleanParts = unzip(cleanRes.data);
  const cleanXml = cleanParts.get("word/document.xml")?.toString("utf8") ?? "";
  expect(packageFaults(cleanParts)).toEqual([]);

  const trackedRes = await core.exportMind(id, { format: "docx", ...extraDocx });
  const trackedParts = unzip(trackedRes.data);
  const trackedXml = trackedParts.get("word/document.xml")?.toString("utf8") ?? "";
  expect(packageFaults(trackedParts)).toEqual([]);

  const markdown = new TextDecoder().decode(
    (await core.exportMind(id, { format: "markdown" })).data,
  );
  const html = new TextDecoder().decode((await core.exportMind(id, { format: "html" })).data);
  const sharePage = new TextDecoder().decode(
    (await core.exportMind(id, { format: "share-page" })).data,
  );
  return { cleanXml, trackedXml, markdown, html, sharePage };
}

const WITH_DEPTH = markdownOf([
  ["Quay", "Cost", "Depth"],
  ["North", "1,200", "9m"],
  ["South", "800", "7m"],
]);

const WITH_MIDDLE_DEPTH = markdownOf([
  ["Quay", "Depth", "Cost"],
  ["North", "9m", "1,200"],
  ["South", "7m", "800"],
]);

const WITH_EAST_ROW = markdownOf([
  ["Quay", "Cost"],
  ["North", "1,200"],
  ["South", "800"],
  ["East", "55"],
]);

describe("table suggestions and neighbouring edits (#5192)", () => {
  test.each(["native", "imported"] as const)(
    "1. User adds a row beside an open suggested column (%s): clean copy, HTML/Markdown, and Word tracked changes accepted/rejected are whole",
    async (kind) => {
      const ctx = kind === "native" ? await openNativeNote() : await openWordNote();
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
        await ctx.client.settled();

        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: [
                    ...(block.content ?? []),
                    makeRow([makeCell("East"), makeCell("15"), makeCell("")]),
                  ],
                }
              : block,
          ),
        );
        await ctx.client.settled();

        const { cleanXml, trackedXml, markdown, html, sharePage } = await exportAll(
          ctx.core,
          ctx.id,
        );

        // Clean copy, Markdown and share-page (clean web page) all have 2 cells per row; HTML review has 3.
        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
        expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2, 2]);
        expect(htmlTableWidths(html)).toEqual([3, 3, 3, 3]);
        expect(markdown).toContain("| East | 15 |");
        expect(markdown).not.toContain("Depth");

        // Word with tracked changes: accepting gives 4x3; rejecting Codex gives 4x2 (new row's 3rd cell belongs to Codex!).
        const accepted = wordTableView(trackedXml, () => "accept");
        const rejected = wordTableView(trackedXml, () => "reject");
        expect(accepted.widths).toEqual([3, 3, 3, 3]);
        expect(rejected.widths).toEqual([2, 2, 2, 2]);
        expect(rejected.rows[3]).toEqual(["East", "15"]);

        // Imported Word with trackChanges: true — Reject All returns to 3x2, Accept User + Reject Codex gives 4x2.
        if (kind === "imported") {
          const { trackedXml: tcXml } = await exportAll(ctx.core, ctx.id, { trackChanges: true });
          expect(wordTableView(tcXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
          expect(wordTableView(tcXml, () => "reject").widths).toEqual([2, 2, 2]);
          expect(
            wordTableView(tcXml, (author) => (author === USER ? "accept" : "reject")).widths,
          ).toEqual([2, 2, 2, 2]);
        }

        // Undo removes the added row while keeping the suggested column intact.
        ctx.undo.undo();
        await ctx.client.settled();
        const tableAfterUndo = firstTableOf(ctx.client);
        expect(noteTableWidths(tableAfterUndo)).toEqual([3, 3, 3]);
        expect(pendingProposals(ctx.client.blocks).length).toBeGreaterThan(0);
      } finally {
        ctx.core.close();
      }
    },
  );

  test("1b. User pastes a row (3 cells matching current width) beside an open suggested column, plus Undo", async () => {
    const ctx = await openNativeNote();
    try {
      suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
      await ctx.client.settled();

      // Paste a row copied from another 3-column table (even with text in column 3)
      editMind(ctx.client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: [
                  ...(block.content ?? []).slice(0, 2),
                  makeRow([makeCell("West"), makeCell("640"), makeCell("6m")]),
                  ...(block.content ?? []).slice(2),
                ],
              }
            : block,
        ),
      );
      await ctx.client.settled();

      const { cleanXml, trackedXml, sharePage, html } = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
      expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2, 2]);
      expect(htmlTableWidths(html)).toEqual([3, 3, 3, 3]);
      // HTML review marks the pasted row's 3rd cell as part of the suggestion
      expect(html).toContain('<ins class="change">6m</ins>');
      expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
      const rejected = wordTableView(trackedXml, () => "reject");
      expect(rejected.widths).toEqual([2, 2, 2, 2]);
      expect(rejected.rows[2]).toEqual(["West", "640"]);

      ctx.undo.undo();
      await ctx.client.settled();
      const afterUndo = firstTableOf(ctx.client);
      expect(noteTableWidths(afterUndo)).toEqual([3, 3, 3]);
    } finally {
      ctx.core.close();
    }
  });

  test.each(["native", "imported"] as const)(
    "1c. User adds a row beside a suggested DELETED column (%s), plus Undo",
    async (kind) => {
      const ctx =
        kind === "native"
          ? await openNativeNote([
              ["Quay", "Cost", "Depth"],
              ["North", "1,200", "9m"],
              ["South", "800", "7m"],
            ])
          : await openWordNote([
              ["Quay", "Cost", "Depth"],
              ["North", "1,200", "9m"],
              ["South", "800", "7m"],
            ]);
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: markdownOf(QUAYS) }]);
        await ctx.client.settled();

        // User adds a row leaving the deleted column's cell empty.
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: [
                    ...(block.content ?? []),
                    makeRow([makeCell("East"), makeCell("15"), makeCell("")]),
                  ],
                }
              : block,
          ),
        );
        await ctx.client.settled();

        const { cleanXml, trackedXml, sharePage } = await exportAll(ctx.core, ctx.id);
        // Clean copy keeps pending deletions -> 4x3.
        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
        expect(htmlTableWidths(sharePage)).toEqual([3, 3, 3, 3]);
        // Word with tracked changes: Accept Codex removes the deleted column from ALL 4 rows -> 4x2!
        // Reject Codex keeps all 3 columns -> 4x3!
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([3, 3, 3, 3]);

        ctx.undo.undo();
        await ctx.client.settled();
        const afterUndo = firstTableOf(ctx.client);
        expect(noteTableWidths(afterUndo)).toEqual([3, 3, 3]);
      } finally {
        ctx.core.close();
      }
    },
  );

  test.each(["native", "imported"] as const)(
    "2a. User adds a column while a suggested ROW is open (%s)",
    async (kind) => {
      const ctx = kind === "native" ? await openNativeNote() : await openWordNote();
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_EAST_ROW }]);
        await ctx.client.settled();

        // User adds a 3rd column to every row (including the suggested row).
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: (block.content ?? []).map((row, r) => ({
                    ...row,
                    content: [
                      ...(row.content ?? []),
                      makeCell(r === 0 ? "Notes" : `n${r}`, {
                        header: r === 0 && kind === "native",
                      }),
                    ],
                  })),
                }
              : block,
          ),
        );
        await ctx.client.settled();

        const { cleanXml, trackedXml, sharePage, html } = await exportAll(ctx.core, ctx.id, {
          trackChanges: kind === "imported",
        });

        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([3, 3, 3]);
        expect(htmlTableWidths(sharePage)).toEqual([3, 3, 3]);
        expect(htmlTableWidths(html)).toEqual([3, 3, 3, 3]);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
        if (kind === "native") {
          expect(wordTableView(trackedXml, () => "reject").widths).toEqual([3, 3, 3]);
        } else {
          // Reject All on imported Word with trackChanges: true removes both AI row and User column -> original 3x2.
          expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
          // Reject AI row only -> User's 3-column table stays whole.
          expect(
            wordTableView(trackedXml, (author) => (author === USER ? "accept" : "reject")).widths,
          ).toEqual([3, 3, 3]);
        }

        // Undo removes User column while keeping suggested row.
        ctx.undo.undo();
        await ctx.client.settled();
        const afterUndo = firstTableOf(ctx.client);
        expect(noteTableWidths(afterUndo)).toEqual([2, 2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    },
  );

  test("2b. An older Note that already holds a merged [suggested, normal] cell keeps User words and omits AI words in every copy and on Reject", async () => {
    const ctx = await openNativeNote();
    try {
      suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_MIDDLE_DEPTH }]);
      await ctx.client.settled();

      // Simulate a Note already saved before mixed merges were refused: merge [suggested "9m", normal "1,200"]
      // preserving the real GENERATED_MARK on "9m" and the User's plain "1,200".
      editMind(ctx.client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: (block.content ?? []).map((row, r) => {
                  if (r !== 1) return row;
                  const [first, suggested, normal] = row.content ?? [];
                  if (!first || !suggested || !normal) throw new Error("Missing cells");
                  return {
                    ...row,
                    content: [
                      first,
                      {
                        ...suggested,
                        attrs: { ...suggested.attrs, colspan: 2 },
                        content: [...(suggested.content ?? []), ...(normal.content ?? [])],
                      },
                    ],
                  };
                }),
              }
            : block,
        ),
      );
      await ctx.client.settled();

      const { cleanXml, markdown, html, sharePage } = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
      expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2]);
      expect({
        cleanWordHasAi: cleanXml.includes("9m"),
        markdownHasAi: markdown.includes("9m"),
        shareHasAi: sharePage.includes("9m"),
      }).toEqual({ cleanWordHasAi: false, markdownHasAi: false, shareHasAi: false });
      expect({
        cleanWordHasUser: cleanXml.includes("1,200"),
        markdownHasUser: markdown.includes("1,200"),
        htmlHasUser: html.includes("1,200"),
        shareHasUser: sharePage.includes("1,200"),
      }).toEqual({
        cleanWordHasUser: true,
        markdownHasUser: true,
        htmlHasUser: true,
        shareHasUser: true,
      });

      await resolveChanges(ctx.client, "reject");
      const table = firstTableOf(ctx.client);
      const json = JSON.stringify(table);
      expect(json).not.toContain("9m");
      expect(json).toContain("1,200");
      const widths = noteTableWidths(table);
      expect(widths.every((w) => w === widths[0])).toBe(true);
    } finally {
      ctx.core.close();
    }
  });

  test("2b-split. User splits an ordinary merged cell beside a suggested column (and Undo)", async () => {
    const ctx = await openNativeNote();
    try {
      suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
      await ctx.client.settled();

      // Merge ordinary cells [North, 1,200] -> colspan: 2 beside suggested Depth, then split back.
      editMind(ctx.client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: (block.content ?? []).map((row, r) =>
                  r === 1
                    ? {
                        ...row,
                        content: [
                          makeCell("North 1,200", { colspan: 2 }),
                          (row.content ?? [])[2] as JSONContent,
                        ],
                      }
                    : row,
                ),
              }
            : block,
        ),
      );
      await ctx.client.settled();
      const mergedOut = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(mergedOut.cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
      expect(wordTableView(mergedOut.trackedXml, () => "accept").widths).toEqual([3, 3, 3]);
      expect(wordTableView(mergedOut.trackedXml, () => "reject").widths).toEqual([2, 2, 2]);

      editMind(ctx.client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: (block.content ?? []).map((row, r) =>
                  r === 1
                    ? {
                        ...row,
                        content: [
                          makeCell("North"),
                          makeCell("1,200"),
                          (row.content ?? [])[1] as JSONContent,
                        ],
                      }
                    : row,
                ),
              }
            : block,
        ),
      );
      await ctx.client.settled();

      const { cleanXml, trackedXml, sharePage } = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
      expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2]);
      expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3]);
      expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);

      ctx.undo.undo();
      await ctx.client.settled();
      expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([3, 3, 3]);
      ctx.undo.undo();
      await ctx.client.settled();
      expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([3, 3, 3]);
    } finally {
      ctx.core.close();
    }
  });

  test("2c. Vertical merge (rowspan) in a table with a suggested column + User-added row", async () => {
    const ctx = await openNativeNote();
    try {
      suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
      await ctx.client.settled();

      // Merge row 1 col 0 vertically into row 2 (rowspan: 2), then add row 3.
      editMind(ctx.client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: [
                  (block.content ?? [])[0] as JSONContent,
                  {
                    ...(block.content ?? [])[1],
                    content: ((block.content ?? [])[1]?.content ?? []).map((cell, c) =>
                      c === 0 ? { ...cell, attrs: { ...cell.attrs, rowspan: 2 } } : cell,
                    ),
                  },
                  // Row 2 now has only 2 cells (col 1 and suggested col 2) because col 0 is covered by rowspan!
                  {
                    ...(block.content ?? [])[2],
                    content: ((block.content ?? [])[2]?.content ?? []).slice(1),
                  },
                  // User adds row 3 (col 0 covered by nothing -> 3 cells)
                  makeRow([makeCell("East"), makeCell("15"), makeCell("")]),
                ],
              }
            : block,
        ),
      );
      await ctx.client.settled();

      const { cleanXml, trackedXml, sharePage } = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
      expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2, 2]);
      expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
      expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2, 2]);
    } finally {
      ctx.core.close();
    }
  });

  test("2d. Ordinary vertical merge (rowspan) in a table with an open suggested row", async () => {
    const ctx = await openNativeNote();
    try {
      suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_EAST_ROW }]);
      await ctx.client.settled();

      // Merge ordinary User rows [North (row 1), South (row 2)] col 0 vertically while East (row 3) waits.
      editMind(ctx.client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: (block.content ?? []).map((row, r) =>
                  r === 1
                    ? {
                        ...row,
                        content: (row.content ?? []).map((cell, c) =>
                          c === 0 ? { ...cell, attrs: { ...cell.attrs, rowspan: 2 } } : cell,
                        ),
                      }
                    : r === 2
                      ? { ...row, content: (row.content ?? []).slice(1) }
                      : row,
                ),
              }
            : block,
        ),
      );
      await ctx.client.settled();

      const { cleanXml, sharePage, trackedXml } = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
      expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2]);
      expect(wordTableView(trackedXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
      expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
    } finally {
      ctx.core.close();
    }
  });

  test("2e. User deletes the suggested column's neighbour, then adds a row, then Undo", async () => {
    const ctx = await openNativeNote();
    try {
      suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
      await ctx.client.settled();

      // Delete column 1 ("Cost"), leaving [Quay, (suggested: Depth)], then add a row.
      editMind(ctx.client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: [
                  ...(block.content ?? []).map((row) => ({
                    ...row,
                    content: (row.content ?? []).filter((_, c) => c !== 1),
                  })),
                  makeRow([makeCell("East"), makeCell("")]),
                ],
              }
            : block,
        ),
      );
      await ctx.client.settled();

      const { cleanXml, trackedXml, sharePage } = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(cleanXml, () => "accept").widths).toEqual([1, 1, 1, 1]);
      expect(htmlTableWidths(sharePage)).toEqual([1, 1, 1, 1]);
      expect(wordTableView(trackedXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
      expect(wordTableView(trackedXml, () => "reject").widths).toEqual([1, 1, 1, 1]);

      ctx.undo.undo();
      await ctx.client.settled();
      const afterUndo = firstTableOf(ctx.client);
      expect(noteTableWidths(afterUndo)).toEqual([3, 3, 3]);
    } finally {
      ctx.core.close();
    }
  });

  test("2f. Nested table with open suggested column and User-added row", async () => {
    const core = startCore(await createTempDataFolder());
    await core.updateSettings({ user: { authorName: USER, language: "en" } });
    const { id } = await core.createMind({ title: "Nested" });
    const client = await connectToMind(core, id);
    const req = crypto.randomUUID();
    const prop = { id: crypto.randomUUID(), request: req, kind: "insert" as const };
    const innerTable: JSONContent = {
      type: "table",
      attrs: { id: crypto.randomUUID() },
      content: [
        makeRow([
          makeCell("A", { header: true }),
          makeCell("B", { header: true }),
          makeCell("C", { header: true, proposal: prop }),
        ]),
        makeRow([makeCell("1"), makeCell("2"), makeCell("3", { proposal: prop })]),
        // User added row to inner table
        makeRow([makeCell("4"), makeCell("5"), makeCell("")]),
      ],
    };
    writeMind(client, [
      {
        type: "table",
        attrs: { id: crypto.randomUUID() },
        content: [
          makeRow([makeCell("Outer", { header: true })]),
          makeRow([
            { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [innerTable] },
          ]),
        ],
      },
    ]);
    client.doc.transact(() => {
      client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(req, {
        id: req,
        source: "outside-agent",
        agent: "Codex",
        pairingId: "test",
        createdAt: "2026-12-01T10:00:00.000Z",
      });
    }, "agent");
    await client.settled();

    try {
      const { cleanXml, trackedXml, sharePage } = await exportAll(core, id);
      expect(wordTableView(cleanXml, () => "accept", 1).widths).toEqual([2, 2, 2]);
      expect(htmlTableWidths(sharePage, 1)).toEqual([2, 2, 2]);
      expect(wordTableView(trackedXml, () => "accept", 1).widths).toEqual([3, 3, 3]);
      expect(wordTableView(trackedXml, () => "reject", 1).widths).toEqual([2, 2, 2]);
    } finally {
      core.close();
    }
  });

  test("2g. Header row added above a table with an open suggested column", async () => {
    const ctx = await openNativeNote();
    try {
      suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
      await ctx.client.settled();

      editMind(ctx.client, (blocks) =>
        blocks.map((block) =>
          block.type === "table"
            ? {
                ...block,
                content: [
                  makeRow([
                    makeCell("Group", { header: true }),
                    makeCell("Figure", { header: true }),
                    makeCell("", { header: true }),
                  ]),
                  ...(block.content ?? []),
                ],
              }
            : block,
        ),
      );
      await ctx.client.settled();

      const { cleanXml, trackedXml, sharePage } = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
      expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2, 2]);
      expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
      expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2, 2]);
    } finally {
      ctx.core.close();
    }
  });

  test("2h. Two suggestions from two requests in one table: (i) two columns + added row, (ii) one column + one row", async () => {
    // (i) Request 1 (Codex) adds column Depth; Request 2 (Claude) adds column Notes; User adds row East
    {
      const ctx = await openNativeNote();
      try {
        const req1 = crypto.randomUUID();
        const req2 = crypto.randomUUID();
        const p1 = { id: crypto.randomUUID(), request: req1, kind: "insert" as const };
        const p2 = { id: crypto.randomUUID(), request: req2, kind: "insert" as const };
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: [
                    ...(block.content ?? []).map((row, r) => ({
                      ...row,
                      content: [
                        ...(row.content ?? []),
                        makeCell(r === 0 ? "Depth" : `${r}m`, { header: r === 0, proposal: p1 }),
                        makeCell(r === 0 ? "Notes" : `n${r}`, { header: r === 0, proposal: p2 }),
                      ],
                    })),
                    makeRow([makeCell("East"), makeCell("15"), makeCell(""), makeCell("")]),
                  ],
                }
              : block,
          ),
        );
        ctx.client.doc.transact(() => {
          const map = ctx.client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD);
          map.set(req1, {
            id: req1,
            source: "outside-agent",
            agent: "Codex",
            pairingId: "p1",
            createdAt: "2026-12-01T10:00:00.000Z",
          });
          map.set(req2, {
            id: req2,
            source: "outside-agent",
            agent: "Claude",
            pairingId: "p2",
            createdAt: "2026-12-01T10:01:00.000Z",
          });
        }, "agent");
        await ctx.client.settled();

        const { cleanXml, trackedXml, sharePage } = await exportAll(ctx.core, ctx.id);
        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
        expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2, 2]);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([4, 4, 4, 4]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2, 2]);
        expect(
          wordTableView(trackedXml, (a) => (a === "Codex" ? "accept" : "reject")).widths,
        ).toEqual([3, 3, 3, 3]);
        expect(
          wordTableView(trackedXml, (a) => (a === "Claude" ? "accept" : "reject")).widths,
        ).toEqual([3, 3, 3, 3]);
      } finally {
        ctx.core.close();
      }
    }

    // (ii) Request 1 (Codex) adds column Depth; Request 2 (Claude) adds row East (width 3)
    {
      const ctx = await openNativeNote();
      try {
        const req1 = crypto.randomUUID();
        const req2 = crypto.randomUUID();
        const p1 = { id: crypto.randomUUID(), request: req1, kind: "insert" as const };
        const p2 = { id: crypto.randomUUID(), request: req2, kind: "insert" as const };
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: [
                    ...(block.content ?? []).map((row, r) => ({
                      ...row,
                      content: [
                        ...(row.content ?? []),
                        makeCell(r === 0 ? "Depth" : `${r}m`, { header: r === 0, proposal: p1 }),
                      ],
                    })),
                    makeRow([makeCell("East"), makeCell("15"), makeCell("5m")], p2),
                  ],
                }
              : block,
          ),
        );
        ctx.client.doc.transact(() => {
          const map = ctx.client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD);
          map.set(req1, {
            id: req1,
            source: "outside-agent",
            agent: "Codex",
            pairingId: "p1",
            createdAt: "2026-12-01T10:00:00.000Z",
          });
          map.set(req2, {
            id: req2,
            source: "outside-agent",
            agent: "Claude",
            pairingId: "p2",
            createdAt: "2026-12-01T10:01:00.000Z",
          });
        }, "agent");
        await ctx.client.settled();

        const { cleanXml, trackedXml, sharePage } = await exportAll(ctx.core, ctx.id);
        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
        expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2]);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
        // Accept Claude's row, reject Codex's column -> 4x2 whole table!
        expect(
          wordTableView(trackedXml, (a) => (a === "Claude" ? "accept" : "reject")).widths,
        ).toEqual([2, 2, 2, 2]);
        // Accept Codex's column, reject Claude's row -> 3x3 whole table!
        expect(
          wordTableView(trackedXml, (a) => (a === "Codex" ? "accept" : "reject")).widths,
        ).toEqual([3, 3, 3]);

        // In the Note: rejecting Codex's column alone must also drop the 3rd cell of Claude's open row!
        ctx.client.doc.transact(() => {
          resolveProposals(ctx.client.blocks, (ref) => ref.id === p1.id, "reject");
        }, "editor");
        await ctx.client.settled();
        const table = firstTableOf(ctx.client);
        expect(noteTableWidths(table)).toEqual([2, 2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }
  });

  test("2i. Review edge cases: User-added vertical span, User-deleted column with trackChanges, and preserved imported cellDel", async () => {
    // (i) Imported table + User adds a column vertically merged across two rows with trackChanges: true
    {
      const ctx = await openWordNote();
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: (block.content ?? []).map((row, r) => ({
                    ...row,
                    content:
                      r === 0
                        ? [...(row.content ?? []), makeCell("Notes")]
                        : r === 1
                          ? [...(row.content ?? []), makeCell("Merged", { rowspan: 2 })]
                          : (row.content ?? []),
                  })),
                }
              : block,
          ),
        );
        await ctx.client.settled();
        const { trackedXml } = await exportAll(ctx.core, ctx.id, { trackChanges: true });
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }

    // (ii) Imported table + User accepts AI column deletion -> trackChanges: true restores it on Reject All
    {
      const ctx = await openWordNote([
        ["Quay", "Cost", "Depth"],
        ["North", "1,200", "9m"],
        ["South", "800", "7m"],
      ]);
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: markdownOf(QUAYS) }]);
        await ctx.client.settled();
        await resolveChanges(ctx.client, "accept");
        const { trackedXml } = await exportAll(ctx.core, ctx.id, { trackChanges: true });
        const accepted = wordTableView(trackedXml, () => "accept");
        const rejected = wordTableView(trackedXml, () => "reject");
        expect(accepted.widths).toEqual([2, 2, 2]);
        expect(rejected.widths).toEqual([3, 3, 3]);
        expect(rejected.rows).toEqual([
          ["Quay", "Cost", "Depth"],
          ["North", "1,200", "9m"],
          ["South", "800", "7m"],
        ]);

        // Prepending a new column before A while deleting middle column B still restores [A, B, C] in order on Reject All.
        const prep = await openWordNote([
          ["A", "B", "C"],
          ["1", "2", "3"],
        ]);
        try {
          editMind(prep.client, (blocks) =>
            blocks.map((block) =>
              block.type === "table"
                ? {
                    ...block,
                    content: (block.content ?? []).map((row, r) => ({
                      ...row,
                      content: [
                        makeCell(r === 0 ? "X" : "0"),
                        (row.content ?? [])[0] as JSONContent,
                        (row.content ?? [])[2] as JSONContent,
                      ],
                    })),
                  }
                : block,
            ),
          );
          await prep.client.settled();
          const { trackedXml: prepXml } = await exportAll(prep.core, prep.id, {
            trackChanges: true,
          });
          expect(wordTableView(prepXml, () => "accept").rows).toEqual([
            ["X", "A", "C"],
            ["0", "1", "3"],
          ]);
          expect(wordTableView(prepXml, () => "reject").rows).toEqual([
            ["A", "B", "C"],
            ["1", "2", "3"],
          ]);
        } finally {
          prep.core.close();
        }
      } finally {
        ctx.core.close();
      }
    }

    // (iii) Imported table with another person's w:cellDel survives rebuild when User adds a row
    {
      const core = startCore(await createTempDataFolder());
      await core.updateSettings({ user: { authorName: USER, language: "en" } });
      const withCellDel = wordTable([
        ["Quay", "Cost"],
        ["North", "1,200"],
      ]).replace(
        "<w:tc>",
        '<w:tc><w:tcPr><w:cellDel w:id="99" w:author="Alex" w:date="2026-11-01T00:00:00Z"/></w:tcPr>',
      );
      const { mindId: id, client } = await importWordBytes(
        core,
        await createTempDataFolder(),
        wordFile({ body: withCellDel + paragraph("After.") }),
        { name: "ForeignCellDel.docx", origin: "own" },
      );
      await client.settled();
      try {
        editMind(client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: [
                    ...(block.content ?? []),
                    makeRow([makeCell("South"), makeCell("800")]),
                  ],
                }
              : block,
          ),
        );
        await client.settled();
        const { trackedXml } = await exportAll(core, id);
        expect(trackedXml).toContain('w:cellDel w:id="99" w:author="Alex"');
      } finally {
        core.close();
      }
    }

    // (iv) Re-imported Word file with a tracked inserted column keeps uniform widths when a row is added
    {
      const ctx = await openWordNote();
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: (block.content ?? []).map((row, r) => ({
                    ...row,
                    content: [...(row.content ?? []), makeCell(r === 0 ? "Notes" : `n${r}`)],
                  })),
                }
              : block,
          ),
        );
        await ctx.client.settled();
        const exported = await ctx.core.exportMind(ctx.id, { format: "docx", trackChanges: true });
        const reimported = await importWordBytes(
          ctx.core,
          await createTempDataFolder(),
          Buffer.from(exported.data),
          { name: "RoundTrip.docx", origin: "own" },
        );
        await reimported.client.settled();
        editMind(reimported.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: [
                    ...(block.content ?? []),
                    makeRow([makeCell("East"), makeCell("15"), makeCell("n3")]),
                  ],
                }
              : block,
          ),
        );
        await reimported.client.settled();
        const { trackedXml } = await exportAll(ctx.core, reimported.mindId);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }
  });

  test.each(["native", "imported"] as const)(
    "3. A suggested row keeps the User's added column as the User's own cells (%s)",
    async (kind) => {
      const ctx = kind === "native" ? await openNativeNote() : await openWordNote();
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type !== "table"
              ? block
              : {
                  ...block,
                  content: (block.content ?? []).map((row, r) => ({
                    ...row,
                    content: [
                      ...(row.content ?? []),
                      makeCell(["Notes", "84,458", "35,262"][r] ?? "", {
                        header: kind === "native" && r === 0,
                      }),
                    ],
                  })),
                },
          ),
        );
        await ctx.client.settled();
        suggest(ctx.client, [
          {
            kind: "rewrite",
            at: 0,
            text: markdownOf([
              ["Quay", "Cost", "Notes"],
              ["North", "1,200", "84,458"],
              ["South", "800", "35,262"],
              ["East", "55", "90"],
            ]),
          },
        ]);
        await ctx.client.settled();

        // In the Note: the User's rows and cells ("84,458", "35,262") carry no AI proposal mark.
        const table = firstTableOf(ctx.client);
        const userRows = (table.content ?? []).slice(0, 3);
        const userJson = JSON.stringify(userRows);
        expect(userJson).not.toMatch(/"proposal":\{|"proposalInsert"|"proposalDelete"|"generated"/);
        expect(userJson).toContain("84,458");
        expect(userJson).toContain("35,262");

        // In the Word file: no AI <w:ins> or <w:del> wraps "84,458" or "35,262".
        const { trackedXml } = await exportAll(ctx.core, ctx.id, {
          trackChanges: kind === "imported",
        });
        const aiChanges = [
          ...trackedXml.matchAll(
            /<w:(?:ins|del)\b[^>]*w:author="([^"]*)"[^/>]*>(.*?)<\/w:(?:ins|del)>/gs,
          ),
        ].filter(([, author, words]) => author !== USER && /84,458|35,262/.test(words ?? ""));
        expect(aiChanges).toEqual([]);
      } finally {
        ctx.core.close();
      }
    },
  );

  test("4. WordWalk.checkSums still reports a wrong SUM(ABOVE) when an unrelated cell holds a pending AI insertion", () => {
    const sum =
      "<w:p><w:r><w:instrText> =SUM(ABOVE) </w:instrText></w:r><w:r><w:t>11,111</w:t></w:r></w:p>";
    const unrelated =
      '<w:p><w:ins w:id="8" w:author="Codex" w:date="2026-01-02T00:00:00Z"><w:r><w:t>Note</w:t></w:r></w:ins></w:p>';
    const xmlOf = (note: string) =>
      unzip(
        wordFile({
          body: wordTable([
            ["Item", "Amount"],
            [note, "10,000"],
            ["South", "20,000"],
            ["Total", sum],
          ]),
        }),
      )
        .get("word/document.xml")
        ?.toString("utf8") ?? "";
    const clean = xmlOf("Note");
    const withChange = xmlOf(unrelated);
    const runner = new WordWalk(15400000) as unknown as {
      original: Map<string, Buffer>;
      checkSums(
        parts: Map<string, Buffer>,
        sent: { word: object },
        say: (line: string) => void,
      ): void;
    };
    runner.original = new Map([["word/document.xml", Buffer.from(clean)]]);
    const faults = (xml: string) => {
      const found: string[] = [];
      runner.checkSums(new Map([["word/document.xml", Buffer.from(xml)]]), { word: {} }, (line) =>
        found.push(line),
      );
      return found;
    };
    expect(faults(clean)).toContain("a sum of 10,000 + 20,000 says 11,111");
    expect(faults(withChange)).toContain("a sum of 10,000 + 20,000 says 11,111");
  });

  test.each(["native", "imported"] as const)(
    "5. Walled workbook figure in an open or pre-existing merged suggested cell stays withheld in every export (%s)",
    async (kind) => {
      const ctx = kind === "native" ? await openNativeNote() : await openWordNote();
      const secret = "Confidential workbook clause 914";
      try {
        const source = await createSourceFolder();
        const [document] = await addAndProcess(ctx.core, [
          await writeSourceFile(source, "Private.txt", secret),
        ]);
        if (!document) throw new Error("Document missing");
        const folder = await ctx.core.createLibraryGroup({ name: "Private", description: "" });
        await ctx.core.updateLibraryGroup(folder.id, {
          name: folder.name,
          description: folder.description,
          keepInside: true,
        });
        await ctx.core.assignDocumentGroup(document.id, folder.id);
        const evidence = {
          passageId: "p-secret",
          documentId: document.id,
          documentName: document.name,
          contentHash: document.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: { kind: "page", from: 1, to: 1 },
          quote: secret,
          check: "found",
          checkReason: null,
        };
        const figure: JSONContent = {
          type: "calculatedFigure",
          attrs: {
            id: "private-figure",
            figure: {
              label: "Clause",
              formula: "",
              inputs: [],
              value: secret,
              unit: { kind: "plain" },
              approximate: false,
              shown: secret,
              show: { language: "en", as: null, decimals: null, scale: null },
              literals: [],
              engine: FORMULA_VERSION,
              written: null,
              workbook: {
                cell: {
                  sheet: "Sheet",
                  ref: "A1",
                  label: "Clause",
                  formula: "",
                  value: secret,
                  input: null,
                },
                steps: [],
                formulaCells: 0,
                moreInputs: 0,
                saved: secret,
                savedShown: secret,
                text: { value: secret, citation: evidence },
                changes: [],
                kept: [],
                engine: 1,
              },
            },
          },
        };
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_MIDDLE_DEPTH }]);
        await ctx.client.settled();
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type !== "table"
              ? block
              : {
                  ...block,
                  content: (block.content ?? []).map((row, r) =>
                    r !== 1
                      ? row
                      : {
                          ...row,
                          content: (row.content ?? []).map((cell, c) =>
                            c !== 1
                              ? cell
                              : { ...cell, content: [{ type: "paragraph", content: [figure] }] },
                          ),
                        },
                  ),
                },
          ),
        );
        await ctx.client.settled();
        const check = async (phase: string) => {
          const formats: ExportMindOptions[] = [
            { format: "docx", cleanCopy: true },
            { format: "docx", trackChanges: true },
            { format: "html" },
            { format: "markdown" },
            { format: "share-page" },
          ];
          for (const options of formats) {
            const result = await ctx.core.exportMind(ctx.id, options);
            const text =
              options.format === "docx"
                ? [...unzip(result.data).entries()]
                    .filter(([name]) => name.endsWith(".xml") || name.endsWith(".rels"))
                    .map(([, bytes]) => bytes.toString("utf8"))
                    .join("\n")
                : new TextDecoder().decode(result.data);
            expect(text, `${phase} ${options.format}`).not.toContain(secret);
          }
        };
        await check("unmerged");
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type !== "table"
              ? block
              : {
                  ...block,
                  content: (block.content ?? []).map((row, r) => {
                    if (r !== 1) return row;
                    const [first, suggested, normal] = row.content ?? [];
                    if (!first || !suggested || !normal) throw new Error("Missing cells");
                    return {
                      ...row,
                      content: [
                        first,
                        {
                          ...suggested,
                          attrs: { ...suggested.attrs, colspan: 2 },
                          content: [...(suggested.content ?? []), ...(normal.content ?? [])],
                        },
                      ],
                    };
                  }),
                },
          ),
        );
        await ctx.client.settled();
        await check("merged");
      } finally {
        ctx.core.close();
      }
    },
  );

  test.each(["native", "imported"] as const)(
    "Undo of a deleted row beside an open suggested column aligns Note and Word (%s)",
    async (origin) => {
      const fourRows = [...QUAYS, ["West", "650"]];
      const cellTexts = (row: JSONContent) =>
        (row.content ?? []).map((cell) =>
          (cell.content ?? [])
            .flatMap((p) => (p.content ?? []).map((each) => each.text ?? ""))
            .join(""),
        );

      for (const mode of ["end", "middle"] as const) {
        const ctx =
          origin === "native" ? await openNativeNote(fourRows) : await openWordNote(fourRows);
        try {
          // 1. User deletes the last row ("West", "650").
          editMind(ctx.client, (blocks) =>
            blocks.map((block) =>
              block.type === "table"
                ? { ...block, content: (block.content ?? []).slice(0, -1) }
                : block,
            ),
          );
          await ctx.client.settled();

          // 2. AI suggests adding a 3rd column (either at the end or in the middle).
          suggest(ctx.client, [
            { kind: "rewrite", at: 0, text: mode === "end" ? WITH_DEPTH : WITH_MIDDLE_DEPTH },
          ]);
          await ctx.client.settled();

          // 3. User presses Undo: "West" / "650" returns aligned with the suggested column.
          ctx.undo.undo();
          await ctx.client.settled();

          const afterUndo = firstTableOf(ctx.client);
          expect(noteTableWidths(afterUndo), `${mode} Note widths after Undo`).toEqual([
            3, 3, 3, 3,
          ]);
          const restoredRow = afterUndo.content?.[3];
          expect(restoredRow && cellTexts(restoredRow), `${mode} restored row words`).toEqual(
            mode === "end" ? ["West", "650", ""] : ["West", "", "650"],
          );
          const insertedIndex = mode === "end" ? 2 : 1;
          expect(restoredRow?.content?.[insertedIndex]?.attrs?.[PROPOSAL_ATTRIBUTE]?.kind).toBe(
            "insert",
          );

          // 4. Exports are uniform in clean copy and in Word (accepted, rejected, user kept).
          const { cleanXml, trackedXml } = await exportAll(ctx.core, ctx.id);
          expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
          expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
          expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2, 2]);
          expect(
            wordTableView(trackedXml, (author) => (author === USER ? "accept" : "reject")).widths,
          ).toEqual([2, 2, 2, 2]);
          expect(wordTableView(trackedXml, () => "accept").rows[3]).toEqual(
            mode === "end" ? ["West", "650", ""] : ["West", "", "650"],
          );

          // 5. Accept in Note keeps uniform [3, 3, 3, 3] and restored row's exact words.
          await resolveChanges(ctx.client, "accept");
          const afterAccept = firstTableOf(ctx.client);
          expect(noteTableWidths(afterAccept), `${mode} Note widths after Accept`).toEqual([
            3, 3, 3, 3,
          ]);
          expect(
            afterAccept.content?.[3] && cellTexts(afterAccept.content[3]),
            `${mode} restored row after Accept`,
          ).toEqual(mode === "end" ? ["West", "650", ""] : ["West", "", "650"]);

          // 6. Undo Accept, then Reject in Note gives uniform [2, 2, 2, 2] with exact words.
          ctx.undo.undo();
          await ctx.client.settled();
          await resolveChanges(ctx.client, "reject");
          const afterReject = firstTableOf(ctx.client);
          expect(noteTableWidths(afterReject), `${mode} Note widths after Reject`).toEqual([
            2, 2, 2, 2,
          ]);
          expect(
            afterReject.content?.[3] && cellTexts(afterReject.content[3]),
            `${mode} restored row after Reject`,
          ).toEqual(["West", "650"]);
        } finally {
          ctx.core.close();
        }
      }

      // 7. Undo -> Redo -> Reject column -> Undo brings the row back without an orphaned cell.
      const ctx =
        origin === "native" ? await openNativeNote(fourRows) : await openWordNote(fourRows);
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? { ...block, content: (block.content ?? []).slice(0, -1) }
              : block,
          ),
        );
        await ctx.client.settled();
        const request = suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
        await ctx.client.settled();
        ctx.undo.undo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client)), "step 7 after undo").toEqual([
          3, 3, 3, 3,
        ]);
        ctx.undo.redo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client)), "step 7 after redo").toEqual([3, 3, 3]);
        ctx.client.doc.transact(
          () => resolveProposals(ctx.client.blocks, (ref) => ref.request === request, "reject"),
          "agent",
        );
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client)), "step 7 after reject").toEqual([2, 2, 2]);
        ctx.undo.undo();
        await ctx.client.settled();
        const afterSecondUndo = firstTableOf(ctx.client);
        expect(noteTableWidths(afterSecondUndo), "step 7 after second undo").toEqual([2, 2, 2, 2]);
        expect(afterSecondUndo.content?.[3] && cellTexts(afterSecondUndo.content[3])).toEqual([
          "West",
          "650",
        ]);
      } finally {
        ctx.core.close();
      }
    },
  );

  test.each(["native", "imported"] as const)(
    "Undo and Redo of an added column beside a suggested row keeps Note and Word aligned (%s)",
    async (origin) => {
      const cellTexts = (row: JSONContent) =>
        (row.content ?? []).map((cell) =>
          (cell.content ?? [])
            .flatMap((p) => (p.content ?? []).map((each) => each.text ?? ""))
            .join(""),
        );

      for (const mode of ["end", "middle"] as const) {
        const ctx = origin === "native" ? await openNativeNote() : await openWordNote();
        try {
          // 1. User adds a column (end or middle).
          editMind(ctx.client, (blocks) =>
            blocks.map((block) =>
              block.type !== "table"
                ? block
                : {
                    ...block,
                    content: (block.content ?? []).map((row, r) => {
                      const cells = row.content ?? [];
                      const added = makeCell(r === 0 ? "Notes" : `n${r}`, {
                        header: origin === "native" && r === 0,
                      });
                      return {
                        ...row,
                        content:
                          mode === "end"
                            ? [...cells, added]
                            : [cells[0] as JSONContent, added, ...cells.slice(1)],
                      };
                    }),
                  },
            ),
          );
          await ctx.client.settled();

          // 2. AI suggests adding a 4th row matching the 3-column table.
          const withRow =
            mode === "end"
              ? markdownOf([
                  ["Quay", "Cost", "Notes"],
                  ["North", "1,200", "n1"],
                  ["South", "800", "n2"],
                  ["East", "55", "n3"],
                ])
              : markdownOf([
                  ["Quay", "Notes", "Cost"],
                  ["North", "n1", "1,200"],
                  ["South", "n2", "800"],
                  ["East", "n3", "55"],
                ]);
          suggest(ctx.client, [{ kind: "rewrite", at: 0, text: withRow }]);
          await ctx.client.settled();

          // 3. Undo removes the User's column AND drops the matching cell from the AI-suggested row.
          ctx.undo.undo();
          await ctx.client.settled();
          const afterUndo = firstTableOf(ctx.client);
          expect(noteTableWidths(afterUndo), `${mode} Note widths after Undo`).toEqual([
            2, 2, 2, 2,
          ]);
          expect(afterUndo.content?.[3] && cellTexts(afterUndo.content[3])).toEqual(["East", "55"]);

          const { cleanXml, trackedXml } = await exportAll(ctx.core, ctx.id, {
            trackChanges: origin === "imported",
          });
          expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
          expect(wordTableView(trackedXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
          expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
          expect(
            wordTableView(trackedXml, (author) => (author === USER ? "accept" : "reject")).widths,
          ).toEqual([2, 2, 2]);

          // 4. Redo restores the column AND pads the AI-suggested row back to width 3.
          ctx.undo.redo();
          await ctx.client.settled();
          const afterRedo = firstTableOf(ctx.client);
          expect(noteTableWidths(afterRedo), `${mode} Note widths after Redo`).toEqual([
            3, 3, 3, 3,
          ]);
          expect(afterRedo.content?.[3] && cellTexts(afterRedo.content[3])).toEqual(
            mode === "end" ? ["East", "55", ""] : ["East", "", "55"],
          );
          const redoExports = await exportAll(ctx.core, ctx.id, {
            trackChanges: origin === "imported",
          });
          expect(wordTableView(redoExports.cleanXml, () => "accept").widths).toEqual([3, 3, 3]);
          expect(wordTableView(redoExports.trackedXml, () => "accept").widths).toEqual([
            3, 3, 3, 3,
          ]);
          expect(wordTableView(redoExports.trackedXml, () => "reject").widths).toEqual(
            origin === "imported" ? [2, 2, 2] : [3, 3, 3],
          );

          // 5. Undo again, then Accept and Reject both leave uniform tables.
          ctx.undo.undo();
          await ctx.client.settled();
          await resolveChanges(ctx.client, "accept");
          expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([2, 2, 2, 2]);
          ctx.undo.undo();
          await ctx.client.settled();
          await resolveChanges(ctx.client, "reject");
          expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([2, 2, 2]);
        } finally {
          ctx.core.close();
        }
      }

      // 6. Accept or Reject of the suggested row in between adding the column and pressing Undo.
      for (const between of ["accept-editor", "accept-agent", "reject-editor"] as const) {
        const ctx = origin === "native" ? await openNativeNote() : await openWordNote();
        try {
          editMind(ctx.client, (blocks) =>
            blocks.map((block) =>
              block.type !== "table"
                ? block
                : {
                    ...block,
                    content: (block.content ?? []).map((row, r) => ({
                      ...row,
                      content: [
                        ...(row.content ?? []),
                        makeCell(r === 0 ? "Notes" : `n${r}`, {
                          header: origin === "native" && r === 0,
                        }),
                      ],
                    })),
                  },
            ),
          );
          await ctx.client.settled();
          const req = suggest(ctx.client, [
            {
              kind: "rewrite",
              at: 0,
              text: markdownOf([
                ["Quay", "Cost", "Notes"],
                ["North", "1,200", "n1"],
                ["South", "800", "n2"],
                ["East", "55", "n3"],
              ]),
            },
          ]);
          await ctx.client.settled();
          if (between === "accept-editor") {
            await resolveChanges(ctx.client, "accept");
            ctx.undo.undo(); // undoes Accept
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} undo 1`).toEqual([
              3, 3, 3, 3,
            ]);
            ctx.undo.undo(); // undoes added column
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} undo 2`).toEqual([
              2, 2, 2, 2,
            ]);
            ctx.undo.redo(); // redoes added column
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} redo 1`).toEqual([
              3, 3, 3, 3,
            ]);
            ctx.undo.redo(); // redoes Accept
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} redo 2`).toEqual([
              3, 3, 3, 3,
            ]);
          } else if (between === "accept-agent") {
            ctx.client.doc.transact(
              () => resolveProposals(ctx.client.blocks, (ref) => ref.request === req, "accept"),
              "agent",
            );
            await ctx.client.settled();
            ctx.undo.undo();
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} undo`).toEqual([
              2, 2, 2, 2,
            ]);
            ctx.undo.redo();
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} redo`).toEqual([
              3, 3, 3, 3,
            ]);
          } else {
            await resolveChanges(ctx.client, "reject");
            ctx.undo.undo(); // undoes Reject -> restores proposed row
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} undo 1`).toEqual([
              3, 3, 3, 3,
            ]);
            ctx.undo.undo(); // undoes added column -> trims proposed row
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} undo 2`).toEqual([
              2, 2, 2, 2,
            ]);
            ctx.undo.redo(); // redoes added column -> pads proposed row
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} redo 1`).toEqual([
              3, 3, 3, 3,
            ]);
            ctx.undo.redo(); // redoes Reject -> removes proposed row
            await ctx.client.settled();
            expect(noteTableWidths(firstTableOf(ctx.client)), `${between} redo 2`).toEqual([
              3, 3, 3,
            ]);
          }
        } finally {
          ctx.core.close();
        }
      }
    },
  );

  test.each(["native", "imported"] as const)(
    "Undo and Redo of a removed column beside a suggested row keeps Note and Word aligned (%s)",
    async (origin) => {
      const threeCols = [
        ["Quay", "Cost", "Depth"],
        ["North", "1,200", "9m"],
        ["South", "800", "7m"],
      ];
      const cellTexts = (row: JSONContent) =>
        (row.content ?? []).map((cell) =>
          (cell.content ?? [])
            .flatMap((p) => (p.content ?? []).map((each) => each.text ?? ""))
            .join(""),
        );

      for (const removeAt of [2, 1] as const) {
        const ctx =
          origin === "native" ? await openNativeNote(threeCols) : await openWordNote(threeCols);
        try {
          // 1. User deletes column 2 ("Depth") or column 1 ("Cost").
          editMind(ctx.client, (blocks) =>
            blocks.map((block) =>
              block.type !== "table"
                ? block
                : {
                    ...block,
                    content: (block.content ?? []).map((row) => ({
                      ...row,
                      content: (row.content ?? []).filter((_, c) => c !== removeAt),
                    })),
                  },
            ),
          );
          await ctx.client.settled();

          // 2. AI suggests adding a 4th row to the 2-column table.
          const withRow =
            removeAt === 2
              ? markdownOf([
                  ["Quay", "Cost"],
                  ["North", "1,200"],
                  ["South", "800"],
                  ["East", "55"],
                ])
              : markdownOf([
                  ["Quay", "Depth"],
                  ["North", "9m"],
                  ["South", "7m"],
                  ["East", "5m"],
                ]);
          suggest(ctx.client, [{ kind: "rewrite", at: 0, text: withRow }]);
          await ctx.client.settled();

          // 3. Undo restores the removed column AND pads the AI-suggested row at that column.
          ctx.undo.undo();
          await ctx.client.settled();
          const afterUndo = firstTableOf(ctx.client);
          expect(noteTableWidths(afterUndo), `col ${removeAt} after Undo`).toEqual([3, 3, 3, 3]);
          expect(afterUndo.content?.[3] && cellTexts(afterUndo.content[3])).toEqual(
            removeAt === 2 ? ["East", "55", ""] : ["East", "", "5m"],
          );

          const { cleanXml, trackedXml } = await exportAll(ctx.core, ctx.id, {
            trackChanges: origin === "imported",
          });
          expect(wordTableView(cleanXml, () => "accept").widths).toEqual([3, 3, 3]);
          expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
          expect(wordTableView(trackedXml, () => "reject").widths).toEqual([3, 3, 3]);

          // 4. Redo removes the column again AND drops the padded cell from the AI-suggested row.
          ctx.undo.redo();
          await ctx.client.settled();
          const afterRedo = firstTableOf(ctx.client);
          expect(noteTableWidths(afterRedo), `col ${removeAt} after Redo`).toEqual([2, 2, 2, 2]);
          expect(afterRedo.content?.[3] && cellTexts(afterRedo.content[3])).toEqual(
            removeAt === 2 ? ["East", "55"] : ["East", "5m"],
          );
        } finally {
          ctx.core.close();
        }
      }
    },
  );

  test("Mirror cases: row Undo/Redo across accepted or rejected suggested columns stays aligned", async () => {
    const fourRows = [...QUAYS, ["West", "650"]];
    const fourRows3 = [
      ["Quay", "Cost", "Depth"],
      ["North", "1,200", "9m"],
      ["South", "800", "7m"],
      ["West", "650", "5m"],
    ];

    // (a) Row added -> AI suggests column with filled text -> Undo -> Column rejected (agent) -> Redo drops filled cell.
    {
      const ctx = await openNativeNote();
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: [...(block.content ?? []), makeRow([makeCell("East"), makeCell("55")])],
                }
              : block,
          ),
        );
        await ctx.client.settled();
        const req = suggest(ctx.client, [
          {
            kind: "rewrite",
            at: 0,
            text: markdownOf([
              ["Quay", "Cost", "Depth"],
              ["North", "1,200", "9m"],
              ["South", "800", "7m"],
              ["East", "55", "5m"],
            ]),
          },
        ]);
        await ctx.client.settled();
        ctx.undo.undo();
        await ctx.client.settled();
        ctx.client.doc.transact(
          () => resolveProposals(ctx.client.blocks, (ref) => ref.request === req, "reject"),
          "agent",
        );
        await ctx.client.settled();
        ctx.undo.redo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([2, 2, 2, 2]);
        expect(pendingProposals(ctx.client.blocks)).toEqual([]);
        const { cleanXml, trackedXml } = await exportAll(ctx.core, ctx.id);
        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }

    // (b) Row added -> AI suggests column -> Undo -> Column accepted (agent) -> Redo clears stale cell proposal.
    {
      const ctx = await openNativeNote();
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: [...(block.content ?? []), makeRow([makeCell("East"), makeCell("55")])],
                }
              : block,
          ),
        );
        await ctx.client.settled();
        const req = suggest(ctx.client, [
          {
            kind: "rewrite",
            at: 0,
            text: markdownOf([
              ["Quay", "Cost", "Depth"],
              ["North", "1,200", "9m"],
              ["South", "800", "7m"],
              ["East", "55", "5m"],
            ]),
          },
        ]);
        await ctx.client.settled();
        ctx.undo.undo();
        await ctx.client.settled();
        ctx.client.doc.transact(
          () => resolveProposals(ctx.client.blocks, (ref) => ref.request === req, "accept"),
          "agent",
        );
        await ctx.client.settled();
        ctx.undo.redo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([3, 3, 3, 3]);
        expect(pendingProposals(ctx.client.blocks)).toEqual([]);
      } finally {
        ctx.core.close();
      }
    }

    // (c) Row deleted -> AI suggests column -> Column accepted (agent) -> Undo pads restored row -> Redo.
    {
      const ctx = await openNativeNote(fourRows);
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? { ...block, content: (block.content ?? []).slice(0, -1) }
              : block,
          ),
        );
        await ctx.client.settled();
        const req = suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
        await ctx.client.settled();
        ctx.client.doc.transact(
          () => resolveProposals(ctx.client.blocks, (ref) => ref.request === req, "accept"),
          "agent",
        );
        await ctx.client.settled();
        ctx.undo.undo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([3, 3, 3, 3]);
        ctx.undo.redo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([3, 3, 3]);
      } finally {
        ctx.core.close();
      }
    }

    // (d) Row deleted -> AI suggests deleting column -> Deletion accepted (agent) -> Undo trims restored row -> Redo.
    {
      const ctx = await openNativeNote(fourRows3);
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? { ...block, content: (block.content ?? []).slice(0, -1) }
              : block,
          ),
        );
        await ctx.client.settled();
        const req = suggest(ctx.client, [{ kind: "rewrite", at: 0, text: markdownOf(QUAYS) }]);
        await ctx.client.settled();
        ctx.client.doc.transact(
          () => resolveProposals(ctx.client.blocks, (ref) => ref.request === req, "accept"),
          "agent",
        );
        await ctx.client.settled();
        ctx.undo.undo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([2, 2, 2, 2]);
        ctx.undo.redo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }

    // (e) Row deleted -> AI suggests deleting column (still open) -> Undo keeps 4x3 and exports cleanly.
    {
      const ctx = await openWordNote(fourRows3);
      try {
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? { ...block, content: (block.content ?? []).slice(0, -1) }
              : block,
          ),
        );
        await ctx.client.settled();
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: markdownOf(QUAYS) }]);
        await ctx.client.settled();
        ctx.undo.undo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([3, 3, 3, 3]);
        const { cleanXml, trackedXml } = await exportAll(ctx.core, ctx.id);
        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([3, 3, 3, 3]);
        await resolveChanges(ctx.client, "reject");
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([3, 3, 3, 3]);
      } finally {
        ctx.core.close();
      }
    }

    // (f) Suggested column rejected (editor) -> AI suggests row -> Undo restores column with proposal attr on the AI row too.
    {
      const ctx = await openNativeNote();
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
        await ctx.client.settled();
        await resolveChanges(ctx.client, "reject");
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([2, 2, 2]);
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_EAST_ROW }]);
        await ctx.client.settled();
        ctx.undo.undo(); // undoes Reject of Depth column
        await ctx.client.settled();
        const afterUndo = firstTableOf(ctx.client);
        expect(noteTableWidths(afterUndo)).toEqual([3, 3, 3, 3]);
        expect(afterUndo.content?.[3]?.content?.[2]?.attrs?.[PROPOSAL_ATTRIBUTE]?.kind).toBe(
          "insert",
        );
        const { cleanXml, trackedXml } = await exportAll(ctx.core, ctx.id);
        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3, 3]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
        ctx.undo.redo(); // redoes Reject of Depth column -> drops col 2 from AI row too
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([2, 2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }

    // (g) Table with colspan/rowspan: column added -> AI suggests row -> Undo -> Redo stays aligned.
    {
      const ctx = await openNativeNote([
        ["Quay", "Cost", "Depth"],
        ["North", "1,200", "9m"],
        ["South", "800", "7m"],
      ]);
      try {
        // Merge header [Quay, Cost] (colspan=2) and row 1..2 col 0 (rowspan=2).
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type !== "table"
              ? block
              : {
                  ...block,
                  content: [
                    makeRow([
                      makeCell("Group", { header: true, colspan: 2 }),
                      makeCell("Depth", { header: true }),
                    ]),
                    makeRow([makeCell("Port", { rowspan: 2 }), makeCell("1,200"), makeCell("9m")]),
                    makeRow([makeCell("800"), makeCell("7m")]),
                  ],
                },
          ),
        );
        await ctx.client.settled();
        // User adds 4th column.
        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type !== "table"
              ? block
              : {
                  ...block,
                  content: (block.content ?? []).map((row, r) => ({
                    ...row,
                    content: [
                      ...(row.content ?? []),
                      makeCell(r === 0 ? "Notes" : `n${r}`, { header: r === 0 }),
                    ],
                  })),
                },
          ),
        );
        await ctx.client.settled();
        // AI suggests a 4th row (width 4).
        const req = crypto.randomUUID();
        const prop = { id: crypto.randomUUID(), request: req, kind: "insert" as const };
        ctx.client.doc.transact(() => {
          const table = ctx.client.blocks
            .toArray()
            .find(
              (el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table",
            );
          if (!table) throw new Error("Missing table");
          const row = new Y.XmlElement("tableRow");
          (row as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
            PROPOSAL_ATTRIBUTE,
            prop,
          );
          for (const text of ["East", "55", "5m", "n3"]) {
            const cell = new Y.XmlElement("tableCell");
            (cell as unknown as Y.XmlElement<Record<string, number>>).setAttribute("colspan", 1);
            (cell as unknown as Y.XmlElement<Record<string, number>>).setAttribute("rowspan", 1);
            const p = new Y.XmlElement("paragraph");
            p.insert(0, [new Y.XmlText(text)]);
            cell.insert(0, [p]);
            row.insert(row.length, [cell]);
          }
          table.insert(table.length, [row]);
          ctx.client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(req, {
            id: req,
            source: "outside-agent",
            agent: "Codex",
            pairingId: "test",
            createdAt: "2026-12-01T10:00:00.000Z",
          });
        }, "agent");
        await ctx.client.settled();
        ctx.undo.undo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([3, 3, 3, 3]);
        ctx.undo.redo();
        await ctx.client.settled();
        expect(noteTableWidths(firstTableOf(ctx.client))).toEqual([4, 4, 4, 4]);
      } finally {
        ctx.core.close();
      }
    }
  });
});
