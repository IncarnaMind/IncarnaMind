import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import {
  COMMENT_MARK,
  GENERATED_MARK,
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
import { markKeyOf } from "../../src/shared/markKeys";
import {
  pendingProposals,
  readProposalAttribute,
  resolveProposals,
} from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, readMind } from "../helpers/minds";
import { paragraph, wordFile, table as wordTable } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const NAMED = { citation: () => null, waiting: "", busy: "", yours: "" };
const USER = "Robin Vale";

const makeCell = (text: string, header = false): JSONContent => ({
  type: header ? "tableHeader" : "tableCell",
  attrs: { colspan: 1, rowspan: 1 },
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
});

function cellText(cell: JSONContent): string {
  const out: string[] = [];
  const visit = (n: JSONContent) => {
    if (n.type === "text" && n.text) out.push(n.text);
    for (const c of n.content ?? []) visit(c);
  };
  visit(cell);
  return out.join("").trim();
}

function noteTable(client: MindClient): JSONContent {
  const found = (readMind(client).toJSON().content ?? []).find(
    (b: JSONContent) => b.type === "table",
  );
  if (!found) throw new Error("Expected a table");
  return found;
}

const noteTableRows = (client: MindClient): string[][] =>
  (noteTable(client).content ?? []).map((row) => (row.content ?? []).map(cellText));

const noteTableWidths = (client: MindClient): number[] =>
  (noteTable(client).content ?? []).map((row) =>
    (row.content ?? []).reduce(
      (sum, cell) => sum + Math.max(1, Number(cell.attrs?.colspan) || 1),
      0,
    ),
  );

function yTable(client: MindClient): Y.XmlElement {
  for (const childEl of client.blocks.toArray()) {
    if (childEl instanceof Y.XmlElement && childEl.nodeName === "table") return childEl;
  }
  throw new Error("Expected Yjs table");
}

function yRows(table: Y.XmlElement): Y.XmlElement[] {
  return table.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
}

function yCells(row: Y.XmlElement): Y.XmlElement[] {
  return row.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
}

function atIndex<T>(items: readonly T[], index: number, label: string): T {
  const found = items[index];
  if (found === undefined) throw new Error(`Missing ${label} at ${index}`);
  return found;
}

const tableAsMarkdown = (rows: readonly (readonly string[])[]): string => {
  const [head = [], ...rest] = rows;
  return [head, head.map(() => "---"), ...rest].map((r) => `| ${r.join(" | ")} |`).join("\n");
};

