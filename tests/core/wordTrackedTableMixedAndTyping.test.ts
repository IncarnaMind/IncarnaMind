/**
 * Whole-table Word Proposals with non-belonging suggested/added rows (seed 16252282) and typing
 * over absorbed Word tracked rows, columns, and tables (seed 16251886) across Note decisions,
 * Clean Copy, Markdown, Word export (`as it is` and `trackChanges`), and Undo (#5192).
 */
import crypto from "node:crypto";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { child, descendants, parseXml } from "../../src/core/documents/formats/xml";
import { readBlocks, reviewReading } from "../../src/core/mindText";
import {
  outOfDateProposals,
  pendingProposals,
  proposalRequestOf,
  readProposalAttribute,
} from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "../helpers/docx";
import { editMind, readMind, resolveChanges } from "../helpers/minds";
import { packageFaults } from "../helpers/sentPackage";
import { paragraph, run, tracked, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const CHEN = 'w:author="陈伟" w:date="2026-10-02T09:00:00Z"';
const LUIS = 'w:author="Luis Ortega" w:date="2026-10-02T09:00:00Z"';
const NAMED = { citation: () => null, waiting: "", busy: "" };
const READ_OPTS = {
  includeQuestions: false,
  footnote: () => ({ source: "", unverified: false }),
  trimBeforeCitation: false,
};

const cellXml = (inside: string, tcPr = "") =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${inside}</w:tc>`;

const tblXml = (cols: number, rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2400"/>'.repeat(cols)}</w:tblGrid>${rows.join("")}</w:tbl>`;

function wholeTrackedTableDoc(kind: "del" | "ins") {
  const wrap = (id: number, text: string) =>
    kind === "del"
      ? `<w:del w:id="${id}" ${CHEN}><w:r><w:delText>${text}</w:delText></w:r></w:del>`
      : `<w:ins w:id="${id}" ${CHEN}><w:r><w:t>${text}</w:t></w:r></w:ins>`;
  const trMark = (id: number) => `<w:trPr><w:${kind} w:id="${id}" ${CHEN}/></w:trPr>`;
  return wordFile({
    body:
      paragraph(run("Before table.")) +
      tblXml(2, [
        `<w:tr>${trMark(10)}${cellXml(paragraph(wrap(11, "展望")))}${cellXml(paragraph(wrap(12, "96,170")))}</w:tr>`,
        `<w:tr>${trMark(13)}${cellXml(paragraph(wrap(14, "货运收入")))}${cellXml(paragraph(wrap(15, "75,119")))}</w:tr>`,
      ]) +
      paragraph(run("货运收入核定为19,779万元，已经审计。")),
  });
}

function suggestRowOnFirstTable(blocks: Y.XmlFragment, cells: [string, string]): string {
  const note = namedNote(blocks, NAMED);
  const [blockId, table] = [...note.tables][0] ?? [];
  if (!blockId || !table) throw new Error("No table found");
  const rows = table.rows.map((r) => r.cells.map((c) => c.shown));
  const [first = [], ...rest] = [...rows, cells];
  const text = [first, first.map(() => "---"), ...rest]
    .map((r) => `| ${r.join(" | ")} |`)
    .join("\n");
  const at = note.paragraphs.findIndex((p) => p.blockId === blockId);
  const request = crypto.randomUUID();
  blocks.doc?.transact(() => {
    proposeNamed(blocks, note, [{ kind: "rewrite", at, text }], {
      ...optionsWith(() => crypto.randomUUID()),
      request,
    });
  }, "agent");
  return request;
}

describe("whole-table Word Proposal with a suggested row (seed 16252282)", () => {
  test("whole-removed table: refuse -> suggest row -> undo keeps Codex row on Word export, Accept, Clean Copy, and applied read", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const { mindId, client } = await importWordBytes(core, dataDir, wholeTrackedTableDoc("del"), {
        name: "WholeDel.docx",
        origin: "own",
      });
      const undo = withProposalUndo(
        new Y.UndoManager(client.blocks, { trackedOrigins: new Set([null, "editor"]) }),
      );

      const wordId = pendingProposals(client.blocks)[0]?.id ?? "";
      expect(wordId.startsWith(WORD_CHANGE_ID)).toBe(true);
      await resolveChanges(client, "reject", (id) => id === wordId);
      const aiRequest = suggestRowOnFirstTable(client.blocks, ["East", "79,832"]);
      await client.settled();
      undo.undo();
      await client.settled();

      expect(outOfDateProposals(client.blocks).has(wordId)).toBe(false);

      for (const trackChanges of [false, true]) {
        const { data } = await core.exportMind(mindId, {
          format: "docx",
          ...(trackChanges && { trackChanges: true }),
        });
        const parts = unzip(data);
        expect(packageFaults(parts)).toEqual([]);
        const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
        expect(acceptedParagraphs(xml)).toEqual([
          "Before table.",
          "East",
          "79,832",
          "货运收入核定为19,779万元，已经审计。",
        ]);
        expect(rejectedParagraphs(xml)).toEqual([
          "Before table.",
          "展望",
          "96,170",
          "货运收入",
          "75,119",
          "货运收入核定为19,779万元，已经审计。",
        ]);
      }

      const applied = readBlocks(client.blocks, {
        ...READ_OPTS,
        review: reviewReading(client.blocks, new Set([wordId, aiRequest])),
      });
      const appliedTable = applied.find((b) => b.kind === "table");
      expect(appliedTable?.kind === "table" && appliedTable.rows.length).toBe(1);

      await resolveChanges(client, "accept", (id) => id === wordId);
      expect(pendingProposals(client.blocks).map((p) => p.request)).toEqual([aiRequest]);
      expect(readMind(client).textContent).toContain("East");
      expect(readMind(client).textContent).toContain("79,832");
      expect(readMind(client).textContent).not.toContain("96,170");

      undo.undo();
      await client.settled();
      await resolveChanges(client, "accept");
      expect(pendingProposals(client.blocks)).toEqual([]);
      expect(readMind(client).textContent).toContain("East");
      expect(readMind(client).textContent).toContain("79,832");
      expect(readMind(client).textContent).not.toContain("96,170");
    } finally {
      core.close();
    }
  });

  test("whole-added table: accept -> suggest row -> undo keeps Codex row on Reject of table, and removes empty table on Reject All", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const { client } = await importWordBytes(core, dataDir, wholeTrackedTableDoc("ins"), {
        name: "WholeIns.docx",
        origin: "own",
      });
      const undo = withProposalUndo(
        new Y.UndoManager(client.blocks, { trackedOrigins: new Set([null, "editor"]) }),
      );

      const wordId = pendingProposals(client.blocks)[0]?.id ?? "";
      await resolveChanges(client, "accept", (id) => id === wordId);
      const aiRequest = suggestRowOnFirstTable(client.blocks, ["East", "79,832"]);
      await client.settled();
      undo.undo();
      await client.settled();

      await resolveChanges(client, "reject", (id) => id === wordId);
      expect(pendingProposals(client.blocks).map((p) => p.request)).toEqual([aiRequest]);
      expect(readMind(client).textContent).toContain("79,832");
      expect(readMind(client).textContent).not.toContain("96,170");

      undo.undo();
      await client.settled();
      await resolveChanges(client, "reject");
      expect(pendingProposals(client.blocks)).toEqual([]);
      expect(readMind(client).textContent).not.toContain("79,832");
      expect(readMind(client).textContent).not.toContain("96,170");
      expect(readMind(client).textContent).toContain("货运收入核定为19,779万元，已经审计。");
    } finally {
      core.close();
    }
  });
});

