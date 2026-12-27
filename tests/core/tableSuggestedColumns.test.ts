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
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, readMind, resolveChanges, writeMind } from "../helpers/minds";
import { packageFaults } from "../helpers/sentPackage";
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

  test("2b. User merges horizontally across a suggested column in BOTH directions ([normal, suggested] and [suggested, normal])", async () => {
    // Direction 1: [normal, suggested] -> colspan: 2 on normal cell (no proposal attr)
    {
      const ctx = await openNativeNote();
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
        await ctx.client.settled();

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
                            (row.content ?? [])[0] as JSONContent,
                            makeCell("1,200 9m", { colspan: 2 }),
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

        await resolveChanges(ctx.client, "reject");
        const table = firstTableOf(ctx.client);
        expect(noteTableWidths(table)).toEqual([2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }

    // Direction 2: [suggested, normal] -> merged cell inherits proposal: insert + colspan: 2
    {
      const ctx = await openNativeNote();
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_MIDDLE_DEPTH }]);
        await ctx.client.settled();

        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: (block.content ?? []).map((row, r) => {
                    if (r !== 1) return row;
                    const [c0, c1] = row.content ?? [];
                    const inheritedProposal = c1?.attrs?.[PROPOSAL_ATTRIBUTE];
                    return {
                      ...row,
                      content: [
                        c0 as JSONContent,
                        makeCell("9m 1,200", { colspan: 2, proposal: inheritedProposal }),
                      ],
                    };
                  }),
                }
              : block,
          ),
        );
        await ctx.client.settled();

        const { cleanXml, trackedXml, sharePage } = await exportAll(ctx.core, ctx.id);
        expect(wordTableView(cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
        expect(cleanXml).toContain("1,200");
        expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2]);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);

        await resolveChanges(ctx.client, "reject");
        const table = firstTableOf(ctx.client);
        expect(noteTableWidths(table)).toEqual([2, 2, 2]);
        expect(JSON.stringify(table)).toContain("1,200");
      } finally {
        ctx.core.close();
      }
    }
  });

  test("2b-split. User splits a merged cell across a suggested column (and Undo)", async () => {
    const ctx = await openNativeNote();
    try {
      suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_DEPTH }]);
      await ctx.client.settled();

      // Merge [Cost, Depth] in row 1 -> colspan: 2, then split back -> two cells (2nd cell has no proposal attr!)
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
                          (row.content ?? [])[0] as JSONContent,
                          makeCell("1,200 9m", { colspan: 2 }),
                        ],
                      }
                    : row,
                ),
              }
            : block,
        ),
      );
      await ctx.client.settled();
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
                          (row.content ?? [])[0] as JSONContent,
                          makeCell("1,200"),
                          makeCell("9m"),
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

      // Undo split restores the merged cell; second Undo restores the original 3-cell row.
      ctx.undo.undo();
      await ctx.client.settled();
      const afterSplitUndo = await exportAll(ctx.core, ctx.id);
      expect(wordTableView(afterSplitUndo.cleanXml, () => "accept").widths).toEqual([2, 2, 2]);
      expect(wordTableView(afterSplitUndo.trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
      ctx.undo.undo();
      await ctx.client.settled();
      const afterMergeUndo = firstTableOf(ctx.client);
      expect(noteTableWidths(afterMergeUndo)).toEqual([3, 3, 3]);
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

  test("2d. Vertical merge (rowspan) across a suggested ROW (both [normal above, suggested below] and [suggested above, normal below])", async () => {
    // [normal above (row 2), suggested below (row 3)]
    {
      const ctx = await openNativeNote();
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: WITH_EAST_ROW }]);
        await ctx.client.settled();

        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: (block.content ?? []).map((row, r) =>
                    r === 2
                      ? {
                          ...row,
                          content: (row.content ?? []).map((cell, c) =>
                            c === 0 ? { ...cell, attrs: { ...cell.attrs, rowspan: 2 } } : cell,
                          ),
                        }
                      : r === 3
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
        expect(sharePage).not.toContain('rowspan="2"');
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }

    // [suggested above (row 1), normal below (row 2)]
    {
      const ctx = await openNativeNote();
      try {
        // Insert a suggested row between North and South, then merge col 0 of suggested row down into South.
        const withMid = markdownOf([
          ["Quay", "Cost"],
          ["North", "1,200"],
          ["Mid", "900"],
          ["South", "800"],
        ]);
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: withMid }]);
        await ctx.client.settled();

        editMind(ctx.client, (blocks) =>
          blocks.map((block) =>
            block.type === "table"
              ? {
                  ...block,
                  content: (block.content ?? []).map((row, r) =>
                    r === 2
                      ? {
                          ...row,
                          content: (row.content ?? []).map((cell, c) =>
                            c === 0 ? { ...cell, attrs: { ...cell.attrs, rowspan: 2 } } : cell,
                          ),
                        }
                      : r === 3
                        ? { ...row, content: (row.content ?? []).slice(1) }
                        : row,
                  ),
                }
              : block,
          ),
        );
        await ctx.client.settled();

        const { cleanXml, sharePage, trackedXml } = await exportAll(ctx.core, ctx.id);
        // Clean copy omits suggested row 2, so South (row 3) must get its col 0 placeholder -> width 2, 800 stays in col 1!
        const cleanView = wordTableView(cleanXml, () => "accept");
        expect(cleanView.widths).toEqual([2, 2, 2]);
        expect(cleanView.rows[2]).toEqual(["", "800"]);
        expect(htmlTableWidths(sharePage)).toEqual([2, 2, 2]);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([2, 2, 2, 2]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
      } finally {
        ctx.core.close();
      }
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

  test("2i. Review edge cases: 2x2 merged cell across suggested column, User-added vertical span, merged cell across deleted column, and preserved imported cellDel", async () => {
    // (i) colspan=2 + rowspan=2 spanning a suggested inserted column -> continuation row also gets tcPrChange
    for (const kind of ["native", "imported"] as const) {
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
                    (block.content ?? [])[0] as JSONContent,
                    {
                      ...(block.content ?? [])[1],
                      content: [
                        ((block.content ?? [])[1]?.content ?? [])[0] as JSONContent,
                        makeCell("1,200 9m", { colspan: 2, rowspan: 2 }),
                      ],
                    },
                    {
                      ...(block.content ?? [])[2],
                      content: [((block.content ?? [])[2]?.content ?? [])[0] as JSONContent],
                    },
                  ],
                }
              : block,
          ),
        );
        await ctx.client.settled();
        const { trackedXml } = await exportAll(ctx.core, ctx.id);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([3, 3, 3]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([2, 2, 2]);
      } finally {
        ctx.core.close();
      }
    }

    // (ii) Imported table + User adds a column vertically merged across two rows with trackChanges: true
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

    // (iii) Horizontal merge across an up-to-date suggested DELETED column -> Accept [2,2,2], Reject [3,3,3]
    {
      const ctx = await openNativeNote([
        ["Quay", "Cost", "Depth"],
        ["North", "1,200", ""],
        ["South", "800", "7m"],
      ]);
      try {
        suggest(ctx.client, [{ kind: "rewrite", at: 0, text: markdownOf(QUAYS) }]);
        await ctx.client.settled();
        // Merge [Cost (normal), Depth (empty, deleted)] in row 1 (deletion target stays intact)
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
                            (row.content ?? [])[0] as JSONContent,
                            makeCell("1,200", { colspan: 2 }),
                          ],
                        }
                      : row,
                  ),
                }
              : block,
          ),
        );
        await ctx.client.settled();
        const { trackedXml } = await exportAll(ctx.core, ctx.id);
        expect(wordTableView(trackedXml, () => "accept").widths).toEqual([2, 2, 2]);
        expect(wordTableView(trackedXml, () => "reject").widths).toEqual([3, 3, 3]);
      } finally {
        ctx.core.close();
      }
    }

    // (iv) Imported table with another person's w:cellDel survives rebuild when User adds a row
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
  });
});