function suggestTable(client: MindClient, nextRows: readonly (readonly string[])[]): string {
  const note = namedNote(client.blocks, NAMED);
  const entry = [...note.tables.entries()][0];
  if (!entry) throw new Error("No table in namedNote");
  const [blockId] = entry;
  const at = note.paragraphs.findIndex((p) => p.blockId === blockId);
  const request = crypto.randomUUID();
  client.doc.transact(() => {
    proposeNamed(client.blocks, note, [{ kind: "rewrite", at, text: tableAsMarkdown(nextRows) }], {
      ...optionsWith(() => crypto.randomUUID()),
      request,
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

function addColumnAt(client: MindClient, atCol: number, values: readonly string[]) {
  editMind(client, (blocks) => {
    const tbl = blocks.find((b) => b.type === "table");
    if (!tbl?.content) return blocks;
    tbl.content.forEach((row, r) => {
      const cells = row.content ?? [];
      const header = cells[0]?.type === "tableHeader";
      cells.splice(atCol, 0, makeCell(values[r] ?? "", header));
      row.content = cells;
    });
    return blocks;
  });
}

function proposalIdsOfKind(table: Y.XmlElement, kind: "insert" | "delete"): Set<string> {
  const ids = new Set<string>();
  const visit = (el: Y.XmlElement) => {
    const ref = readProposalAttribute(el.getAttribute(PROPOSAL_ATTRIBUTE));
    if (ref?.kind === kind) ids.add(ref.id);
    for (const childEl of el.toArray()) {
      if (childEl instanceof Y.XmlElement) visit(childEl);
    }
  };
  visit(table);
  return ids;
}

async function openWordTable(body: string) {
  const core = startCore(await createTempDataFolder());
  await core.updateSettings({ user: { authorName: USER, language: "en" } });
  const { mindId: id, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile({ body }),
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

function wordTableWidths(
  bytes: Uint8Array,
  decision: (author: string) => "accept" | "reject",
): number[] {
  const xml = unzip(bytes).get("word/document.xml")?.toString("utf8") ?? "";
  const tbl = descendants(parseXml(xml), "w:tbl")[0];
  if (!tbl) throw new Error("Expected <w:tbl>");
  const widths: number[] = [];
  for (const tr of elements(tbl).filter((el) => el.name === "w:tr")) {
    const trPr = child(tr, "w:trPr");
    const trIns = trPr && child(trPr, "w:ins");
    const trDel = trPr && child(trPr, "w:del");
    if (trIns && decision(trIns.attrs["w:author"] ?? "") === "reject") continue;
    if (trDel && decision(trDel.attrs["w:author"] ?? "") === "accept") continue;
    let width = 0;
    for (const tc of elements(tr).filter((el) => el.name === "w:tc")) {
      const tcPr = child(tc, "w:tcPr");
      const cellIns = tcPr && child(tcPr, "w:cellIns");
      const cellDel = tcPr && child(tcPr, "w:cellDel");
      if (cellIns && decision(cellIns.attrs["w:author"] ?? "") === "reject") continue;
      if (cellDel && decision(cellDel.attrs["w:author"] ?? "") === "accept") continue;
      const tcPrChange = tcPr && child(tcPr, "w:tcPrChange");
      const eff =
        tcPrChange && decision(tcPrChange.attrs["w:author"] ?? "") === "reject"
          ? child(tcPrChange, "w:tcPr")
          : tcPr;
      width += Math.max(1, Number(eff && child(eff, "w:gridSpan")?.attrs["w:val"]) || 1);
    }
    widths.push(width);
  }
  return widths;
}

function wordTableTexts(
  bytes: Uint8Array,
  decision: (author: string) => "accept" | "reject",
): string[][] {
  const xml = unzip(bytes).get("word/document.xml")?.toString("utf8") ?? "";
  const tbl = descendants(parseXml(xml), "w:tbl")[0];
  if (!tbl) throw new Error("Expected <w:tbl>");
  const textOf = (el: XmlElement): string => {
    let out = "";
    for (const node of el.children) {
      if (typeof node === "string") continue;
      if (node.name === "w:ins") {
        if (decision(node.attrs["w:author"] ?? "") === "accept") out += textOf(node);
      } else if (node.name === "w:del") {
        if (decision(node.attrs["w:author"] ?? "") === "reject") out += textOf(node);
      } else if (node.name === "w:t" || node.name === "w:delText") {
        out += node.children.filter((c): c is string => typeof c === "string").join("");
      } else {
        out += textOf(node);
      }
    }
    return out;
  };
  const out: string[][] = [];
  for (const tr of elements(tbl).filter((el) => el.name === "w:tr")) {
    const trPr = child(tr, "w:trPr");
    const trIns = trPr && child(trPr, "w:ins");
    const trDel = trPr && child(trPr, "w:del");
    if (trIns && decision(trIns.attrs["w:author"] ?? "") === "reject") continue;
    if (trDel && decision(trDel.attrs["w:author"] ?? "") === "accept") continue;
    const row: string[] = [];
    for (const tc of elements(tr).filter((el) => el.name === "w:tc")) {
      const tcPr = child(tc, "w:tcPr");
      const cellIns = tcPr && child(tcPr, "w:cellIns");
      const cellDel = tcPr && child(tcPr, "w:cellDel");
      if (cellIns && decision(cellIns.attrs["w:author"] ?? "") === "reject") continue;
      if (cellDel && decision(cellDel.attrs["w:author"] ?? "") === "accept") continue;
      row.push(textOf(tc).trim());
    }
    out.push(row);
  }
  return out;
}

function assertUniformWordExport(bytes: Uint8Array) {
  for (const [label, decision] of [
    ["accepted", () => "accept"],
    ["rejected", () => "reject"],
    ["user kept, AI rejected", (a: string) => (a === USER ? "accept" : "reject")],
  ] as [string, (author: string) => "accept" | "reject"][]) {
    const w = wordTableWidths(bytes, decision);
    expect(w.length, label).toBeGreaterThan(0);
    expect(
      w.every((each) => each === w[0]),
      `${label}: [${w.join(", ")}]`,
    ).toBe(true);
  }
}

const BASE_ROWS = [
  ["Item", "2024", "2025"],
  ["North", "10", "12"],
  ["South", "20", "24"],
];

describe("Group 1: Undo/Redo of a User-added column beside AI-suggested rows (#5348)", () => {
  test("undo, redo, undo again; accept and refuse the suggested row work after each", async () => {
    for (const stage of ["undo1", "redo1", "undo2"] as const) {
      for (const outcome of ["accept", "reject"] as const) {
        const ctx = await openWordTable(wordTable(BASE_ROWS) + paragraph("After."));
        try {
          addColumnAt(ctx.client, 3, ["2026", "15", "28"]);
          suggestTable(ctx.client, [
            ["Item", "2024", "2025", "2026"],
            ["North", "10", "12", "15"],
            ["South", "20", "24", "28"],
            ["East", "30", "36", "42"],
          ]);
          expect(noteTableWidths(ctx.client)).toEqual([4, 4, 4, 4]);

          ctx.undo.undo();
          expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 3]);
          expect(noteTableRows(ctx.client)[3]).toEqual(["East", "30", "36"]);

          if (stage === "redo1" || stage === "undo2") {
            ctx.undo.redo();
            expect(noteTableWidths(ctx.client)).toEqual([4, 4, 4, 4]);
            expect(noteTableRows(ctx.client)[3]).toEqual(["East", "30", "36", "42"]);
            // Restored cell stays marked as AI-generated inside the suggested row.
            const sugRow = atIndex(yRows(yTable(ctx.client)), 3, "suggested row");
            expect(readProposalAttribute(sugRow.getAttribute(PROPOSAL_ATTRIBUTE))?.kind).toBe(
              "insert",
            );
            const restoredCell = atIndex(yCells(sugRow), 3, "restored cell");
            const para = restoredCell.toArray()[0] as Y.XmlElement;
            const text = para.toArray()[0] as Y.XmlText;
            const runs = text.toDelta() as {
              insert: unknown;
              attributes?: Record<string, unknown>;
            }[];
            expect(
              runs.some((r) => r.insert === "42" && GENERATED_MARK in (r.attributes ?? {})),
            ).toBe(true);
          }
          if (stage === "undo2") {
            ctx.undo.undo();
            expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 3]);
            expect(noteTableRows(ctx.client)[3]).toEqual(["East", "30", "36"]);
          }

          ctx.client.doc.transact(() => resolveProposals(ctx.client.blocks, () => true, outcome));
          await ctx.client.settled();
          const expectedWidth = stage === "redo1" ? 4 : 3;
          const expectedRows = outcome === "accept" ? 4 : 3;
          expect(noteTableWidths(ctx.client)).toEqual(
            Array.from({ length: expectedRows }, () => expectedWidth),
          );
          if (outcome === "accept") {
            expect(noteTableRows(ctx.client)[3]).toEqual(
              stage === "redo1" ? ["East", "30", "36", "42"] : ["East", "30", "36"],
            );
          }
          const exported = await ctx.core.exportMind(ctx.id, {
            format: "docx",
            trackChanges: true,
          });
          assertUniformWordExport(exported.data);
        } finally {
          ctx.core.close();
        }
      }
    }
  }, 45_000);

  test("handles two suggested rows and undone column at first, middle, and last positions", async () => {
    for (const [col, added, sug1, sug2, kept1, kept2] of [
      [
        0,
        ["Code", "A1", "B1"],
        ["C1", "East", "30", "36"],
        ["D1", "West", "40", "48"],
        ["East", "30", "36"],
        ["West", "40", "48"],
      ],
      [
        1,
        ["Region", "UK", "FR"],
        ["East", "DE", "30", "36"],
        ["West", "ES", "40", "48"],
        ["East", "30", "36"],
        ["West", "40", "48"],
      ],
      [
        3,
        ["2026", "15", "28"],
        ["East", "30", "36", "42"],
        ["West", "40", "48", "56"],
        ["East", "30", "36"],
        ["West", "40", "48"],
      ],
    ] as const) {
      const ctx = await openWordTable(wordTable(BASE_ROWS) + paragraph("After."));
      try {
        addColumnAt(ctx.client, col, added);
        const current = noteTableRows(ctx.client);
        suggestTable(ctx.client, [...current, [...sug1], [...sug2]]);
        expect(noteTableWidths(ctx.client)).toEqual([4, 4, 4, 4, 4]);

        ctx.undo.undo();
        expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 3, 3]);
        expect(noteTableRows(ctx.client).slice(3)).toEqual([[...kept1], [...kept2]]);

        ctx.undo.redo();
        expect(noteTableWidths(ctx.client)).toEqual([4, 4, 4, 4, 4]);
        expect(noteTableRows(ctx.client).slice(3)).toEqual([[...sug1], [...sug2]]);

        ctx.undo.undo();
        expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 3, 3]);
        expect(noteTableRows(ctx.client).slice(3)).toEqual([[...kept1], [...kept2]]);
      } finally {
        ctx.core.close();
      }
    }
  }, 30_000);

  test("leaves a suggested row alone when it has a merged cell across the undone column", async () => {
    const ctx = await openWordTable(wordTable(BASE_ROWS) + paragraph("After."));
    try {
      addColumnAt(ctx.client, 2, ["Note", "n1", "n2"]);
      const current = noteTableRows(ctx.client);
      suggestTable(ctx.client, [...current, ["East", "30", "ai-note", "36"]]);
      // Merge cols 1 and 2 in the suggested row in an agent transaction.
      ctx.client.doc.transact(() => {
        const sugRow = atIndex(yRows(yTable(ctx.client)), 3, "suggested row");
        const cells = yCells(sugRow);
        const merged = atIndex(cells, 1, "merged cell") as unknown as Y.XmlElement<
          Record<string, number>
        >;
        merged.setAttribute("colspan", 2);
        const idx = sugRow.toArray().indexOf(atIndex(cells, 2, "second cell"));
        sugRow.delete(idx, 1);
      }, "agent");
      expect(noteTableWidths(ctx.client)).toEqual([4, 4, 4, 4]);

      ctx.undo.undo();
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 4]);
      expect(noteTableRows(ctx.client)[3]).toEqual(["East", "30", "36"]);
    } finally {
      ctx.core.close();
    }
  }, 20_000);

  test("keeps a suggested row cell with User-typed, claimed, or commented words and pads other rows", async () => {
    for (const mode of ["typed", "claimed", "commented"] as const) {
      const ctx = await openWordTable(wordTable(BASE_ROWS) + paragraph("After."));
      try {
        addColumnAt(ctx.client, 3, ["2026", "15", "28"]);
        suggestTable(ctx.client, [
          ["Item", "2024", "2025", "2026"],
          ["North", "10", "12", "15"],
          ["South", "20", "24", "28"],
          ["East", "30", "36", "42"],
        ]);
        // Modify the suggested cell without adding an Undo step (simulating User content / claim / comment).
        ctx.client.doc.transact(() => {
          const sugRow = atIndex(yRows(yTable(ctx.client)), 3, "suggested row");
          const cell = atIndex(yCells(sugRow), 3, "suggested cell");
          const para = cell.toArray()[0] as Y.XmlElement;
          const text = para.toArray()[0] as Y.XmlText;
          if (mode === "typed") {
            text.insert(text.length, " user-edit", { [GENERATED_MARK]: null });
          } else if (mode === "claimed") {
            text.format(0, text.length, { [GENERATED_MARK]: null });
          } else {
            text.format(0, text.length, { [markKeyOf(COMMENT_MARK, "c-1")]: { id: "c-1" } });
          }
        }, "agent");

        ctx.undo.undo();
        expect(noteTableWidths(ctx.client), mode).toEqual([4, 4, 4, 4]);
        expect(noteTableRows(ctx.client).slice(0, 3), mode).toEqual([
          ["Item", "2024", "2025", ""],
          ["North", "10", "12", ""],
          ["South", "20", "24", ""],
        ]);
        expect(noteTableRows(ctx.client)[3]?.[3], mode).toContain("42");

        ctx.undo.redo();
        expect(noteTableWidths(ctx.client), `${mode} redo`).toEqual([4, 4, 4, 4]);
        expect(noteTableRows(ctx.client).slice(0, 3), `${mode} redo`).toEqual([
          ["Item", "2024", "2025", "2026"],
          ["North", "10", "12", "15"],
          ["South", "20", "24", "28"],
        ]);
        expect(noteTableRows(ctx.client)[3]?.[3], `${mode} redo`).toContain("42");

        ctx.undo.undo();
        expect(noteTableWidths(ctx.client), `${mode} undo2`).toEqual([4, 4, 4, 4]);
        expect(noteTableRows(ctx.client)[3]?.[3], `${mode} undo2`).toContain("42");
      } finally {
        ctx.core.close();
      }
    }
  }, 30_000);

  test("leaves a suggested row alone when it was accepted before Undo", async () => {
    const ctx = await openWordTable(wordTable(BASE_ROWS) + paragraph("After."));
    try {
      addColumnAt(ctx.client, 3, ["2026", "15", "28"]);
      suggestTable(ctx.client, [
        ["Item", "2024", "2025", "2026"],
        ["North", "10", "12", "15"],
        ["South", "20", "24", "28"],
        ["East", "30", "36", "42"],
      ]);
      // Accept the suggested row before undoing the column.
      ctx.client.doc.transact(
        () => resolveProposals(ctx.client.blocks, () => true, "accept"),
        "agent",
      );

      ctx.undo.undo();
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 4]);
      expect(noteTableRows(ctx.client)[3]).toEqual(["East", "30", "36", "42"]);
    } finally {
      ctx.core.close();
    }
  }, 20_000);

  test("does not touch a suggested row when Undo reverts a single-row cell split", async () => {
    const ctx = await openWordTable(
      wordTable([
        ["Item", "2024", "2025"],
        ["North", "10", "12"],
      ]) + paragraph("After."),
    );
    try {
      // Start with a merged cell on row 0 in an agent setup, then User splits it in a tracked step.
      ctx.client.doc.transact(() => {
        const row0 = atIndex(yRows(yTable(ctx.client)), 0, "row 0");
        const cells = yCells(row0);
        (
          atIndex(cells, 0, "cell 0") as unknown as Y.XmlElement<Record<string, number>>
        ).setAttribute("colspan", 2);
        row0.delete(row0.toArray().indexOf(atIndex(cells, 1, "cell 1")), 1);
      }, "agent");
      ctx.client.doc.transact(() => {
        const row0 = atIndex(yRows(yTable(ctx.client)), 0, "row 0");
        const cells = yCells(row0);
        (
          atIndex(cells, 0, "cell 0") as unknown as Y.XmlElement<Record<string, number>>
        ).setAttribute("colspan", 1);
        const added = new Y.XmlElement("tableHeader");
        (added as unknown as Y.XmlElement<Record<string, number>>).setAttribute("colspan", 1);
        (added as unknown as Y.XmlElement<Record<string, number>>).setAttribute("rowspan", 1);
        added.insert(0, [new Y.XmlElement("paragraph")]);
        row0.insert(1, [added]);
      }, "editor");
      suggestTable(ctx.client, [
        ["Item", "", "2025"],
        ["North", "10", "12"],
        ["East", "30", "36"],
      ]);
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3]);

      ctx.undo.undo();
      // Row 0 returns to colspan=2 + 1 (width 3); suggested row keeps all 3 cells.
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3]);
      expect(noteTableRows(ctx.client)[2]).toEqual(["East", "30", "36"]);
    } finally {
      ctx.core.close();
    }
  }, 20_000);

  test("Redo restores the suggested cell at the column's new position after an earlier column is removed", async () => {
    const ctx = await openWordTable(wordTable(BASE_ROWS) + paragraph("After."));
    try {
      addColumnAt(ctx.client, 2, ["Mid", "m1", "m2"]);
      suggestTable(ctx.client, [
        ["Item", "2024", "Mid", "2025"],
        ["North", "10", "m1", "12"],
        ["South", "20", "m2", "24"],
        ["East", "30", "m3", "36"],
      ]);

      ctx.undo.undo();
      expect(noteTableRows(ctx.client)).toEqual([
        ["Item", "2024", "2025"],
        ["North", "10", "12"],
        ["South", "20", "24"],
        ["East", "30", "36"],
      ]);

      // Another copy removes column 0 ("Item") across all rows between Undo and Redo.
      ctx.client.doc.transact(() => {
        for (const row of yRows(yTable(ctx.client))) {
          const first = yCells(row)[0];
          if (first) row.delete(row.toArray().indexOf(first), 1);
        }
      }, "agent");

      ctx.undo.redo();
      expect(noteTableRows(ctx.client)).toEqual([
        ["2024", "Mid", "2025"],
        ["10", "m1", "12"],
        ["20", "m2", "24"],
        ["30", "m3", "36"],
      ]);
    } finally {
      ctx.core.close();
    }
  }, 20_000);
});

