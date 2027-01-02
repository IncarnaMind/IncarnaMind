import { getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import {
  GENERATED_MARK,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PROPOSAL_ATTRIBUTE,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { child, descendants, elements, parseXml } from "../../src/core/documents/formats/xml";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { proposalsIn } from "../../src/renderer/src/editor/proposalReview";
import {
  outOfDateProposals,
  pendingProposals,
  readProposalAttribute,
  resolveProposals,
} from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, unzip } from "../helpers/docx";
import type { MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { walkWordFile } from "../helpers/sentWordWalk";
import { paragraph, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const NAMED = { citation: () => null, waiting: "", busy: "", yours: "" };
const USER = "Robin Vale";
const DANA = 'w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"';
const schema = getSchema(noteExtensions());

function deletedColumnTableXml(): string {
  const tc = (text: string, delId?: number) => {
    const body = delId
      ? `<w:del w:id="${delId + 100}" ${DANA}><w:r><w:delText>${text}</w:delText></w:r></w:del>`
      : `<w:r><w:t>${text}</w:t></w:r>`;
    return `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${delId ? `<w:cellDel w:id="${delId}" ${DANA}/>` : ""}</w:tcPr><w:p>${body}</w:p></w:tc>`;
  };
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>` +
    `<w:tr>${tc("Outlook")}${tc("67,844")}${tc("94,614", 10)}</w:tr>` +
    `<w:tr>${tc("Harbour")}${tc("41,992")}${tc("98,014", 11)}</w:tr>` +
    `<w:tr>${tc("Quay")}${tc("80,358")}${tc("82,831", 12)}</w:tr>` +
    `</w:tbl>`
  );
}

function cellText(cell: JSONContent): string {
  const out: string[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "text" && node.text) out.push(node.text);
    for (const ch of node.content ?? []) visit(ch);
  };
  visit(cell);
  return out.join("").trim();
}

function noteRows(client: MindClient): string[][] {
  const tbl = (readMind(client).toJSON().content ?? []).find(
    (b: JSONContent) => b.type === "table",
  );
  if (!tbl) throw new Error("Expected table");
  return (tbl.content ?? []).map((row: JSONContent) => (row.content ?? []).map(cellText));
}

function yTable(client: MindClient): Y.XmlElement {
  const found = client.blocks
    .toArray()
    .find((el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table");
  if (!found) throw new Error("Expected Yjs table");
  return found;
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
      width += Math.max(1, Number(tcPr && child(tcPr, "w:gridSpan")?.attrs["w:val"]) || 1);
    }
    widths.push(width);
  }
  return widths;
}

function assertUniformWordExport(bytes: Uint8Array) {
  for (const [label, decision] of [
    ["accept all", () => "accept"],
    ["reject all", () => "reject"],
    ["accept Dana, reject Codex", (a: string) => (a === "Dana Kim" ? "accept" : "reject")],
    ["reject Dana, accept Codex", (a: string) => (a === "Codex" ? "accept" : "reject")],
  ] as [string, (author: string) => "accept" | "reject"][]) {
    const w = wordTableWidths(bytes, decision);
    expect(w.length, label).toBeGreaterThan(0);
    expect(
      w.every((each) => each === w[0]),
      `${label}: [${w.join(", ")}]`,
    ).toBe(true);
  }
}

async function setupDeletedColumnAndAiRow(typeWord?: string) {
  const core = startCore(await createTempDataFolder());
  await core.updateSettings({ user: { authorName: USER, language: "en" } });
  const { mindId, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile({ body: deletedColumnTableXml() + paragraph("After.") }),
    { name: "Report.docx", origin: "own" },
  );
  await client.settled();
  const undo = withProposalUndo(
    new Y.UndoManager(client.blocks, {
      trackedOrigins: new Set([null, "editor"]),
      captureTimeout: 0,
    }),
  );

  // Refuse Dana Kim's deleted column, let Codex suggest a 4th row, then Undo refusing the column.
  client.doc.transact(() => resolveProposals(client.blocks, () => true, "reject"));
  const note = namedNote(client.blocks, NAMED);
  const blockId = [...note.tables.keys()][0] as string;
  const at = note.paragraphs.findIndex((p) => p.blockId === blockId);
  const request = crypto.randomUUID();
  client.doc.transact(() => {
    proposeNamed(
      client.blocks,
      note,
      [
        {
          kind: "rewrite",
          at,
          text: [
            "| Outlook | 67,844 | 94,614 |",
            "| --- | --- | --- |",
            "| Harbour | 41,992 | 98,014 |",
            "| Quay | 80,358 | 82,831 |",
            "| East | 48,301 | 31,569 |",
          ].join("\n"),
        },
      ],
      { ...optionsWith(() => crypto.randomUUID()), request },
    );
    client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
      id: request,
      source: "outside-agent",
      agent: "Codex",
      pairingId: "test",
      createdAt: "2026-11-02T09:00:00.000Z",
    });
  }, "agent");
  undo.undo();

  if (typeWord) {
    client.doc.transact(() => {
      const rows = yTable(client)
        .toArray()
        .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement);
      const aiRow = rows[3] as Y.XmlElement;
      const col3Cell = aiRow
        .toArray()
        .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement)[2] as Y.XmlElement;
      const para = col3Cell.toArray()[0] as Y.XmlElement;
      const text = para.toArray()[0] as Y.XmlText;
      text.insert(text.length, ` ${typeWord}`, { [GENERATED_MARK]: null });
    }, "editor");
  }
  await client.settled();

  const colId = pendingProposals(client.blocks).find((p) => p.id.startsWith(WORD_CHANGE_ID))
    ?.id as string;
  const rowId = readProposalAttribute(
    (
      yTable(client)
        .toArray()
        .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement)[3] as Y.XmlElement
    ).getAttribute(PROPOSAL_ATTRIBUTE),
  )?.id as string;
  expect(colId).toBeTruthy();
  expect(rowId).toBeTruthy();
  return { core, mindId, client, colId, rowId };
}

function editorCellDeleteCount(client: MindClient, colId: string) {
  const doc = schema.nodeFromJSON(readMind(client).toJSON());
  const prop = proposalsIn(doc).find((p) => p.id === colId);
  if (!prop) throw new Error(`Missing proposal ${colId}`);
  const row4CellTexts = prop.ranges
    .filter((r) => r.node === "delete")
    .map((r) => doc.nodeAt(r.from)?.textContent ?? "");
  return { outOfDate: prop.outOfDate, struckCells: row4CellTexts };
}

describe("deleted column beside an AI waiting row (19000806)", () => {
  test("pure AI row does not mark the column deletion out of date, shows struck, and handles all 4 outcomes in both orders", async () => {
    const initial = await setupDeletedColumnAndAiRow();
    try {
      expect(outOfDateProposals(initial.client.blocks).has(initial.colId)).toBe(false);
      const editor = editorCellDeleteCount(initial.client, initial.colId);
      expect(editor.outOfDate).toBe(false);
      expect(editor.struckCells).toContain("31,569");

      for (const opts of [
        { format: "docx" as const },
        { format: "docx" as const, trackChanges: true },
        { format: "docx" as const, cleanCopy: true },
      ]) {
        const { data } = await initial.core.exportMind(initial.mindId, opts);
        assertUniformWordExport(data);
        if (!opts.cleanCopy) {
          const accepted = acceptedParagraphs(
            unzip(data).get("word/document.xml")?.toString("utf8") ?? "",
          );
          expect(accepted).toContain("East");
          expect(accepted).toContain("48,301");
          expect(accepted).not.toContain("31,569");
        }
      }
    } finally {
      initial.core.close();
    }

    for (const order of ["col-first", "row-first"] as const) {
      for (const colOutcome of ["accept", "reject"] as const) {
        for (const rowOutcome of ["accept", "reject"] as const) {
          const ctx = await setupDeletedColumnAndAiRow();
          try {
            const decideCol = () =>
              ctx.client.doc.transact(() =>
                resolveProposals(ctx.client.blocks, (p) => p.id === ctx.colId, colOutcome),
              );
            const decideRow = () =>
              ctx.client.doc.transact(() =>
                resolveProposals(ctx.client.blocks, (p) => p.id === ctx.rowId, rowOutcome),
              );
            if (order === "col-first") {
              decideCol();
              decideRow();
            } else {
              decideRow();
              decideCol();
            }
            await ctx.client.settled();
            const label = `${order} col=${colOutcome} row=${rowOutcome}`;
            const rows = noteRows(ctx.client);
            expect(
              rows.every((r) => r.length === rows[0]?.length),
              label,
            ).toBe(true);

            if (order === "row-first" && rowOutcome === "accept" && colOutcome === "accept") {
              // Once the User accepts the AI row, its 31,569 is theirs so the column deletion
              // becomes out of date and cannot silently delete it.
              expect(outOfDateProposals(ctx.client.blocks).has(ctx.colId), label).toBe(true);
              expect(rows[3], label).toEqual(["East", "48,301", "31,569"]);
            } else if (colOutcome === "accept" && rowOutcome === "accept") {
              expect(rows, label).toHaveLength(4);
              expect(rows[3], label).toEqual(["East", "48,301"]);
            } else if (colOutcome === "accept" && rowOutcome === "reject") {
              expect(rows, label).toEqual([
                ["Outlook", "67,844"],
                ["Harbour", "41,992"],
                ["Quay", "80,358"],
              ]);
            } else if (colOutcome === "reject" && rowOutcome === "accept") {
              expect(rows, label).toHaveLength(4);
              expect(rows[3], label).toEqual(["East", "48,301", "31,569"]);
            } else {
              expect(rows, label).toEqual([
                ["Outlook", "67,844", "94,614"],
                ["Harbour", "41,992", "98,014"],
                ["Quay", "80,358", "82,831"],
              ]);
            }

            const { data } = await ctx.core.exportMind(ctx.mindId, {
              format: "docx",
              trackChanges: true,
            });
            assertUniformWordExport(data);
          } finally {
            ctx.core.close();
          }
        }
      }
    }
  }, 60_000);

  test("User typing one word into the AI cell protects it in Note, editor, Word export, and all 4 outcomes in both orders", async () => {
    const initial = await setupDeletedColumnAndAiRow("confirmed");
    try {
      expect(outOfDateProposals(initial.client.blocks).has(initial.colId)).toBe(true);
      const editor = editorCellDeleteCount(initial.client, initial.colId);
      expect(editor.outOfDate).toBe(true);
      expect(editor.struckCells.some((text) => text.includes("confirmed"))).toBe(false);

      for (const opts of [
        { format: "docx" as const },
        { format: "docx" as const, trackChanges: true },
        { format: "docx" as const, includeMyComments: true, markAiText: true },
      ]) {
        const { data } = await initial.core.exportMind(initial.mindId, opts);
        assertUniformWordExport(data);
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        const accepted = acceptedParagraphs(xml).join(" ");
        expect(accepted).toContain("confirmed");
        expect(xml).not.toContain("<w:cellDel");
      }
      const clean = await initial.core.exportMind(initial.mindId, {
        format: "docx",
        cleanCopy: true,
      });
      assertUniformWordExport(clean.data);
    } finally {
      initial.core.close();
    }

    for (const order of ["col-first", "row-first"] as const) {
      for (const colOutcome of ["accept", "reject"] as const) {
        for (const rowOutcome of ["accept", "reject"] as const) {
          const ctx = await setupDeletedColumnAndAiRow("confirmed");
          try {
            const decideCol = () =>
              ctx.client.doc.transact(() =>
                resolveProposals(ctx.client.blocks, (p) => p.id === ctx.colId, colOutcome),
              );
            const decideRow = () =>
              ctx.client.doc.transact(() =>
                resolveProposals(ctx.client.blocks, (p) => p.id === ctx.rowId, rowOutcome),
              );
            if (order === "col-first") {
              decideCol();
              decideRow();
            } else {
              decideRow();
              decideCol();
            }
            await ctx.client.settled();
            const label = `typed ${order} col=${colOutcome} row=${rowOutcome}`;
            const rows = noteRows(ctx.client);
            expect(rows, label).toHaveLength(4);
            expect(
              rows.every((r) => r.length === 3),
              label,
            ).toBe(true);
            expect(rows[3]?.[2], label).toContain("confirmed");

            const { data } = await ctx.core.exportMind(ctx.mindId, {
              format: "docx",
              trackChanges: true,
            });
            assertUniformWordExport(data);
            const accepted = acceptedParagraphs(
              unzip(data).get("word/document.xml")?.toString("utf8") ?? "",
            ).join(" ");
            expect(accepted, label).toContain("confirmed");
          } finally {
            ctx.core.close();
          }
        }
      }
    }
  }, 60_000);

  test("re-importing a table with an inserted row above ordinary rows keeps the column deletion current in document order", async () => {
    const bob = 'w:author="Bob Ray" w:date="2026-10-03T09:00:00Z"';
    const tc = (text: string, delId?: number, insByBob = false) => {
      const run = `<w:r><w:t>${text}</w:t></w:r>`;
      const body = delId
        ? insByBob
          ? `<w:ins w:id="${delId + 200}" ${bob}>${run}</w:ins>`
          : `<w:del w:id="${delId + 100}" ${DANA}><w:r><w:delText>${text}</w:delText></w:r></w:del>`
        : insByBob
          ? `<w:ins w:id="${delId ?? 300}" ${bob}>${run}</w:ins>`
          : run;
      return `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${delId ? `<w:cellDel w:id="${delId}" ${DANA}/>` : ""}</w:tcPr><w:p>${body}</w:p></w:tc>`;
    };
    const body =
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
      `<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>` +
      `<w:tr><w:trPr><w:ins w:id="20" ${bob}/></w:trPr>${tc("InsertedFirst", undefined, true)}${tc("11,111", undefined, true)}${tc("22,222", 10, true)}</w:tr>` +
      `<w:tr>${tc("Outlook")}${tc("67,844")}${tc("94,614", 11)}</w:tr>` +
      `<w:tr>${tc("Harbour")}${tc("41,992")}${tc("98,014", 12)}</w:tr>` +
      `</w:tbl>${paragraph("After.")}`;
    for (const rejectRowFirst of [false, true]) {
      const core = startCore(await createTempDataFolder());
      try {
        const { client } = await importWordBytes(
          core,
          await createTempDataFolder(),
          wordFile({ body }),
          {
            name: "TopInserted.docx",
            origin: "own",
          },
        );
        await client.settled();
        expect([...outOfDateProposals(client.blocks)]).toEqual([]);
        const proposals = pendingProposals(client.blocks);
        const colProp = proposals.find((p) => p.id.includes("cellDel")) as { id: string };
        const rowProp = proposals.find((p) => p.id.includes("ins")) as { id: string };
        if (rejectRowFirst) {
          client.doc.transact(() =>
            resolveProposals(client.blocks, (p) => p.id === rowProp.id, "reject"),
          );
          expect([...outOfDateProposals(client.blocks)]).toEqual([]);
        }
        client.doc.transact(() =>
          resolveProposals(client.blocks, (p) => p.id === colProp.id, "accept"),
        );
        const rows = noteRows(client);
        expect(rows.every((r) => r.length === 2)).toBe(true);
        expect(rows).toHaveLength(rejectRowFirst ? 2 : 3);
      } finally {
        core.close();
      }
    }
  }, 20_000);

  test("unmarked blockMath directly inside the AI row deleted-column cell is protected in Note and Word export", async () => {
    const ctx = await setupDeletedColumnAndAiRow();
    try {
      ctx.client.doc.transact(() => {
        const rows = yTable(ctx.client)
          .toArray()
          .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement);
        const aiRow = rows[3] as Y.XmlElement;
        const col3Cell = aiRow
          .toArray()
          .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement)[2] as Y.XmlElement;
        const math = new Y.XmlElement("blockMath");
        (math as unknown as Y.XmlElement<Record<string, string>>).setAttribute("latex", "x+1");
        col3Cell.insert(col3Cell.length, [math]);
      }, "editor");
      await ctx.client.settled();

      expect(outOfDateProposals(ctx.client.blocks).has(ctx.colId)).toBe(true);
      const { data } = await ctx.core.exportMind(ctx.mindId, {
        format: "docx",
        trackChanges: true,
      });
      assertUniformWordExport(data);
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(xml).not.toContain("<w:cellDel");
      expect(xml).toContain("m:oMath");
    } finally {
      ctx.core.close();
    }
  }, 20_000);

  test("regression seeds 19000603, 19000806, 19000940, 19001399, and 23001231 pass the Word walk", async () => {
    for (const seed of [19000603, 19000806, 19000940, 19001399, 23001231]) {
      const result = await walkWordFile(seed);
      expect(result.faults, `seed ${seed}: ${result.steps.join(" > ")}`).toEqual([]);
    }
  }, 90_000);
});
