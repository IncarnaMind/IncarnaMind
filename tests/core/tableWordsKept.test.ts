/**
 * Words the User typed in a table are never silently dropped by Reject, omitted from clean
 * copies/Markdown, or lost in Word padding cells.
 *
 * Default CI runs ~250-300 random steps across 15 tables; Nightly sets TABLE_WORDS_RUNS=120
 * (2,500+ steps) beside `sent-files`.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  ChangeRefused,
  HeldParagraph,
  namedNote,
  proposeNamed,
} from "../../src/core/agents/proposals";
import { MIND_PROPOSAL_REQUESTS_FIELD, PROPOSAL_ATTRIBUTE } from "../../src/core/api";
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
import { random } from "../helpers/random";
import { paragraph, wordFile, table as wordTable } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const NAMED = {
  citation: () => null,
  waiting: "",
  busy: "",
  yours: "",
};
const USER = "Robin Vale";
const TOKEN_RE = /\b([UA])(\d+)_(H\d+)\b/g;

function makeCell(
  text: string,
  opts: { header?: boolean; colspan?: number; rowspan?: number } = {},
): JSONContent {
  return {
    type: opts.header ? "tableHeader" : "tableCell",
    attrs: { colspan: opts.colspan ?? 1, rowspan: opts.rowspan ?? 1 },
    content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
  };
}

function makeRow(cells: JSONContent[]): JSONContent {
  return { type: "tableRow", content: cells };
}

function cellText(cell: JSONContent): string {
  const out: string[] = [];
  const visit = (n: JSONContent) => {
    if (n.type === "text" && n.text) out.push(n.text);
    for (const c of n.content ?? []) visit(c);
  };
  visit(cell);
  return out.join(" ").trim();
}

function firstTable(client: MindClient): JSONContent {
  const table = (readMind(client).toJSON().content ?? []).find(
    (b: JSONContent) => b.type === "table",
  );
  if (!table) throw new Error("Expected a table in Note");
  return table;
}

function rowsText(table: JSONContent): string[][] {
  return (table.content ?? []).map((row) => (row.content ?? []).map(cellText));
}

function tableAsMarkdown(rows: readonly (readonly string[])[]): string {
  const [head = [], ...rest] = rows;
  return [head, head.map(() => "---"), ...rest].map((r) => `| ${r.join(" | ")} |`).join("\n");
}

function suggestTable(
  client: MindClient,
  nextRows: readonly (readonly string[])[],
  own?: { requests: ReadonlySet<string> },
): string {
  const note = namedNote(client.blocks, NAMED, own ? { ownPending: own } : {});
  const entry = [...note.tables.entries()][0];
  if (!entry) throw new Error("No table in namedNote");
  const [blockId] = entry;
  const at = note.paragraphs.findIndex((p) => p.blockId === blockId);
  const request = crypto.randomUUID();
  client.doc.transact(() => {
    proposeNamed(client.blocks, note, [{ kind: "rewrite", at, text: tableAsMarkdown(nextRows) }], {
      ...optionsWith(() => crypto.randomUUID()),
      request,
      ...(own ? { own } : {}),
    });
    client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
      id: request,
      source: "outside-agent",
      agent: "Codex",
      pairingId: "test",
      createdAt: "2026-12-01T10:00:00.000Z",
    });
  }, "agent");
  return request;
}

function docXmlText(bytes: Uint8Array): string {
  return unzip(bytes).get("word/document.xml")?.toString("utf8") ?? "";
}

function xmlTableRows(xml: string, decision: (author: string) => "accept" | "reject"): string[][] {
  const root = parseXml(xml);
  const tbl = descendants(root, "w:tbl")[0];
  if (!tbl) return [];
  const textIn = (node: XmlElement): string => {
    let out = "";
    const visit = (el: XmlElement) => {
      if (/^w:(?:pPr|rPr|tcPr|trPr)$/.test(el.name)) return;
      if (el.name === "w:ins" && decision(el.attrs["w:author"] ?? "") === "reject") return;
      if (el.name === "w:del" && decision(el.attrs["w:author"] ?? "") === "accept") return;
      if (el.name === "w:p") {
        if (out.length > 0 && !out.endsWith(" ")) out += " ";
        for (const c of elements(el)) visit(c);
        return;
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
  const out: string[][] = [];
  for (const tr of elements(tbl).filter((e) => e.name === "w:tr")) {
    const trPr = child(tr, "w:trPr");
    const trIns = trPr && child(trPr, "w:ins");
    const trDel = trPr && child(trPr, "w:del");
    if (trIns && decision(trIns.attrs["w:author"] ?? "") === "reject") continue;
    if (trDel && decision(trDel.attrs["w:author"] ?? "") === "accept") continue;
    const row: string[] = [];
    for (const tc of elements(tr).filter((e) => e.name === "w:tc")) {
      const tcPr = child(tc, "w:tcPr");
      const ci = tcPr && child(tcPr, "w:cellIns");
      const cd = tcPr && child(tcPr, "w:cellDel");
      if (ci && decision(ci.attrs["w:author"] ?? "") === "reject") continue;
      if (cd && decision(cd.attrs["w:author"] ?? "") === "accept") continue;
      row.push(textIn(tc));
    }
    out.push(row);
  }
  return out;
}

async function openTableNote(
  rows: readonly (readonly string[])[],
  kind: "native" | "word" | "wordShort",
) {
  const core = startCore(await createTempDataFolder());
  await core.updateSettings({ user: { authorName: USER, language: "en" } });
  let id: string;
  let client: MindClient;
  if (kind === "native") {
    id = (await core.createMind({ title: "Table words kept" })).id;
    client = await connectToMind(core, id);
    writeMind(client, [
      {
        type: "table",
        attrs: { id: crypto.randomUUID() },
        content: rows.map((row, r) =>
          makeRow(row.map((cell) => makeCell(cell, { header: r === 0 }))),
        ),
      },
    ]);
  } else {
    const wordRows =
      kind === "wordShort" && rows.length >= 2
        ? [...rows.slice(0, -1).map((r) => [...r]), (rows.at(-1) ?? []).slice(0, -1)]
        : rows.map((r) => [...r]);
    const body =
      kind === "wordShort"
        ? `<w:tbl><w:tblPr/><w:tblGrid>${(rows[0] ?? []).map(() => '<w:gridCol w:w="2400"/>').join("")}</w:tblGrid>${wordRows
            .map(
              (r) =>
                `<w:tr>${r.map((c) => `<w:tc><w:p><w:r><w:t>${c}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`,
            )
            .join("")}</w:tbl>${paragraph("After.")}`
        : wordTable(wordRows) + paragraph("After.");
    const imported = await importWordBytes(core, await createTempDataFolder(), wordFile({ body }), {
      name: "Report.docx",
      origin: "own",
    });
    id = imported.mindId;
    client = imported.client;
  }
  await client.settled();
  const undo = withProposalUndo(
    new Y.UndoManager(client.blocks, {
      trackedOrigins: new Set([null, "editor"]),
      captureTimeout: 0,
    }),
  );
  return { core, id, client, undo };
}

describe("User words in tables are kept across Reject, clean export, and Word padding", () => {
  test.each(["native", "word"] as const)(
    "1a. User-typed word in a User-added row under an AI-added column stays in clean copy, Markdown, and on Reject (%s)",
    async (kind) => {
      const ctx = await openTableNote(
        [
          ["Quay", "Cost"],
          ["North", "1,200"],
          ["South", "800"],
        ],
        kind,
      );
      try {
        suggestTable(ctx.client, [
          ["Quay", "Depth", "Cost"],
          ["North", "9m", "1,200"],
          ["South", "7m", "800"],
        ]);
        await ctx.client.settled();

        // User adds a row and types "UserNote" in the unmarked cell under the suggested column.
        editMind(ctx.client, (blocks) =>
          blocks.map((b) =>
            b.type === "table"
              ? {
                  ...b,
                  content: [
                    ...(b.content ?? []),
                    makeRow([makeCell("East"), makeCell("UserNote"), makeCell("55")]),
                  ],
                }
              : b,
          ),
        );
        await ctx.client.settled();

        // Clean Word copy and Markdown keep "UserNote" and omit AI's "Depth"/"9m"/"7m".
        const cleanDocx = await ctx.core.exportMind(ctx.id, { format: "docx", cleanCopy: true });
        const cleanRows = xmlTableRows(docXmlText(cleanDocx.data), () => "accept");
        expect(cleanRows).toEqual([
          ["Quay", "", "Cost"],
          ["North", "", "1,200"],
          ["South", "", "800"],
          ["East", "UserNote", "55"],
        ]);
        const md = new TextDecoder().decode(
          (await ctx.core.exportMind(ctx.id, { format: "markdown" })).data,
        );
        expect(md).toContain("UserNote");
        expect(md).not.toContain("Depth");

        // Reject in the Note keeps the column whole (empty except for User's "UserNote").
        await resolveChanges(ctx.client, "reject");
        expect(rowsText(firstTable(ctx.client))).toEqual([
          ["Quay", "", "Cost"],
          ["North", "", "1,200"],
          ["South", "", "800"],
          ["East", "UserNote", "55"],
        ]);
      } finally {
        ctx.core.close();
      }
    },
  );

  test("1b. User-typed word in a User-added row under a moved column stays on Reject and clean copy without duplicating the moved column", async () => {
    const ctx = await openTableNote(
      [
        ["Year", "Tonnes"],
        ["2024", "120"],
        ["2025", "140"],
      ],
      "native",
    );
    try {
      // AI moves "Year" from col 0 to col 1 -> [Year(del), Tonnes, Year(ins)].
      suggestTable(ctx.client, [
        ["Tonnes", "Year"],
        ["120", "2024"],
        ["140", "2025"],
      ]);
      await ctx.client.settled();

      // User adds a row with "UserNote" in the moved column's place (col 2).
      editMind(ctx.client, (blocks) =>
        blocks.map((b) =>
          b.type === "table"
            ? {
                ...b,
                content: [
                  ...(b.content ?? []),
                  makeRow([makeCell("2026"), makeCell("160"), makeCell("UserNote")]),
                ],
              }
            : b,
        ),
      );
      await ctx.client.settled();

      const cleanDocx = await ctx.core.exportMind(ctx.id, { format: "docx", cleanCopy: true });
      const cleanRows = xmlTableRows(docXmlText(cleanDocx.data), () => "accept");
      expect(cleanRows).toEqual([
        ["Year", "Tonnes", ""],
        ["2024", "120", ""],
        ["2025", "140", ""],
        ["2026", "160", "UserNote"],
      ]);
      const md = new TextDecoder().decode(
        (await ctx.core.exportMind(ctx.id, { format: "markdown" })).data,
      );
      expect(md).toContain("UserNote");

      await resolveChanges(ctx.client, "reject");
      expect(rowsText(firstTable(ctx.client))).toEqual([
        ["Year", "Tonnes", ""],
        ["2024", "120", ""],
        ["2025", "140", ""],
        ["2026", "160", "UserNote"],
      ]);
    } finally {
      ctx.core.close();
    }
  });

  test("1c. User-typed words inside a row of a combined change (together: add row + remove column, or replace row) survive Reject and clean copy", async () => {
    // Case (i): AI adds a row AND removes a column in one combined proposal; User adds a column into the AI row.
    {
      const ctx = await openTableNote(
        [
          ["Quay", "Cost", "Depth"],
          ["North", "1,200", "9m"],
          ["South", "800", "7m"],
        ],
        "native",
      );
      try {
        suggestTable(ctx.client, [
          ["Quay", "Cost"],
          ["North", "1,200"],
          ["South", "800"],
          ["East", "55"],
        ]);
        await ctx.client.settled();

        // User types "UserKeep" inside the combined-change AI row.
        editMind(ctx.client, (blocks) =>
          blocks.map((b) =>
            b.type !== "table"
              ? b
              : {
                  ...b,
                  content: (b.content ?? []).map((row, r) =>
                    r !== 3
                      ? row
                      : {
                          ...row,
                          content: (row.content ?? []).map((cell, c) =>
                            c !== 0
                              ? cell
                              : {
                                  ...cell,
                                  content: [
                                    ...(cell.content ?? []),
                                    {
                                      type: "paragraph",
                                      content: [{ type: "text", text: "UserKeep" }],
                                    },
                                  ],
                                },
                          ),
                        },
                  ),
                },
          ),
        );
        await ctx.client.settled();

        const cleanDocx = await ctx.core.exportMind(ctx.id, { format: "docx", cleanCopy: true });
        expect(JSON.stringify(xmlTableRows(docXmlText(cleanDocx.data), () => "accept"))).toContain(
          "UserKeep",
        );
        const md = new TextDecoder().decode(
          (await ctx.core.exportMind(ctx.id, { format: "markdown" })).data,
        );
        expect(md).toContain("UserKeep");
        expect(md).not.toContain("East");

        await resolveChanges(ctx.client, "reject");
        const rows = rowsText(firstTable(ctx.client));
        expect(rows).toEqual([
          ["Quay", "Cost", "Depth"],
          ["North", "1,200", "9m"],
          ["South", "800", "7m"],
          ["UserKeep", "", ""],
        ]);
      } finally {
        ctx.core.close();
      }
    }

    // Case (ii): AI removes a row AND adds a replacement row in one combined proposal; User types into the added row.
    {
      const ctx = await openTableNote(
        [
          ["Quay", "Cost"],
          ["North", "1,200"],
          ["South", "800"],
        ],
        "native",
      );
      try {
        const req1 = suggestTable(ctx.client, [
          ["Quay", "Cost"],
          ["North", "1,200"],
        ]);
        await ctx.client.settled();
        suggestTable(
          ctx.client,
          [
            ["Quay", "Cost"],
            ["North", "1,200"],
            ["West", "650"],
          ],
          { requests: new Set([req1]) },
        );
        await ctx.client.settled();

        const tbl = firstTable(ctx.client);
        const addedRowIdx = (tbl.content ?? []).findIndex(
          (r) => r.attrs?.[PROPOSAL_ATTRIBUTE]?.kind === "insert",
        );
        expect(addedRowIdx).toBeGreaterThan(0);
        editMind(ctx.client, (blocks) =>
          blocks.map((b) =>
            b.type !== "table"
              ? b
              : {
                  ...b,
                  content: (b.content ?? []).map((row, r) =>
                    r !== addedRowIdx
                      ? row
                      : {
                          ...row,
                          content: (row.content ?? []).map((cell, c) =>
                            c !== 0
                              ? cell
                              : {
                                  ...cell,
                                  content: [
                                    ...(cell.content ?? []),
                                    {
                                      type: "paragraph",
                                      content: [{ type: "text", text: "UserAddedHere" }],
                                    },
                                  ],
                                },
                          ),
                        },
                  ),
                },
          ),
        );
        await ctx.client.settled();

        await resolveChanges(ctx.client, "reject");
        const text = JSON.stringify(rowsText(firstTable(ctx.client)));
        expect(text).toContain("UserAddedHere");
        expect(text).toContain("South");
        expect(text).not.toContain("West");
      } finally {
        ctx.core.close();
      }
    }
  });

  test("2. Text typed into a padded cell of a short Word row (and gridBefore/gridAfter row) exports into the Word file without loss", async () => {
    const core = startCore(await createTempDataFolder());
    await core.updateSettings({ user: { authorName: USER, language: "en" } });
    try {
      // (a) Short trailing row (row 2 has only 2 cells in a 3-column table).
      const shortBody = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Quay</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Depth</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1,200</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>9m</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>South</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>800</w:t></w:r></w:p></w:tc></w:tr></w:tbl>${paragraph("After.")}`;
      const imp1 = await importWordBytes(
        core,
        await createTempDataFolder(),
        wordFile({ body: shortBody }),
        { name: "ShortRow.docx", origin: "own" },
      );
      await imp1.client.settled();
      editMind(imp1.client, (blocks) =>
        blocks.map((b) =>
          b.type !== "table"
            ? b
            : {
                ...b,
                content: (b.content ?? []).map((row, r) =>
                  r !== 2
                    ? row
                    : {
                        ...row,
                        content: (row.content ?? []).map((cell, c) =>
                          c === 2 ? makeCell("7m typed") : cell,
                        ),
                      },
                ),
              },
        ),
      );
      await imp1.client.settled();

      for (const opts of [
        { format: "docx" as const },
        { format: "docx" as const, cleanCopy: true },
        { format: "docx" as const, trackChanges: true },
      ]) {
        const res = await core.exportMind(imp1.mindId, opts);
        expect(res.word?.notKept ?? []).toEqual([]);
        const rows = xmlTableRows(docXmlText(res.data), () => "accept");
        expect(rows).toEqual([
          ["Quay", "Cost", "Depth"],
          ["North", "1,200", "9m"],
          ["South", "800", "7m typed"],
        ]);
      }

      // (b) Row with w:gridBefore="1": typing into the leading padded cell writes it cleanly and drops stale gridBefore.
      const beforeBody = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Quay</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Depth</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:p><w:r><w:t>800</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>7m</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      const imp2 = await importWordBytes(
        core,
        await createTempDataFolder(),
        wordFile({ body: beforeBody }),
        { name: "GridBefore.docx", origin: "own" },
      );
      await imp2.client.settled();
      editMind(imp2.client, (blocks) =>
        blocks.map((b) =>
          b.type !== "table"
            ? b
            : {
                ...b,
                content: (b.content ?? []).map((row, r) =>
                  r !== 1
                    ? row
                    : {
                        ...row,
                        content: (row.content ?? []).map((cell, c) =>
                          c === 0 ? makeCell("South typed") : cell,
                        ),
                      },
                ),
              },
        ),
      );
      await imp2.client.settled();
      const res2 = await core.exportMind(imp2.mindId, { format: "docx" });
      expect(res2.word?.notKept ?? []).toEqual([]);
      const xml2 = docXmlText(res2.data);
      expect(xml2).not.toContain("w:gridBefore");
      expect(xmlTableRows(xml2, () => "accept")).toEqual([
        ["Quay", "Cost", "Depth"],
        ["South typed", "800", "7m"],
      ]);
    } finally {
      core.close();
    }
  });

  // protects=Reject, clean copies, Markdown, and Word exports never lose User-typed words in tables (including padded short-row Word cells); fails_when=a Reject or clean export drops a User token or a Word export reports typed cell text as not kept
  test("random table edits keep every User-typed word across Reject, clean export, and Word padding", async () => {
    const RUNS = Math.max(1, Number(process.env.TABLE_WORDS_RUNS) || 15);
    const STEPS = Math.max(1, Number(process.env.TABLE_WORDS_STEPS) || 25);
    const BASE_SEED = Math.max(1, Number(process.env.TABLE_WORDS_SEED) || 900001);
    const faults: string[] = [];
    let executed = 0;

    for (let run = 0; run < RUNS; run++) {
      const seed = BASE_SEED + run;
      const rng = random(seed);
      const kind: "native" | "word" | "wordShort" =
        run % 3 === 0 ? "native" : run % 3 === 1 ? "word" : "wordShort";
      let nextH = 0;
      let nextTok = 0;
      const newH = () => `H${nextH++}`;
      const newU = (h: string) => `U${nextTok++}_${h}`;
      const newA = (h: string) => `A${nextTok++}_${h}`;

      const initH = Array.from({ length: 3 }, () => newH());
      const initRows = [initH, ...Array.from({ length: 3 }, () => initH.map((h) => newU(h)))];
      const ctx = await openTableNote(initRows, kind);
      let lastReq: string | null = null;
      const history: string[] = [];
      const undoAdded: Set<string>[] = [];
      const undoDeleted: Set<string>[] = [];
      const redoAdded: Set<string>[] = [];
      const redoDeleted: Set<string>[] = [];
      // Tokens explicitly removed by the User (delete row/col or undo) may still linger in an
      // AI moved-column copy until Reject removes that copy.
      const userRemovedTokens = new Set<string>();

      const tokensOf = (rows: string[][]) => {
        const set = new Set<string>();
        for (const r of rows.slice(1)) {
          for (const c of r) for (const m of c.matchAll(TOKEN_RE)) set.add(m[0]);
        }
        return set;
      };

      const actions = [
        "userAddRowFilled",
        "userAddRowEmptyCol",
        "userDeleteRow",
        "userDeleteCol",
        "userFillCell",
        "aiAddRow",
        "aiRemoveRow",
        "aiAddColEnd",
        "aiAddColMid",
        "aiRemoveCol",
        "aiMoveCol",
        "aiMoveRow",
        "acceptEditor",
        "rejectEditor",
        "rejectAgent",
        "undo",
        "redo",
        "cleanExport",
      ] as const;

      try {
        for (let s = 0; s < STEPS; s++) {
          const tblBefore = firstTable(ctx.client);
          const beforeRows = rowsText(tblBefore);
          const beforeTokens = tokensOf(beforeRows);
          const heads = beforeRows[0]?.map((h) => h.match(/\bH\d+\b/)?.[0] ?? null) ?? [];
          const uniform = beforeRows.every((r) => r.length === beforeRows[0]?.length);
          const stackBefore = ctx.undo.undoStack.length;
          const act = rng.pick(actions);

          let allowedUserGone = new Set<string>();
          let isUser = false;

          if (act === "userAddRowFilled" || act === "userAddRowEmptyCol") {
            if (!uniform || heads.some((h) => !h)) continue;
            const row0 = tblBefore.content?.[0]?.content ?? [];
            isUser = true;
            editMind(ctx.client, (blocks) =>
              blocks.map((b) =>
                b.type !== "table"
                  ? b
                  : {
                      ...b,
                      content: [
                        ...(b.content ?? []),
                        makeRow(
                          heads.map((h, c) =>
                            act === "userAddRowEmptyCol" &&
                            row0[c]?.attrs?.[PROPOSAL_ATTRIBUTE]?.kind === "insert"
                              ? makeCell("")
                              : makeCell(newU(h as string)),
                          ),
                        ),
                      ],
                    },
              ),
            );
          } else if (act === "userDeleteRow") {
            if (beforeRows.length <= 2) continue;
            const r = 1 + Math.floor(rng.next() * (beforeRows.length - 1));
            for (const c of beforeRows[r] ?? [])
              for (const m of c.matchAll(TOKEN_RE)) {
                allowedUserGone.add(m[0]);
                userRemovedTokens.add(m[0]);
              }
            isUser = true;
            editMind(ctx.client, (blocks) =>
              blocks.map((b) =>
                b.type !== "table"
                  ? b
                  : { ...b, content: (b.content ?? []).filter((_, idx) => idx !== r) },
              ),
            );
          } else if (act === "userDeleteCol") {
            if (!uniform || heads.length <= 2) continue;
            const c = Math.floor(rng.next() * heads.length);
            for (const row of beforeRows.slice(1))
              for (const m of (row[c] ?? "").matchAll(TOKEN_RE)) {
                allowedUserGone.add(m[0]);
                userRemovedTokens.add(m[0]);
              }
            isUser = true;
            editMind(ctx.client, (blocks) =>
              blocks.map((b) =>
                b.type !== "table"
                  ? b
                  : {
                      ...b,
                      content: (b.content ?? []).map((row) => ({
                        ...row,
                        content: (row.content ?? []).filter((_, idx) => idx !== c),
                      })),
                    },
              ),
            );
          } else if (act === "userFillCell") {
            if (!uniform || beforeRows.length < 2) continue;
            const r = 1 + Math.floor(rng.next() * (beforeRows.length - 1));
            const c = Math.floor(rng.next() * (beforeRows[r]?.length ?? 1));
            const h = heads[c];
            if (!h) continue;
            const tok = newU(h);
            isUser = true;
            editMind(ctx.client, (blocks) =>
              blocks.map((b) =>
                b.type !== "table"
                  ? b
                  : {
                      ...b,
                      content: (b.content ?? []).map((row, ri) =>
                        ri !== r
                          ? row
                          : {
                              ...row,
                              content: (row.content ?? []).map((cell, ci) =>
                                ci !== c
                                  ? cell
                                  : {
                                      ...cell,
                                      content: [
                                        ...(cell.content ?? []),
                                        {
                                          type: "paragraph",
                                          content: [{ type: "text", text: tok }],
                                        },
                                      ],
                                    },
                              ),
                            },
                      ),
                    },
              ),
            );
          } else if (
            act === "aiAddRow" ||
            act === "aiRemoveRow" ||
            act === "aiAddColEnd" ||
            act === "aiAddColMid" ||
            act === "aiRemoveCol" ||
            act === "aiMoveCol" ||
            act === "aiMoveRow"
          ) {
            const useOwn = rng.next() < 0.3 && lastReq !== null;
            const own = useOwn && lastReq ? { requests: new Set([lastReq]) } : undefined;
            const note = namedNote(ctx.client.blocks, NAMED, own ? { ownPending: own } : {});
            const read = [...note.tables.values()][0];
            if (!read) continue;
            const rows = read.rows.map((r) => r.cells.map((c) => c.shown));
            const w = rows[0]?.length ?? 0;
            if (rows.length < 2 || w < 2 || rows.some((r) => r.length !== w)) continue;
            const hTags = rows[0]?.map((h) => h.match(/\bH\d+\b/)?.[0] ?? null) ?? [];
            if (hTags.some((h) => !h)) continue;
            const next = rows.map((r) => [...r]);
            if (act === "aiAddRow") {
              next.push(hTags.map((h) => newA(h as string)));
            } else if (act === "aiRemoveRow") {
              if (next.length <= 2) continue;
              next.splice(1 + Math.floor(rng.next() * (next.length - 1)), 1);
            } else if (act === "aiAddColEnd" || act === "aiAddColMid") {
              if (w > 5) continue;
              const h = newH();
              const pos = act === "aiAddColEnd" ? w : 1 + Math.floor(rng.next() * (w - 1));
              next.forEach((r, ri) => {
                r.splice(pos, 0, ri === 0 ? h : newA(h));
              });
            } else if (act === "aiRemoveCol") {
              if (w <= 2) continue;
              const pos = Math.floor(rng.next() * w);
              for (const r of next) r.splice(pos, 1);
            } else if (act === "aiMoveCol") {
              if (w < 3) continue;
              const a = Math.floor(rng.next() * w);
              const b = (a + 1) % w;
              for (const r of next) [r[a], r[b]] = [r[b] as string, r[a] as string];
            } else if (act === "aiMoveRow") {
              if (next.length < 3) continue;
              const a = 1 + Math.floor(rng.next() * (next.length - 1));
              const b = a === next.length - 1 ? 1 : a + 1;
              [next[a], next[b]] = [next[b] as string[], next[a] as string[]];
            }
            try {
              lastReq = suggestTable(ctx.client, next, own);
            } catch (e) {
              if (e instanceof ChangeRefused || e instanceof HeldParagraph) continue;
              throw e;
            }
          } else if (act === "acceptEditor" || act === "rejectEditor" || act === "rejectAgent") {
            const waiting = pendingProposals(ctx.client.blocks);
            if (waiting.length === 0) continue;
            const pick = rng.pick(waiting);
            const outcome = act === "acceptEditor" ? "accept" : "reject";
            if (outcome === "accept") {
              // Accept may delete tokens marked for deletion.
              const walk = (n: JSONContent, del: boolean) => {
                const d =
                  del ||
                  (n.attrs?.[PROPOSAL_ATTRIBUTE]?.id === pick.id &&
                    n.attrs?.[PROPOSAL_ATTRIBUTE]?.kind === "delete");
                if (n.type === "text" && n.text && d) {
                  for (const m of n.text.matchAll(TOKEN_RE)) allowedUserGone.add(m[0]);
                }
                for (const c of n.content ?? []) walk(c, d);
              };
              walk(tblBefore, false);
            }
            if (act.endsWith("Editor")) {
              isUser = true;
              await resolveChanges(ctx.client, outcome, (id) => id === pick.id);
            } else {
              ctx.client.doc.transact(() => {
                resolveProposals(ctx.client.blocks, (ref) => ref.id === pick.id, outcome);
              }, "agent");
            }
          } else if (act === "undo") {
            if (ctx.undo.undoStack.length === 0) continue;
            const added = undoAdded.pop() ?? new Set<string>();
            const deleted = undoDeleted.pop() ?? new Set<string>();
            redoAdded.push(added);
            redoDeleted.push(deleted);
            allowedUserGone = new Set(added);
            for (const t of added) userRemovedTokens.add(t);
            for (const t of deleted) userRemovedTokens.delete(t);
            ctx.undo.undo();
          } else if (act === "redo") {
            if (ctx.undo.redoStack.length === 0) continue;
            const added = redoAdded.pop() ?? new Set<string>();
            const deleted = redoDeleted.pop() ?? new Set<string>();
            undoAdded.push(added);
            undoDeleted.push(deleted);
            allowedUserGone = new Set(deleted);
            for (const t of deleted) userRemovedTokens.add(t);
            for (const t of added) userRemovedTokens.delete(t);
            ctx.undo.redo();
          } else if (act === "cleanExport") {
            executed++;
            const cleanDocx = await ctx.core.exportMind(ctx.id, {
              format: "docx",
              cleanCopy: true,
            });
            if ((cleanDocx.word?.notKept ?? []).length > 0) {
              faults.push(
                `seed ${seed} step ${s} (${history.join(" > ")}): Word notKept ${JSON.stringify(cleanDocx.word?.notKept)}`,
              );
              break;
            }
            const cleanTokens = tokensOf(xmlTableRows(docXmlText(cleanDocx.data), () => "accept"));
            const md = new TextDecoder()
              .decode((await ctx.core.exportMind(ctx.id, { format: "markdown" })).data)
              .replace(/\\_/g, "_");
            // Every User token standing in the Note (outside moved-column copies) must appear in clean copy & Markdown.
            const liveUserTokens = new Set<string>();
            for (const row of tblBefore.content?.slice(1) ?? []) {
              const rowDel = row.attrs?.[PROPOSAL_ATTRIBUTE]?.kind === "delete";
              const rowIns = row.attrs?.[PROPOSAL_ATTRIBUTE]?.kind === "insert";
              if (rowDel) continue;
              for (const cell of row.content ?? []) {
                const cellProp = cell.attrs?.[PROPOSAL_ATTRIBUTE];
                // Skip moved-column copies whose words already stand in the delete column.
                if (cellProp?.kind === "insert" && !rowIns) continue;
                for (const m of cellText(cell).matchAll(TOKEN_RE)) {
                  if (m[1] === "U") liveUserTokens.add(m[0]);
                }
              }
            }
            for (const tok of liveUserTokens) {
              if (userRemovedTokens.has(tok)) continue;
              if (!cleanTokens.has(tok)) {
                faults.push(
                  `seed ${seed} step ${s} (${history.join(" > ")}): cleanCopy lost ${tok}`,
                );
                break;
              }
              if (!md.includes(tok)) {
                faults.push(
                  `seed ${seed} step ${s} (${history.join(" > ")}): markdown lost ${tok}`,
                );
                break;
              }
            }
            continue;
          }

          await ctx.client.settled();
          executed++;
          history.push(act);

          const afterRows = rowsText(firstTable(ctx.client));
          const afterTokens = tokensOf(afterRows);
          if (isUser && ctx.undo.undoStack.length > stackBefore) {
            undoAdded.push(new Set([...afterTokens].filter((t) => !beforeTokens.has(t))));
            undoDeleted.push(new Set([...beforeTokens].filter((t) => !afterTokens.has(t))));
            redoAdded.length = 0;
            redoDeleted.length = 0;
          }

          // 1. No User token disappears unless the step was explicitly asked to take it (or it was
          // only a leftover moved-column copy of a token the User already deleted or undid).
          const lostUser = [...beforeTokens].filter(
            (t) =>
              t.startsWith("U") &&
              !afterTokens.has(t) &&
              !allowedUserGone.has(t) &&
              !((act === "rejectEditor" || act === "rejectAgent") && userRemovedTokens.has(t)),
          );
          if (lostUser.length > 0) {
            faults.push(
              `seed ${seed} step ${s} (${history.join(" > ")}): lost User token(s) ${lostUser.join(", ")}`,
            );
            break;
          }
        }
      } finally {
        ctx.core.close();
      }
    }

    expect(executed).toBeGreaterThanOrEqual(150);
    expect(faults).toEqual([]);
  }, 180_000);
});