describe("Group 2: deleted base row beside User-added then AI-deleted column (#5348)", () => {
  test("Word trackChanges keeps uniform widths at start, middle, and end without shifting words", async () => {
    for (const [col, added] of [
      [0, ["Code", "A1", "B1"]],
      [1, ["Region", "UK", "FR"]],
      [3, ["2026", "15", "28"]],
    ] as const) {
      const ctx = await openWordTable(
        wordTable([
          ["Item", "2024", "2025"],
          ["North", "10", "12"],
          ["South", "20", "24"],
          ["Old", "5", "6"],
        ]) + paragraph("After."),
      );
      try {
        // User deletes row 3 ("Old").
        editMind(ctx.client, (blocks) => {
          const tbl = blocks.find((b) => b.type === "table");
          tbl?.content?.splice(3, 1);
          return blocks;
        });
        // User adds a column to the surviving rows.
        addColumnAt(ctx.client, col, added);
        // AI suggests removing that added column.
        suggestTable(ctx.client, [
          ["Item", "2024", "2025"],
          ["North", "10", "12"],
          ["South", "20", "24"],
        ]);
        await ctx.client.settled();

        const { data } = await ctx.core.exportMind(ctx.id, { format: "docx", trackChanges: true });
        assertUniformWordExport(data);
        expect(wordTableTexts(data, () => "accept")).toEqual([
          ["Item", "2024", "2025"],
          ["North", "10", "12"],
          ["South", "20", "24"],
        ]);
        // Reject All restores "Old" at width 4 with an empty cell in the added column, keeping
        // "Old", "5", and "6" under their original headings.
        const rejected = wordTableTexts(data, () => "reject");
        expect(rejected.map((r) => r.length)).toEqual([4, 4, 4, 4]);
        const oldRow = atIndex(rejected, 3, "old row");
        expect(oldRow[col]).toBe("");
        expect(oldRow.filter((v) => v !== "")).toEqual(["Old", "5", "6"]);
      } finally {
        ctx.core.close();
      }
    }
  }, 30_000);

  test("leaves deleted row unpadded when a trailing base column was removed before appending an AI-deleted column", async () => {
    const ctx = await openWordTable(
      wordTable([
        ["Item", "2024", "2025"],
        ["North", "10", "12"],
        ["Old", "5", "6"],
      ]) + paragraph("After."),
    );
    try {
      // Delete "Old", remove trailing base column "2025", append "2026", and suggest removing "2026".
      editMind(ctx.client, (blocks) => {
        const tbl = blocks.find((b) => b.type === "table");
        tbl?.content?.splice(2, 1);
        for (const row of tbl?.content ?? []) row.content?.splice(2, 1);
        return blocks;
      });
      addColumnAt(ctx.client, 2, ["2026", "15"]);
      suggestTable(ctx.client, [
        ["Item", "2024"],
        ["North", "10"],
      ]);
      await ctx.client.settled();

      const { data } = await ctx.core.exportMind(ctx.id, { format: "docx", trackChanges: true });
      const rejected = wordTableTexts(data, () => "reject");
      const oldRow = atIndex(rejected, 2, "old row");
      // "6" stays in column 2 under "2025", never shifted to column 3 under "2026".
      expect(oldRow).toEqual(["Old", "5", "6"]);
    } finally {
      ctx.core.close();
    }
  }, 20_000);
});