describe("typing over absorbed Word tracked table rows, columns, and whole tables (seed 16251886)", () => {
  test("replacing all cells of Luis's added row keeps User words and agrees between Note and re-imported Word file", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const original = wordFile({
        body:
          tblXml(2, [
            `<w:tr>${cellXml(paragraph(run("Outlook")))}${cellXml(paragraph(run("46,013")))}</w:tr>`,
            `<w:tr><w:trPr><w:ins w:id="105" ${LUIS}/></w:trPr>` +
              `${cellXml(paragraph(tracked("ins", 104, "Luis Ortega", "Harbour staff costs")))}` +
              `${cellXml(paragraph(tracked("ins", 101, "Luis Ortega", "65,755 ") + tracked("del", 102, "Dana Kim", "82,734 ") + tracked("ins", 103, "Luis Ortega", "73,759")))}</w:tr>`,
          ]) +
          paragraph(
            tracked("del", 106, "Dana Kim", "62,746") + tracked("ins", 107, "Dana Kim", "90,203"),
          ),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "AddedRow.docx",
        origin: "own",
      });
      const undo = withProposalUndo(
        new Y.UndoManager(client.blocks, { trackedOrigins: new Set([null, "editor"]) }),
      );

      editMind(client, (blocks) => {
        const tbl = blocks[0];
        const r1 = tbl?.content?.[1];
        const prop = readProposalAttribute(r1?.attrs?.[PROPOSAL_ATTRIBUTE]);
        if (r1?.attrs && prop) {
          delete r1.attrs[PROPOSAL_ATTRIBUTE];
          const mark = {
            type: PROPOSAL_INSERT_MARK,
            attrs: { id: prop.id, request: prop.request, target: prop.target ?? null },
          };
          const c2p = r1.content?.[1]?.content?.[0];
          for (const node of c2p?.content ?? []) {
            if (
              node.type === "text" &&
              !(node.marks ?? []).some(
                (m) => m.type === PROPOSAL_INSERT_MARK || m.type === PROPOSAL_DELETE_MARK,
              )
            ) {
              node.marks = [...(node.marks ?? []), mark];
            }
          }
          const c1p = r1.content?.[0]?.content?.[0];
          if (c1p) c1p.content = [{ type: "text", text: "13,452" }];
        }
        return blocks;
      });
      await client.settled();

      editMind(client, (blocks) => {
        const c2p = blocks[0]?.content?.[1]?.content?.[1]?.content?.[0];
        if (c2p) c2p.content = [{ type: "text", text: "42,779" }];
        return blocks;
      });
      await client.settled();

      const authorsOf = (doc: Y.Doc, fr: Y.XmlFragment) =>
        [
          ...new Set(
            pendingProposals(fr).map((p) => {
              const req = proposalRequestOf(doc, p.request);
              return req?.source === "word-change" ? req.author : null;
            }),
          ),
        ].sort();
      expect(authorsOf(client.doc, client.blocks)).toEqual(["Dana Kim"]);

      const asIs = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(asIs.data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(acceptedParagraphs(xml)).toContain("13,452");
      expect(acceptedParagraphs(xml)).toContain("42,779");
      expect(rejectedParagraphs(xml)).toContain("13,452");
      expect(rejectedParagraphs(xml)).toContain("42,779");
      const reimported = await importWordBytes(core, dataDir, Buffer.from(asIs.data), {
        name: "Sent.docx",
        origin: "own",
      });
      expect(authorsOf(reimported.client.doc, reimported.client.blocks)).toEqual(["Dana Kim"]);

      const trackedOut = await core.exportMind(mindId, { format: "docx", trackChanges: true });
      const trackedXml = unzip(trackedOut.data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(acceptedParagraphs(trackedXml)).toContain("13,452");
      expect(acceptedParagraphs(trackedXml)).toContain("42,779");

      undo.undo();
      undo.undo();
      await client.settled();
      const restored = await core.exportMind(mindId, { format: "docx" });
      expect(unzip(restored.data).get("word/document.xml")?.toString("utf8")).toBe(
        unzip(original).get("word/document.xml")?.toString("utf8"),
      );
    } finally {
      core.close();
    }
  });

  test.each(["del", "ins"] as const)(
    "whole-table Word %s pushed down to untouched Row 2 keeps <w:trPr><w:%s/> on Row 2 while stripping Row 1",
    async (kind) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      try {
        const original = wholeTrackedTableDoc(kind);
        const { mindId, client } = await importWordBytes(core, dataDir, original, {
          name: `Whole-${kind}.docx`,
          origin: "own",
        });

        editMind(client, (blocks) => {
          const tbl = blocks[1];
          const prop = readProposalAttribute(tbl?.attrs?.[PROPOSAL_ATTRIBUTE]);
          if (tbl?.attrs && prop) {
            delete tbl.attrs[PROPOSAL_ATTRIBUTE];
            const r0 = tbl.content?.[0];
            const r1 = tbl.content?.[1];
            if (r1) r1.attrs = { ...r1.attrs, [PROPOSAL_ATTRIBUTE]: { ...prop } };
            const mark = {
              type: kind === "ins" ? PROPOSAL_INSERT_MARK : PROPOSAL_DELETE_MARK,
              attrs: { id: prop.id, request: prop.request, target: prop.target ?? null },
            };
            const c1p = r0?.content?.[1]?.content?.[0];
            for (const node of c1p?.content ?? []) {
              if (node.type === "text") node.marks = [...(node.marks ?? []), mark];
            }
            const c0p = r0?.content?.[0]?.content?.[0];
            if (c0p) c0p.content = [{ type: "text", text: "Mine" }];
          }
          return blocks;
        });
        await client.settled();

        for (const trackChanges of [false, true]) {
          const { data } = await core.exportMind(mindId, {
            format: "docx",
            ...(trackChanges && { trackChanges: true }),
          });
          const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
          const trs = descendants(parseXml(xml), "w:tr");
          expect(trs.length).toBe(2);
          const tag = kind === "del" ? "w:del" : "w:ins";
          const tr0Pr = trs[0] && child(trs[0], "w:trPr");
          const tr1Pr = trs[1] && child(trs[1], "w:trPr");
          expect(tr0Pr ? child(tr0Pr, tag) : undefined).toBeUndefined();
          expect(tr1Pr ? child(tr1Pr, tag) : undefined).toBeDefined();
          expect(acceptedParagraphs(xml)).toContain("Mine");
          if (kind === "del") {
            expect(acceptedParagraphs(xml)).not.toContain("75,119");
            expect(acceptedParagraphs(xml)).not.toContain("96,170");
            expect(rejectedParagraphs(xml)).toContain("75,119");
          } else {
            expect(acceptedParagraphs(xml)).toContain("75,119");
            expect(rejectedParagraphs(xml)).not.toContain("75,119");
            expect(rejectedParagraphs(xml)).not.toContain("96,170");
          }
        }
      } finally {
        core.close();
      }
    },
  );

  test("demoted added row with nested opposite-kind deletion keeps nested text on Reject All in both Note and Word", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const original = wordFile({
        body: tblXml(2, [
          `<w:tr>${cellXml(paragraph(run("Header")))}${cellXml(paragraph(run("Amount")))}</w:tr>`,
          `<w:tr><w:trPr><w:ins w:id="105" ${LUIS}/></w:trPr>` +
            `${cellXml(paragraph(tracked("ins", 104, "Luis Ortega", "Original")))}` +
            `${cellXml(paragraph(tracked("ins", 101, "Luis Ortega", "Left ") + tracked("del", 102, "Dana Kim", "Middle ") + tracked("ins", 103, "Luis Ortega", "Right")))}</w:tr>`,
        ]),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, original, {
        name: "NestedRejectParity.docx",
        origin: "own",
      });
      // Demote Luis's row proposal onto untouched Cell 2 runs while replacing Cell 1 with "Mine".
      editMind(client, (blocks) => {
        const r1 = blocks[0]?.content?.[1];
        const prop = readProposalAttribute(r1?.attrs?.[PROPOSAL_ATTRIBUTE]);
        if (r1?.attrs && prop) {
          delete r1.attrs[PROPOSAL_ATTRIBUTE];
          const mark = {
            type: PROPOSAL_INSERT_MARK,
            attrs: { id: prop.id, request: prop.request, target: prop.target ?? null },
          };
          const c2p = r1.content?.[1]?.content?.[0];
          for (const node of c2p?.content ?? []) {
            if (
              node.type === "text" &&
              !(node.marks ?? []).some(
                (m) => m.type === PROPOSAL_INSERT_MARK || m.type === PROPOSAL_DELETE_MARK,
              )
            ) {
              node.marks = [...(node.marks ?? []), mark];
            }
          }
          const c1p = r1.content?.[0]?.content?.[0];
          if (c1p) c1p.content = [{ type: "text", text: "Mine" }];
        }
        return blocks;
      });
      await client.settled();

      // Word Reject All keeps Mine and restores Dana's Middle (neither wrapped in Luis's ins).
      const sent = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(sent.data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(rejectedParagraphs(xml)).toEqual(["Header", "Amount", "Mine", "Middle "]);

      // Note Reject All matches Word Reject All.
      await resolveChanges(client, "reject");
      expect(readMind(client).textContent).toBe("HeaderAmountMineMiddle ");
    } finally {
      core.close();
    }
  });

  test("accepting whole-table Word deletion after adding a row and a column does not re-emit deleted base rows (seed 17000216)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const { mindId, client } = await importWordBytes(core, dataDir, wholeTrackedTableDoc("del"), {
        name: "AcceptWholeThenWiden.docx",
        origin: "own",
      });
      // Push whole-table proposal onto existing rows and append a User row.
      editMind(client, (blocks) => {
        const tbl = blocks[1];
        const prop = readProposalAttribute(tbl?.attrs?.[PROPOSAL_ATTRIBUTE]);
        if (tbl?.attrs && prop) {
          delete tbl.attrs[PROPOSAL_ATTRIBUTE];
          for (const existing of tbl.content ?? []) {
            existing.attrs = { ...existing.attrs, [PROPOSAL_ATTRIBUTE]: { ...prop } };
          }
          tbl.content?.push({
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1 },
                content: [{ type: "paragraph", content: [{ type: "text", text: "East" }] }],
              },
              {
                type: "tableCell",
                attrs: { colspan: 1, rowspan: 1 },
                content: [{ type: "paragraph", content: [{ type: "text", text: "28,401" }] }],
              },
            ],
          });
        }
        return blocks;
      });
      await client.settled();

      // Accept the Word deletion (drops the 2 original rows, keeping East | 28,401), then add a 3rd column.
      await resolveChanges(client, "accept");
      editMind(client, (blocks) => {
        const row0 = blocks[1]?.content?.[0];
        row0?.content?.push({
          type: "tableCell",
          attrs: { colspan: 1, rowspan: 1 },
          content: [{ type: "paragraph", content: [{ type: "text", text: "Notes" }] }],
        });
        return blocks;
      });
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx", trackChanges: true });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      const trs = descendants(parseXml(xml), "w:tr");
      expect(trs).toHaveLength(1);
      expect(acceptedParagraphs(xml)).toContain("Notes");
    } finally {
      core.close();
    }
  });

  const aiRemovesRow = (blocks: Y.XmlFragment, drop: number) => {
    const note = namedNote(blocks, NAMED);
    const [blockId, table] = [...note.tables][0] ?? [];
    if (!blockId || !table) throw new Error("No table found");
    const rows = table.rows.map((r) => r.cells.map((c) => c.shown)).filter((_, at) => at !== drop);
    const [first = [], ...rest] = rows;
    const text = [first, first.map(() => "---"), ...rest]
      .map((r) => `| ${r.join(" | ")} |`)
      .join("\n");
    const at = note.paragraphs.findIndex((p) => p.blockId === blockId);
    const request = crypto.randomUUID();
    blocks.doc?.transact(() => {
      proposeNamed(blocks, note, [{ kind: "rewrite", at, text }], {
        ...optionsWith(() => crypto.randomUUID()),
        request,
      });
    }, "agent");
    return request;
  };

  for (const kind of ["ins", "del"] as const) {
    for (const outcome of ["accept", "reject"] as const) {
      for (const rowKind of ["insert", "delete"] as const) {
        test(`whole-table Word ${kind} + AI ${rowKind} row -> ${outcome} Word table`, async () => {
          const dataDir = await createTempDataFolder();
          const core = startCore(dataDir);
          try {
            const { mindId, client } = await importWordBytes(
              core,
              dataDir,
              wholeTrackedTableDoc(kind),
              {
                name: `OwnRows-${kind}-${rowKind}-${outcome}.docx`,
                origin: "own",
              },
            );
            const undo = withProposalUndo(
              new Y.UndoManager(client.blocks, { trackedOrigins: new Set([null, "editor"]) }),
            );
            const wordId = pendingProposals(client.blocks)[0]?.id ?? "";
            // Resolve the table so the AI can propose a row change, then Undo to put both on the same table.
            await resolveChanges(
              client,
              kind === "ins" ? "accept" : "reject",
              (id) => id === wordId,
            );
            if (rowKind === "insert") suggestRowOnFirstTable(client.blocks, ["新航线", "79,832"]);
            else aiRemovesRow(client.blocks, 1);
            await client.settled();
            undo.undo();
            await client.settled();

            // Word table must never be marked out of date by an AI row insert or AI row delete.
            expect(outOfDateProposals(client.blocks).has(wordId)).toBe(false);

            await resolveChanges(client, outcome, (id) => id === wordId);
            expect(pendingProposals(client.blocks).some((p) => p.id === wordId)).toBe(false);

            const tableGone =
              (kind === "ins" && outcome === "reject") || (kind === "del" && outcome === "accept");
            const tbl = client.blocks
              .toArray()
              .find((b): b is Y.XmlElement => b instanceof Y.XmlElement && b.nodeName === "table");
            const { data } = await core.exportMind(mindId, { format: "docx" });
            const parts = unzip(data);
            expect(packageFaults(parts)).toEqual([]);
            const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";

            if (tableGone && rowKind === "delete") {
              // Own row with AI delete goes with the whole table.
              expect(tbl).toBeUndefined();
              expect(pendingProposals(client.blocks)).toEqual([]);
              expect(acceptedParagraphs(xml)).toEqual([
                "Before table.",
                "货运收入核定为19,779万元，已经审计。",
              ]);
              expect(rejectedParagraphs(xml)).toEqual([
                "Before table.",
                "货运收入核定为19,779万元，已经审计。",
              ]);
            } else if (tableGone && rowKind === "insert") {
              // Distinct AI-inserted row outlives the Word table.
              expect(tbl).toBeDefined();
              expect(tbl?.length).toBe(1);
              expect(acceptedParagraphs(xml)).toContain("79,832");
              expect(acceptedParagraphs(xml)).not.toContain("96,170");
              expect(rejectedParagraphs(xml)).not.toContain("79,832");
            } else if (!tableGone && rowKind === "delete") {
              // Table stays; AI row delete stays waiting on Row 1.
              expect(tbl?.length).toBe(2);
              expect(pendingProposals(client.blocks)).toHaveLength(1);
              expect(acceptedParagraphs(xml)).toContain("96,170");
              expect(acceptedParagraphs(xml)).not.toContain("75,119");
              expect(rejectedParagraphs(xml)).toContain("75,119");
            } else {
              // Table stays; AI row insert stays waiting on Row 2.
              expect(tbl?.length).toBe(3);
              expect(pendingProposals(client.blocks)).toHaveLength(1);
              expect(acceptedParagraphs(xml)).toContain("96,170");
              expect(acceptedParagraphs(xml)).toContain("79,832");
              expect(rejectedParagraphs(xml)).toContain("96,170");
              expect(rejectedParagraphs(xml)).not.toContain("79,832");
            }
          } finally {
            core.close();
          }
        });
      }
    }
  }
});