function trackedColumnTableXml(options: {
  delLastRow: boolean;
  cellInsOnLastRow: boolean;
}): string {
  const author = 'w:author="Reviewer" w:date="2026-01-02T09:00:00Z"';
  const tc = (text: string, insId?: number) => {
    const run = `<w:r><w:t>${text}</w:t></w:r>`;
    const body = insId ? `<w:ins w:id="${insId + 100}" ${author}>${run}</w:ins>` : run;
    return `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${insId ? `<w:cellIns w:id="${insId}" ${author}/>` : ""}</w:tcPr><w:p>${body}</w:p></w:tc>`;
  };
  const rows = [
    `<w:tr>${tc("Item")}${tc("2024")}${tc("2025")}${tc("2026", 10)}</w:tr>`,
    `<w:tr>${tc("North")}${tc("10")}${tc("12")}${tc("15", 11)}</w:tr>`,
    `<w:tr>${tc("South")}${tc("20")}${tc("24")}${tc("28", 12)}</w:tr>`,
    `<w:tr>${options.delLastRow ? `<w:trPr><w:del w:id="20" ${author}/></w:trPr>` : ""}${tc("East")}${tc("30")}${tc("36")}${options.cellInsOnLastRow ? tc("42", 13) : ""}</w:tr>`,
  ];
  return (
    `<w:tbl><w:tblPr/><w:tblGrid>` +
    `<w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/>` +
    `</w:tblGrid>${rows.join("")}</w:tbl>`
  );
}

describe("Groups 3 & 4: imported <w:cellIns> columns with deleted or revived rows (#5348)", () => {
  test("Group 3: deleted row drops stale imported <w:cellIns> when that column is resolved", async () => {
    const ctx = await openWordTable(
      trackedColumnTableXml({ delLastRow: false, cellInsOnLastRow: true }) + paragraph("After."),
    );
    try {
      // User deletes row 3 ("East"), accepts the imported <w:cellIns> column, and adds a new column.
      editMind(ctx.client, (blocks) => {
        const tbl = blocks.find((b) => b.type === "table");
        tbl?.content?.splice(3, 1);
        return blocks;
      });
      ctx.client.doc.transact(() => resolveProposals(ctx.client.blocks, () => true, "accept"));
      addColumnAt(ctx.client, 4, ["2027", "18", "32"]);
      await ctx.client.settled();

      const { data } = await ctx.core.exportMind(ctx.id, { format: "docx", trackChanges: true });
      assertUniformWordExport(data);
      // Reject All keeps row 3 ("East") at width 4 alongside rows 0..2 (its original <w:ins> run
      // is rejected under Reject All, while the cell itself stays without stale <w:cellIns>).
      expect(wordTableWidths(data, () => "reject")).toEqual([4, 4, 4, 4]);
      expect(wordTableTexts(data, () => "reject")[3]).toEqual(["East", "30", "36", ""]);
    } finally {
      ctx.core.close();
    }
  }, 20_000);

  test("Group 4a: revived trDel row does not strip imported <w:cellIns> from its column", async () => {
    const ctx = await openWordTable(
      trackedColumnTableXml({ delLastRow: true, cellInsOnLastRow: false }) + paragraph("After."),
    );
    try {
      // Reject only the deleted row (reviving "East") while keeping the imported <w:cellIns> column pending.
      const deleteIds = proposalIdsOfKind(yTable(ctx.client), "delete");
      ctx.client.doc.transact(() =>
        resolveProposals(ctx.client.blocks, (ref) => deleteIds.has(ref.id), "reject"),
      );
      addColumnAt(ctx.client, 4, ["2027", "18", "32", "49"]);
      await ctx.client.settled();

      for (const opts of [
        { format: "docx" as const, trackChanges: true },
        { format: "docx" as const, includeMyComments: true, markAiText: true },
      ]) {
        const { data } = await ctx.core.exportMind(ctx.id, opts);
        assertUniformWordExport(data);
      }
    } finally {
      ctx.core.close();
    }
  }, 20_000);

  test("Group 4b: resolving imported <w:cellIns> beside an unresolved trDel row stays uniform", async () => {
    const ctx = await openWordTable(
      trackedColumnTableXml({ delLastRow: true, cellInsOnLastRow: false }) + paragraph("After."),
    );
    try {
      // Accept only the imported <w:cellIns> column, leaving row 3 ("East") deleted.
      const deleteIds = proposalIdsOfKind(yTable(ctx.client), "delete");
      const insertIds = new Set(
        pendingProposals(ctx.client.blocks)
          .filter((ref) => !deleteIds.has(ref.id))
          .map((ref) => ref.id),
      );
      expect(insertIds.size).toBeGreaterThan(0);
      ctx.client.doc.transact(() =>
        resolveProposals(ctx.client.blocks, (ref) => insertIds.has(ref.id), "accept"),
      );
      await ctx.client.settled();

      for (const opts of [
        { format: "docx" as const },
        { format: "docx" as const, trackChanges: true },
      ]) {
        const { data } = await ctx.core.exportMind(ctx.id, opts);
        assertUniformWordExport(data);
        expect(wordTableWidths(data, () => "reject")).toEqual([4, 4, 4, 4]);
      }
    } finally {
      ctx.core.close();
    }
  }, 20_000);
});

function cellInsTableXml(): string {
  const author = 'w:author="Chen Wei" w:date="2026-10-02T09:00:00Z"';
  const tc = (text: string, insId?: number) => {
    const run = `<w:r><w:t>${text}</w:t></w:r>`;
    const body = insId ? `<w:ins w:id="${insId + 100}" ${author}>${run}</w:ins>` : run;
    return `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${insId ? `<w:cellIns w:id="${insId}" ${author}/>` : ""}</w:tcPr><w:p>${body}</w:p></w:tc>`;
  };
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>` +
    `<w:tr>${tc("Revenue")}${tc("42,511")}${tc("78,012", 10)}</w:tr>` +
    `<w:tr>${tc("Harbour")}${tc("85,373")}${tc("65,837", 11)}</w:tr>` +
    `<w:tr>${tc("Winter")}${tc("99,304")}${tc("95,935", 12)}</w:tr>` +
    `</w:tbl>`
  );
}

describe("Undo/Redo of a refused column beside an AI waiting row", () => {
  test("stays uniform through Undo and Redo three times back and forth and exports uniformly", async () => {
    const ctx = await openWordTable(cellInsTableXml() + paragraph("After."));
    try {
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3]);
      ctx.client.doc.transact(() => resolveProposals(ctx.client.blocks, () => true, "reject"));
      expect(noteTableWidths(ctx.client)).toEqual([2, 2, 2]);

      suggestTable(ctx.client, [
        ["Revenue", "42,511"],
        ["Harbour", "85,373"],
        ["Winter", "99,304"],
        ["East", "40,947"],
      ]);
      expect(noteTableWidths(ctx.client)).toEqual([2, 2, 2, 2]);

      for (let cycle = 1; cycle <= 3; cycle++) {
        ctx.undo.undo();
        expect(noteTableWidths(ctx.client), `undo ${cycle}`).toEqual([3, 3, 3, 3]);
        expect(noteTableRows(ctx.client)[3], `undo ${cycle}`).toEqual(["East", "40,947", ""]);

        ctx.undo.redo();
        expect(noteTableWidths(ctx.client), `redo ${cycle}`).toEqual([2, 2, 2, 2]);
        expect(noteTableRows(ctx.client)[3], `redo ${cycle}`).toEqual(["East", "40,947"]);
      }

      ctx.undo.undo();
      await ctx.client.settled();
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 3]);
      for (const opts of [
        { format: "docx" as const },
        { format: "docx" as const, trackChanges: true },
        { format: "docx" as const, includeMyComments: true, markAiText: true },
      ]) {
        const { data } = await ctx.core.exportMind(ctx.id, opts);
        assertUniformWordExport(data);
      }
    } finally {
      ctx.core.close();
    }
  }, 30_000);

  test("never trims a padded cell holding User words or a comment on Redo and pads other rows", async () => {
    for (const mode of ["typed", "commented"] as const) {
      const ctx = await openWordTable(cellInsTableXml() + paragraph("After."));
      try {
        ctx.client.doc.transact(() => resolveProposals(ctx.client.blocks, () => true, "reject"));
        suggestTable(ctx.client, [
          ["Revenue", "42,511"],
          ["Harbour", "85,373"],
          ["Winter", "99,304"],
          ["East", "40,947"],
        ]);

        ctx.undo.undo();
        expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 3]);

        // Put User words or a comment into the AI row's padded cell (not on this UndoManager's stack).
        ctx.client.doc.transact(() => {
          const sugRow = atIndex(yRows(yTable(ctx.client)), 3, "suggested row");
          const cell = atIndex(yCells(sugRow), 2, "padded cell");
          const para = cell.toArray()[0] as Y.XmlElement;
          const text = new Y.XmlText();
          para.insert(0, [text]);
          if (mode === "typed") {
            text.insert(0, "verified");
          } else {
            text.insert(0, "note", {
              [GENERATED_MARK]: {},
              [markKeyOf(COMMENT_MARK, "c-1")]: { id: "c-1" },
            });
          }
        }, "agent");

        for (let cycle = 1; cycle <= 3; cycle++) {
          ctx.undo.redo();
          expect(noteTableWidths(ctx.client), `${mode} redo ${cycle}`).toEqual([3, 3, 3, 3]);
          expect(noteTableRows(ctx.client).slice(0, 3), `${mode} redo ${cycle}`).toEqual([
            ["Revenue", "42,511", ""],
            ["Harbour", "85,373", ""],
            ["Winter", "99,304", ""],
          ]);
          expect(noteTableRows(ctx.client)[3]?.[2], `${mode} redo ${cycle}`).toBe(
            mode === "typed" ? "verified" : "note",
          );

          ctx.undo.undo();
          expect(noteTableWidths(ctx.client), `${mode} undo ${cycle}`).toEqual([3, 3, 3, 3]);
          expect(noteTableRows(ctx.client).slice(0, 3), `${mode} undo ${cycle}`).toEqual([
            ["Revenue", "42,511", "78,012"],
            ["Harbour", "85,373", "65,837"],
            ["Winter", "99,304", "95,935"],
          ]);
          expect(noteTableRows(ctx.client)[3]?.[2], `${mode} undo ${cycle}`).toBe(
            mode === "typed" ? "verified" : "note",
          );
        }

        await ctx.client.settled();
        const { data } = await ctx.core.exportMind(ctx.id, { format: "docx", trackChanges: true });
        assertUniformWordExport(data);
      } finally {
        ctx.core.close();
      }
    }
  }, 30_000);

  test("keeps a second window on the same Note uniform through Undo/Redo and remote typing", async () => {
    const ctx = await openWordTable(cellInsTableXml() + paragraph("After."));
    const win2 = await connectToMind(ctx.core, ctx.id);
    try {
      ctx.client.doc.transact(() => resolveProposals(ctx.client.blocks, () => true, "reject"));
      await ctx.client.settled();
      await win2.settled();
      expect(noteTableWidths(win2)).toEqual([2, 2, 2]);

      suggestTable(ctx.client, [
        ["Revenue", "42,511"],
        ["Harbour", "85,373"],
        ["Winter", "99,304"],
        ["East", "40,947"],
      ]);
      await ctx.client.settled();
      await win2.settled();
      expect(noteTableWidths(win2)).toEqual([2, 2, 2, 2]);

      for (let cycle = 1; cycle <= 3; cycle++) {
        ctx.undo.undo();
        await ctx.client.settled();
        await win2.settled();
        expect(noteTableWidths(ctx.client), `win1 undo ${cycle}`).toEqual([3, 3, 3, 3]);
        expect(noteTableWidths(win2), `win2 undo ${cycle}`).toEqual([3, 3, 3, 3]);

        ctx.undo.redo();
        await ctx.client.settled();
        await win2.settled();
        expect(noteTableWidths(ctx.client), `win1 redo ${cycle}`).toEqual([2, 2, 2, 2]);
        expect(noteTableWidths(win2), `win2 redo ${cycle}`).toEqual([2, 2, 2, 2]);
      }

      // Window 1 undoes to restore the column; window 2 types in the AI row's padded cell;
      // window 1 redoes — both windows keep the typed word and uniform widths.
      ctx.undo.undo();
      await ctx.client.settled();
      await win2.settled();
      win2.doc.transact(() => {
        const sugRow = atIndex(yRows(yTable(win2)), 3, "suggested row");
        const cell = atIndex(yCells(sugRow), 2, "padded cell");
        const para = cell.toArray()[0] as Y.XmlElement;
        const text = new Y.XmlText();
        para.insert(0, [text]);
        text.insert(0, "kept-from-win2");
      }, "editor");
      await win2.settled();
      await ctx.client.settled();

      ctx.undo.redo();
      await ctx.client.settled();
      await win2.settled();
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 3]);
      expect(noteTableWidths(win2)).toEqual([3, 3, 3, 3]);
      expect(noteTableRows(ctx.client)[3]?.[2]).toBe("kept-from-win2");
      expect(noteTableRows(win2)[3]?.[2]).toBe("kept-from-win2");

      ctx.undo.undo();
      await ctx.client.settled();
      await win2.settled();
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3, 3]);
      expect(noteTableWidths(win2)).toEqual([3, 3, 3, 3]);
      expect(noteTableRows(win2).slice(0, 3)).toEqual([
        ["Revenue", "42,511", "78,012"],
        ["Harbour", "85,373", "65,837"],
        ["Winter", "99,304", "95,935"],
      ]);
      expect(noteTableRows(win2)[3]?.[2]).toBe("kept-from-win2");
    } finally {
      ctx.core.close();
    }
  }, 30_000);

  test("partial multi-column Undo/Redo restores trimmed AI cells and handles typing in a padded cell", async () => {
    for (const protectFirst of [true, false]) {
      for (const typeInPad of [false, true]) {
        const ctx = await openWordTable(wordTable(BASE_ROWS) + paragraph("After."));
        try {
          // Add two columns in one tracked edit.
          editMind(ctx.client, (blocks) => {
            const tbl = blocks.find((b) => b.type === "table");
            const vals = [
              ["C4", "C5"],
              ["14", "15"],
              ["24", "25"],
            ];
            tbl?.content?.forEach((row, r) => {
              const header = row.content?.[0]?.type === "tableHeader";
              row.content = [
                ...(row.content ?? []),
                makeCell(vals[r]?.[0] ?? "", header),
                makeCell(vals[r]?.[1] ?? "", header),
              ];
            });
            return blocks;
          });
          suggestTable(ctx.client, [
            ["Item", "2024", "2025", "C4", "C5"],
            ["North", "10", "12", "14", "15"],
            ["South", "20", "24", "24", "25"],
            ["East", "30", "36", "44", "45"],
          ]);
          // Put User words in one of the two new cells on the AI row.
          ctx.client.doc.transact(() => {
            const sugRow = atIndex(yRows(yTable(ctx.client)), 3, "suggested row");
            const cell = atIndex(yCells(sugRow), protectFirst ? 3 : 4, "protected cell");
            const para = cell.toArray()[0] as Y.XmlElement;
            const text = para.toArray()[0] as Y.XmlText;
            text.insert(text.length, " mine", { [GENERATED_MARK]: null });
          }, "agent");

          ctx.undo.undo();
          expect(noteTableWidths(ctx.client)).toEqual([4, 4, 4, 4]);
          expect(noteTableRows(ctx.client)[3]?.[3]).toBe(protectFirst ? "44 mine" : "45 mine");

          if (typeInPad) {
            ctx.client.doc.transact(() => {
              const row0 = atIndex(yRows(yTable(ctx.client)), 0, "row 0");
              const pad = atIndex(yCells(row0), 3, "pad cell");
              const para = pad.toArray()[0] as Y.XmlElement;
              const text = new Y.XmlText();
              para.insert(0, [text]);
              text.insert(0, "pad-note");
            }, "agent");
          }

          ctx.undo.redo();
          const label = `protectFirst=${protectFirst} typeInPad=${typeInPad}`;
          const expectedHead = typeInPad
            ? ["Item", "2024", "2025", "pad-note", "C4", "C5"]
            : ["Item", "2024", "2025", "C4", "C5"];
          const expectedAi = typeInPad
            ? [
                "East",
                "30",
                "36",
                "",
                protectFirst ? "44 mine" : "44",
                protectFirst ? "45" : "45 mine",
              ]
            : [
                "East",
                "30",
                "36",
                protectFirst ? "44 mine" : "44",
                protectFirst ? "45" : "45 mine",
              ];
          expect(noteTableRows(ctx.client)[0], label).toEqual(expectedHead);
          expect(noteTableRows(ctx.client)[3], label).toEqual(expectedAi);
          expect(noteTableWidths(ctx.client), label).toEqual(
            Array.from({ length: 4 }, () => expectedHead.length),
          );

          if (!typeInPad) {
            ctx.undo.undo();
            expect(noteTableWidths(ctx.client), `${label} undo2`).toEqual([4, 4, 4, 4]);
            expect(noteTableRows(ctx.client)[3], `${label} undo2`).toEqual([
              "East",
              "30",
              "36",
              protectFirst ? "44 mine" : "45 mine",
            ]);
            ctx.undo.redo();
            expect(noteTableRows(ctx.client)[0], `${label} redo2`).toEqual(expectedHead);
            expect(noteTableRows(ctx.client)[3], `${label} redo2`).toEqual(expectedAi);
          }
        } finally {
          ctx.core.close();
        }
      }
    }
  }, 45_000);

  test("three-column partial Undo with one retained and one deleted padding column aligns every cell on Redo", async () => {
    const ctx = await openWordTable(wordTable(BASE_ROWS) + paragraph("After."));
    try {
      editMind(ctx.client, (blocks) => {
        const tbl = blocks.find((b) => b.type === "table");
        const vals = [
          ["C4", "C5", "C6"],
          ["14", "15", "16"],
          ["24", "25", "26"],
        ];
        tbl?.content?.forEach((row, r) => {
          const header = row.content?.[0]?.type === "tableHeader";
          row.content = [
            ...(row.content ?? []),
            ...(vals[r] ?? []).map((v) => makeCell(v, header)),
          ];
        });
        return blocks;
      });
      suggestTable(ctx.client, [
        ["Item", "2024", "2025", "C4", "C5", "C6"],
        ["North", "10", "12", "14", "15", "16"],
        ["South", "20", "24", "24", "25", "26"],
        ["East", "30", "36", "44", "45", "46"],
      ]);
      // Protect the first two new AI cells (cols 3 and 4); leave col 5 untouched AI.
      ctx.client.doc.transact(() => {
        const sugRow = atIndex(yRows(yTable(ctx.client)), 3, "suggested row");
        for (const colIdx of [3, 4]) {
          const cell = atIndex(yCells(sugRow), colIdx, `cell ${colIdx}`);
          const para = cell.toArray()[0] as Y.XmlElement;
          const text = para.toArray()[0] as Y.XmlText;
          text.insert(text.length, " mine", { [GENERATED_MARK]: null });
        }
      }, "agent");

      ctx.undo.undo();
      expect(noteTableWidths(ctx.client)).toEqual([5, 5, 5, 5]);
      expect(noteTableRows(ctx.client)[3]).toEqual(["East", "30", "36", "44 mine", "45 mine"]);

      // Type into ONLY the first base-row padding cell (col 3); leave col 4 padding empty.
      ctx.client.doc.transact(() => {
        const row0 = atIndex(yRows(yTable(ctx.client)), 0, "row 0");
        const pad = atIndex(yCells(row0), 3, "first pad");
        const para = pad.toArray()[0] as Y.XmlElement;
        const text = new Y.XmlText();
        para.insert(0, [text]);
        text.insert(0, "pad1");
      }, "agent");

      ctx.undo.redo();
      expect(noteTableWidths(ctx.client)).toEqual([7, 7, 7, 7]);
      expect(noteTableRows(ctx.client)[0]).toEqual([
        "Item",
        "2024",
        "2025",
        "pad1",
        "C4",
        "C5",
        "C6",
      ]);
      expect(noteTableRows(ctx.client)[3]).toEqual([
        "East",
        "30",
        "36",
        "",
        "44 mine",
        "45 mine",
        "46",
      ]);
    } finally {
      ctx.core.close();
    }
  }, 25_000);

  test("Redo skipping an obsolete stack item still pads an accepted AI row", async () => {
    const ctx = await openWordTable(
      wordTable([
        ["Item", "2024"],
        ["North", "10"],
      ]) + paragraph("Tail."),
    );
    try {
      // Step 1: edit paragraph.
      editMind(ctx.client, (blocks) => {
        const tail = blocks.find((b) => b.type === "paragraph");
        if (tail?.content?.[0]) tail.content[0].text = "Tail edited.";
        return blocks;
      });
      // Step 2: add a column.
      addColumnAt(ctx.client, 2, ["2025", "12"]);
      // AI suggests row 3.
      suggestTable(ctx.client, [
        ["Item", "2024", "2025"],
        ["North", "10", "12"],
        ["East", "30", "36"],
      ]);
      // Undo column, then undo paragraph edit.
      ctx.undo.undo();
      ctx.undo.undo();
      expect(noteTableWidths(ctx.client)).toEqual([2, 2, 2]);

      // Another client accepts the AI row and deletes the tail paragraph.
      ctx.client.doc.transact(() => {
        resolveProposals(ctx.client.blocks, () => true, "accept");
        const arr = ctx.client.blocks.toArray();
        const pIdx = arr.findIndex(
          (el) => el instanceof Y.XmlElement && el.nodeName === "paragraph",
        );
        if (pIdx >= 0) ctx.client.blocks.delete(pIdx, 1);
      }, "agent");

      // Redo skips the deleted paragraph step and restores the column step.
      ctx.undo.redo();
      expect(noteTableWidths(ctx.client)).toEqual([3, 3, 3]);
      expect(noteTableRows(ctx.client)[2]).toEqual(["East", "30", ""]);
    } finally {
      ctx.core.close();
    }
  }, 20_000);
});
