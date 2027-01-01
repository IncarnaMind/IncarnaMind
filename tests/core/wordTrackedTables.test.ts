import { describe, expect, test } from "vitest";
import type * as Y from "yjs";
import { MIND_WORD_FIELD, PROPOSAL_ATTRIBUTE, WORD_CHANGE_ID } from "../../src/core";
import { inlinePieces, isRemoved } from "../../src/core/answers/checks/inlinePieces";
import { tableStructureOf } from "../../src/core/answers/checks/tableStructure";
import { elementMarkdown } from "../../src/core/answers/contextText";
import { extractDocx } from "../../src/core/documents/formats/docx";
import { child, descendants, elements, parseXml } from "../../src/core/documents/formats/xml";
import { searchableBlockText } from "../../src/core/mindSearchText";
import { reviewReading } from "../../src/core/mindText";
import { withTheirChangesAccepted } from "../../src/core/shownChanges";
import { gridOf, outOfDateProposals, pendingProposals } from "../../src/shared/proposals";
import { cellsInColumnsOf } from "../../src/shared/tableRows";
import { setWordSource, wordFingerprint, wordSourceOf } from "../../src/shared/wordFiles";
import {
  WORD_TABLE_CHANGES_VERSION,
  wordTableChangesVersionOf,
} from "../../src/shared/wordTableVersion";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, resolveChanges, writeMind } from "../helpers/minds";
import { packageFaults } from "../helpers/sentPackage";
import { paragraph, run, tracked, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const DANA = 'w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"';
const USER = "Robin Vale";

const cellXml = (inside: string, tcPr = "") =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${inside}</w:tc>`;

const tblXml = (cols: number, rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2400"/>'.repeat(cols)}</w:tblGrid>${rows.join("")}</w:tbl>`;

function rowWidths(
  documentXml: string,
  decision: (author: string) => "accept" | "reject",
): number[] {
  const root = parseXml(documentXml);
  const tbl = descendants(root, "w:tbl")[0];
  if (!tbl) return [];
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

const uniform = (widths: readonly number[]) =>
  widths.length > 0 && widths.every((w) => w === widths[0]);

async function openWordBody(body: string) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  const bytes = wordFile({ body });
  const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
    name: "Report.docx",
    origin: "own",
  });
  return { core, dataDir, mindId, client, bytes };
}

async function exportDocx(
  core: ReturnType<typeof startCore>,
  mindId: string,
  options: Parameters<ReturnType<typeof startCore>["exportMind"]>[1] = { format: "docx" },
) {
  const sent = await core.exportMind(mindId, options);
  const parts = unzip(sent.data);
  const document = parts.get("word/document.xml")?.toString("utf8") ?? "";
  expect(packageFaults(parts)).toEqual([]);
  return { data: sent.data, parts, document };
}

describe("Word tracked table changes (#5192)", () => {
  test("removed row (w:trPr/w:del): shows as removal, Keep strips w:del, Remove omits row, typing keeps figure", async () => {
    const body = tblXml(2, [
      `<w:tr>${cellXml(paragraph(run("Region")))}${cellXml(paragraph(run("Amount")))}</w:tr>`,
      `<w:tr><w:trPr><w:del w:id="10" ${DANA}/></w:trPr>${cellXml(paragraph(tracked("del", 11, "Dana Kim", "West")))}${cellXml(paragraph(tracked("del", 12, "Dana Kim", "1,200")))}</w:tr>`,
      `<w:tr>${cellXml(paragraph(run("East")))}${cellXml(paragraph(run("3,400")))}</w:tr>`,
    ]);

    // 1. Imported as one pending Word row deletion.
    const { core, mindId, client } = await openWordBody(body);
    try {
      const waiting = pendingProposals(client.blocks);
      expect(waiting).toHaveLength(1);
      expect(waiting[0]?.id.startsWith(WORD_CHANGE_ID)).toBe(true);
      const tableJson = readMind(client).toJSON().content?.[0];
      expect(tableJson?.content?.[1]?.attrs?.proposal?.kind).toBe("delete");
      expect(outOfDateProposals(client.blocks).size).toBe(0);

      // Untouched export preserves <w:trPr><w:del>.
      const untouched = await exportDocx(core, mindId);
      expect(untouched.document).toMatch(/<w:trPr><w:del\b/);
      expect(acceptedParagraphs(untouched.document)).toEqual(["Region", "Amount", "East", "3,400"]);
      expect(rejectedParagraphs(untouched.document)).toEqual([
        "Region",
        "Amount",
        "West",
        "1,200",
        "East",
        "3,400",
      ]);

      // Clean copy & theirChanges: "accepted" Markdown omit the removed row.
      const md = await core.exportMind(mindId, { format: "markdown", theirChanges: "accepted" });
      const mdText = new TextDecoder().decode(md.data);
      expect(mdText).toContain("3,400");
      expect(mdText).not.toContain("1,200");
      expect(mdText).not.toContain("West");

      // Typing a figure in the removed row makes it out of date and keeps the figure on export.
      editMind(client, (blocks) =>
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
                          c !== 1
                            ? cell
                            : {
                                ...cell,
                                content: [
                                  { type: "paragraph", content: [{ type: "text", text: "9,850" }] },
                                ],
                              },
                        ),
                      },
                ),
              },
        ),
      );
      await client.settled();
      expect(outOfDateProposals(client.blocks).size).toBe(1);
      const editedOut = await exportDocx(core, mindId);
      expect(editedOut.document).not.toMatch(/<w:trPr>[\s\S]*?<w:del\b/);
      expect(acceptedParagraphs(editedOut.document)).toContain("9,850");
    } finally {
      core.close();
    }

    // 2. Reject (Keep) keeps the row and unwraps absorbed <w:del> runs.
    const keepCase = await openWordBody(body);
    try {
      await resolveChanges(keepCase.client, "reject");
      const kept = await exportDocx(keepCase.core, keepCase.mindId);
      expect(kept.document).not.toContain("<w:del");
      expect(acceptedParagraphs(kept.document)).toEqual([
        "Region",
        "Amount",
        "West",
        "1,200",
        "East",
        "3,400",
      ]);
      expect(rejectedParagraphs(kept.document)).toEqual([
        "Region",
        "Amount",
        "West",
        "1,200",
        "East",
        "3,400",
      ]);
    } finally {
      keepCase.core.close();
    }

    // 3. Accept (Remove) omits the row cleanly without emitting a User <w:del>.
    const removeCase = await openWordBody(body);
    try {
      await resolveChanges(removeCase.client, "accept");
      const removed = await exportDocx(removeCase.core, removeCase.mindId, {
        format: "docx",
        trackChanges: true,
      });
      expect(removed.document).not.toContain("1,200");
      expect(removed.document).not.toContain("<w:del");
      expect(acceptedParagraphs(removed.document)).toEqual(["Region", "Amount", "East", "3,400"]);
    } finally {
      removeCase.core.close();
    }
  });

  test("inserted row (w:trPr/w:ins), single removed cell (w:cellDel), uniform column (w:cellDel/w:cellIns), and whole table removed", async () => {
    // 1. Inserted row.
    const insBody = tblXml(2, [
      `<w:tr>${cellXml(paragraph(run("Item")))}${cellXml(paragraph(run("Cost")))}</w:tr>`,
      `<w:tr><w:trPr><w:ins w:id="20" ${DANA}/></w:trPr>${cellXml(paragraph(tracked("ins", 21, "Dana Kim", "Cable")))}${cellXml(paragraph(tracked("ins", 22, "Dana Kim", "450")))}</w:tr>`,
    ]);
    const insCase = await openWordBody(insBody);
    try {
      expect(pendingProposals(insCase.client.blocks)).toHaveLength(1);
      await resolveChanges(insCase.client, "accept");
      const accepted = await exportDocx(insCase.core, insCase.mindId);
      expect(accepted.document).not.toContain("<w:ins");
      expect(acceptedParagraphs(accepted.document)).toContain("450");
    } finally {
      insCase.core.close();
    }

    // 2. Single removed cell does NOT expand to other rows in cellsInColumnsOf.
    const singleCellBody = tblXml(2, [
      `<w:tr>${cellXml(paragraph(run("A1")))}${cellXml(paragraph(run("B1")))}</w:tr>`,
      `<w:tr>${cellXml(paragraph(run("A2")))}${cellXml(paragraph(tracked("del", 31, "Dana Kim", "B2")), `<w:cellDel w:id="30" ${DANA}/>`)}</w:tr>`,
    ]);
    const singleCase = await openWordBody(singleCellBody);
    try {
      expect(pendingProposals(singleCase.client.blocks)).toHaveLength(1);
      const yTable = singleCase.client.blocks.get(0) as Y.XmlElement;
      expect(cellsInColumnsOf(gridOf(yTable)).places).toEqual([]);
      await resolveChanges(singleCase.client, "reject");
      const kept = await exportDocx(singleCase.core, singleCase.mindId);
      expect(kept.document).not.toContain("<w:cellDel");
      expect(acceptedParagraphs(kept.document)).toEqual(["A1", "B1", "A2", "B2"]);
    } finally {
      singleCase.core.close();
    }

    // 3. Uniform removed column shares one proposal id and keeps uniform widths.
    const colDelBody = tblXml(3, [
      `<w:tr>${cellXml(paragraph(run("K")))}${cellXml(paragraph(run("V")))}${cellXml(paragraph(tracked("del", 41, "Dana Kim", "Old")), `<w:cellDel w:id="40" ${DANA}/>`)}</w:tr>`,
      `<w:tr>${cellXml(paragraph(run("R1")))}${cellXml(paragraph(run("10")))}${cellXml(paragraph(tracked("del", 43, "Dana Kim", "20")), `<w:cellDel w:id="42" ${DANA}/>`)}</w:tr>`,
    ]);
    const colCase = await openWordBody(colDelBody);
    try {
      expect(pendingProposals(colCase.client.blocks)).toHaveLength(1);
      await resolveChanges(colCase.client, "accept");
      const accepted = await exportDocx(colCase.core, colCase.mindId);
      expect(acceptedParagraphs(accepted.document)).toEqual(["K", "V", "R1", "10"]);
      expect(rowWidths(accepted.document, () => "accept")).toEqual([2, 2]);
      expect(rowWidths(accepted.document, () => "reject")).toEqual([2, 2]);
    } finally {
      colCase.core.close();
    }

    // 4. Whole table removed (every row has w:trPr/w:del by same author).
    const wholeBody =
      paragraph(run("Summary.")) +
      tblXml(2, [
        `<w:tr><w:trPr><w:del w:id="50" ${DANA}/></w:trPr>${cellXml(paragraph(tracked("del", 51, "Dana Kim", "H1")))}${cellXml(paragraph(tracked("del", 52, "Dana Kim", "H2")))}</w:tr>`,
        `<w:tr><w:trPr><w:del w:id="53" ${DANA}/></w:trPr>${cellXml(paragraph(tracked("del", 54, "Dana Kim", "D1")))}${cellXml(paragraph(tracked("del", 55, "Dana Kim", "D2")))}</w:tr>`,
      ]);
    const wholeAccept = await openWordBody(wholeBody);
    try {
      expect(pendingProposals(wholeAccept.client.blocks)).toHaveLength(1);
      const tableJson = readMind(wholeAccept.client).toJSON().content?.[1];
      expect(tableJson?.attrs?.proposal?.kind).toBe("delete");
      await resolveChanges(wholeAccept.client, "accept");
      const out = await exportDocx(wholeAccept.core, wholeAccept.mindId, {
        format: "docx",
        trackChanges: true,
      });
      expect(out.document).not.toContain("<w:tbl");
      expect(out.document).not.toContain("<w:del");
    } finally {
      wholeAccept.core.close();
    }

    const wholeReject = await openWordBody(wholeBody);
    try {
      await resolveChanges(wholeReject.client, "reject");
      const out = await exportDocx(wholeReject.core, wholeReject.mindId);
      expect(out.document).not.toContain("<w:del");
      expect(acceptedParagraphs(out.document)).toEqual(["Summary.", "H1", "H2", "D1", "D2"]);
    } finally {
      wholeReject.core.close();
    }
  });

  test("row removed inside a vertical merge (w:vMerge): clean copy, Accept, and Reject stay uniform", async () => {
    const body = tblXml(3, [
      `<w:tr>${cellXml(paragraph(run("North")), '<w:vMerge w:val="restart"/>')}${cellXml(paragraph(run("Q1")))}${cellXml(paragraph(run("100")))}</w:tr>`,
      `<w:tr><w:trPr><w:del w:id="60" ${DANA}/></w:trPr>${cellXml(paragraph(""), "<w:vMerge/>")}${cellXml(paragraph(tracked("del", 61, "Dana Kim", "Q2")))}${cellXml(paragraph(tracked("del", 62, "Dana Kim", "200")))}</w:tr>`,
      `<w:tr>${cellXml(paragraph(""), "<w:vMerge/>")}${cellXml(paragraph(run("Q3")))}${cellXml(paragraph(run("300")))}</w:tr>`,
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      const md = await core.exportMind(mindId, { format: "markdown", theirChanges: "accepted" });
      const text = new TextDecoder().decode(md.data);
      expect(text).toContain("North");
      expect(text).toContain("100");
      expect(text).toContain("300");
      expect(text).not.toContain("200");

      await resolveChanges(client, "accept");
      const out = await exportDocx(core, mindId);
      expect(rowWidths(out.document, () => "accept")).toEqual([3, 3]);
      expect(rowWidths(out.document, () => "reject")).toEqual([3, 3]);
      expect(acceptedParagraphs(out.document)).toEqual(["North", "Q1", "100", "", "Q3", "300"]);
    } finally {
      core.close();
    }
  });

  test("alpha.14 Note (version 0): direct export keeps untouched w:trPr/w:del and strips it when edited; openMind upgrades it", async () => {
    const body = tblXml(2, [
      `<w:tr>${cellXml(paragraph(run("Metric")))}${cellXml(paragraph(run("Value")))}</w:tr>`,
      `<w:tr><w:trPr><w:del w:id="70" ${DANA}/></w:trPr>${cellXml(paragraph(run("Deprecated")))}${cellXml(paragraph(run("500")))}</w:tr>`,
    ]);

    /** Downgrades a freshly imported Note back to the exact alpha.14 stored shape (version 0, no row proposal). */
    const makeAlpha14 = async (editRow: boolean) => {
      const { core, dataDir, mindId, client } = await openWordBody(body);
      client.doc.transact(() => {
        client.doc.getMap(MIND_WORD_FIELD).delete("tableChangesVersion");
        const yTable = client.blocks.get(0) as Y.XmlElement;
        const yRow = yTable.get(1) as Y.XmlElement;
        yRow.removeAttribute(PROPOSAL_ATTRIBUTE);
        const tableId = yTable.getAttribute("id");
        const src = typeof tableId === "string" ? wordSourceOf(client.doc, tableId) : null;
        if (typeof tableId === "string" && src) {
          setWordSource(client.doc, tableId, { ...src, f: wordFingerprint(yTable) });
        }
      }, "editor");
      await client.settled();
      if (editRow) {
        editMind(client, (blocks) =>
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
                            c !== 1
                              ? cell
                              : {
                                  ...cell,
                                  content: [
                                    { type: "paragraph", content: [{ type: "text", text: "777" }] },
                                  ],
                                },
                          ),
                        },
                  ),
                },
          ),
        );
        await client.settled();
      }
      core.close();
      return { dataDir, mindId };
    };

    // Path A1: untouched alpha.14 Note exported directly (without openMind) preserves <w:trPr><w:del>.
    const untouched = await makeAlpha14(false);
    const coreA1 = startCore(untouched.dataDir);
    try {
      const out = await exportDocx(coreA1, untouched.mindId);
      expect(out.document).toMatch(/<w:trPr><w:del\b/);
      expect(acceptedParagraphs(out.document)).toEqual(["Metric", "Value"]);
    } finally {
      coreA1.close();
    }

    // Path A2: edited alpha.14 Note exported directly strips <w:trPr><w:del> and keeps User's 777.
    const edited = await makeAlpha14(true);
    const coreA2 = startCore(edited.dataDir);
    try {
      const out = await exportDocx(coreA2, edited.mindId);
      expect(out.document).not.toMatch(/<w:trPr>[\s\S]*?<w:del\b/);
      expect(acceptedParagraphs(out.document)).toContain("777");
    } finally {
      coreA2.close();
    }

    // Path B1: opening untouched alpha.14 Note upgrades it to version 1 with a pending row deletion.
    const coreB1 = startCore(untouched.dataDir);
    try {
      const client = await connectToMind(coreB1, untouched.mindId);
      expect(wordTableChangesVersionOf(client.doc)).toBe(WORD_TABLE_CHANGES_VERSION);
      expect(pendingProposals(client.blocks)).toHaveLength(1);
      expect(outOfDateProposals(client.blocks).size).toBe(0);
      const out = await exportDocx(coreB1, untouched.mindId);
      expect(out.document).toMatch(/<w:trPr><w:del\b/);
    } finally {
      coreB1.close();
    }

    // Path B2: opening edited alpha.14 Note upgrades it with the row proposal immediately out of date.
    const coreB2 = startCore(edited.dataDir);
    try {
      const client = await connectToMind(coreB2, edited.mindId);
      expect(wordTableChangesVersionOf(client.doc)).toBe(WORD_TABLE_CHANGES_VERSION);
      expect(pendingProposals(client.blocks)).toHaveLength(1);
      expect(outOfDateProposals(client.blocks).size).toBe(1);
      const out = await exportDocx(coreB2, edited.mindId);
      expect(out.document).not.toMatch(/<w:trPr>[\s\S]*?<w:del\b/);
      expect(acceptedParagraphs(out.document)).toContain("777");
    } finally {
      coreB2.close();
    }
  });

  test("case 4a: cell spanning (colspan > 1) an AI-deleted column emits w:tcPrChange and stays uniform in Accept All & Reject All", async () => {
    const body = tblXml(3, [
      `<w:tr>${cellXml(paragraph(run("Combined 2026")), '<w:gridSpan w:val="2"/>')}${cellXml(paragraph(run("Total")))}</w:tr>`,
      `<w:tr>${cellXml(paragraph(run("North")))}${cellXml(paragraph(run("120")))}${cellXml(paragraph(run("500")))}</w:tr>`,
      `<w:tr>${cellXml(paragraph(run("South")))}${cellXml(paragraph(run("240")))}${cellXml(paragraph(run("700")))}</w:tr>`,
    ]);
    const { core, dataDir, mindId, client } = await openWordBody(body);
    try {
      // Simulate AI suggesting deletion of column 1 (cells "120" and "240").
      const prop = { id: "ai-col-del-1", request: "ai-req-1", kind: "delete" as const };
      client.doc.transact(() => {
        const yTable = client.blocks.get(0) as Y.XmlElement;
        for (const r of [1, 2]) {
          const yRow = yTable.get(r) as Y.XmlElement;
          const yCell = yRow.get(1) as Y.XmlElement;
          (yCell as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
            PROPOSAL_ATTRIBUTE,
            prop,
          );
        }
      }, "agent");
      await client.settled();

      const out = await exportDocx(core, mindId);
      expect(out.document).toContain("<w:tcPrChange");
      expect(rowWidths(out.document, () => "accept")).toEqual([2, 2, 2]);
      expect(rowWidths(out.document, () => "reject")).toEqual([3, 3, 3]);
      expect(rowWidths(out.document, (a) => (a === USER ? "accept" : "reject"))).toEqual([3, 3, 3]);
      expect(acceptedParagraphs(out.document)).toEqual([
        "Combined 2026",
        "Total",
        "North",
        "500",
        "South",
        "700",
      ]);
      expect(rejectedParagraphs(out.document)).toEqual([
        "Combined 2026",
        "Total",
        "North",
        "120",
        "500",
        "South",
        "240",
        "700",
      ]);

      // Re-importing preserves colspan=2 while the deletion still waits.
      const reimported = await importWordBytes(core, dataDir, Buffer.from(out.data), {
        name: "RoundTrip.docx",
        origin: "own",
      });
      const firstCell = readMind(reimported.client).toJSON().content?.[0]?.content?.[0]
        ?.content?.[0];
      expect(firstCell?.attrs?.colspan).toBe(2);
    } finally {
      core.close();
    }

    // Native Note table (non-Word) spanning an AI-deleted column also stays uniform.
    const nativeDir = await createTempDataFolder();
    const nativeCore = startCore(nativeDir);
    try {
      const { id } = await nativeCore.createMind({ title: "Native table" });
      const nativeClient = await connectToMind(nativeCore, id);
      const delAttr = { id: "ai-native-1", request: "ai-native-req", kind: "delete" };
      writeMind(nativeClient, [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 2, rowspan: 1 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Group" }] }],
                },
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Net" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }],
                },
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1, proposal: delAttr },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "42" }] }],
                },
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "99" }] }],
                },
              ],
            },
          ],
        },
      ]);
      await nativeClient.settled();
      const out = await exportDocx(nativeCore, id);
      expect(out.document).toContain("<w:tcPrChange");
      expect(rowWidths(out.document, () => "accept")).toEqual([2, 2]);
      expect(rowWidths(out.document, () => "reject")).toEqual([3, 3]);
    } finally {
      nativeCore.close();
    }
  });

  test("case 4b: another author's tracked change on a vMerge continuation cell stays whole across rebuilds", async () => {
    const body = tblXml(3, [
      `<w:tr>${cellXml(paragraph(run("Region")), '<w:vMerge w:val="restart"/>')}${cellXml(paragraph(run("Q1")))}${cellXml(paragraph(run("110")))}</w:tr>`,
      `<w:tr>${cellXml(paragraph(tracked("ins", 81, "Dana Kim", "Revised region note")), `<w:vMerge/><w:cellMerge w:id="80" ${DANA} w:vMerge="cont"/>`)}${cellXml(paragraph(run("Q2")))}${cellXml(paragraph(run("220")))}</w:tr>`,
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      // Force rebuiltTable by adding a new row while Dana's continuation tracked change waits.
      editMind(client, (blocks) =>
        blocks.map((b) =>
          b.type !== "table"
            ? b
            : {
                ...b,
                content: [
                  ...(b.content ?? []),
                  {
                    type: "tableRow",
                    content: [
                      {
                        type: "tableCell",
                        attrs: { colspan: 1, rowspan: 1 },
                        content: [
                          { type: "paragraph", content: [{ type: "text", text: "South" }] },
                        ],
                      },
                      {
                        type: "tableCell",
                        attrs: { colspan: 1, rowspan: 1 },
                        content: [{ type: "paragraph", content: [{ type: "text", text: "Q3" }] }],
                      },
                      {
                        type: "tableCell",
                        attrs: { colspan: 1, rowspan: 1 },
                        content: [{ type: "paragraph", content: [{ type: "text", text: "330" }] }],
                      },
                    ],
                  },
                ],
              },
        ),
      );
      await client.settled();

      const out = await exportDocx(core, mindId, {
        format: "docx",
        trackChanges: true,
      });
      expect(uniform(rowWidths(out.document, () => "accept"))).toBe(true);
      expect(uniform(rowWidths(out.document, () => "reject"))).toBe(true);
      expect(out.document).toContain("w:cellMerge");
      expect(acceptedParagraphs(out.document)).toContain("Revised region note");
      expect(acceptedParagraphs(out.document)).toContain("330");
      expect(rejectedParagraphs(out.document)).not.toContain("Revised region note");
      expect(rejectedParagraphs(out.document)).toContain("110");
      expect(rejectedParagraphs(out.document)).toContain("220");
    } finally {
      core.close();
    }
  });

  test("Check, AI context, Note search, and Document reading treat removed rows/cells like removed text", async () => {
    const body =
      paragraph(tracked("del", 90, "Dana Kim", "Removed paragraph 999.")) +
      tblXml(2, [
        `<w:tr>${cellXml(paragraph(run("Item")))}${cellXml(paragraph(run("Total")))}</w:tr>`,
        `<w:tr><w:trPr><w:del w:id="91" ${DANA}/></w:trPr>${cellXml(paragraph(run("Ghost row")))}${cellXml(paragraph(run("888")))}</w:tr>`,
        `<w:tr>${cellXml(paragraph(run("Live row")))}${cellXml(paragraph(run("444")))}</w:tr>`,
        `<w:tr>${cellXml(paragraph(run("Half live")))}${cellXml(paragraph(run("777")), `<w:cellDel w:id="92" ${DANA}/>`)}</w:tr>`,
      ]);

    // 1. Document extraction (File Check & Library Search) skips w:trPr/w:del and w:tcPr/w:cellDel.
    const bytes = wordFile({ body });
    const extracted = await extractDocx(bytes);
    const fullText = extracted.units.map((u) => u.text).join("\n");
    expect(fullText).toContain("Live row");
    expect(fullText).toContain("444");
    expect(fullText).toContain("Half live");
    expect(fullText).not.toContain("999");
    expect(fullText).not.toContain("Ghost row");
    expect(fullText).not.toContain("888");
    expect(fullText).not.toContain("777");

    // 2. In a Note: Check, AI context, and Note search treat removed rows the same as removed text.
    const { core, client } = await openWordBody(body);
    try {
      const yTable = client.blocks.get(1) as Y.XmlElement;
      const ghostRow = yTable.get(1) as Y.XmlElement;
      const ghostCell = ghostRow.get(1) as Y.XmlElement;
      const ghostPara = ghostCell.get(0) as Y.XmlElement;
      const livePara = ((yTable.get(2) as Y.XmlElement).get(1) as Y.XmlElement).get(
        0,
      ) as Y.XmlElement;

      // Check: inlinePieces & isRemoved mark the removed row as removed; tableStructureOf excludes it.
      expect(isRemoved(ghostPara)).toBe(true);
      expect(inlinePieces(ghostPara).every((p) => p.kind === "removed")).toBe(true);
      expect(isRemoved(livePara)).toBe(false);
      const structure = tableStructureOf(yTable);
      expect(structure.rows[1]?.rowText.trim()).toBe("|");
      expect(structure.rows[2]?.rowText).toContain("444");

      // AI context marks the removed row as deleted by Dana Kim.
      const md = elementMarkdown(yTable, null, reviewReading(client.blocks));
      expect(md).toContain("888");
      expect(md).toContain("Dana Kim");

      // Note search treats the removed row consistently with the removed paragraph.
      const paraSearch = searchableBlockText(client.blocks.get(0) as Y.XmlElement);
      const tableSearch = searchableBlockText(yTable);
      expect(paraSearch.includes("999")).toBe(tableSearch.includes("888"));
    } finally {
      core.close();
    }
  });

  test("narrowed spans align on extraction, gridAfter stays intact, other authors' cell marks survive whole-table reject, and clean copies stay uniform", async () => {
    // 1. Narrowed gridSpan + w:cellDel keeps column alignment in extractDocx.
    const narrowedBody = tblXml(3, [
      `<w:tr>${cellXml(
        paragraph(run("Group")),
        `<w:tcPrChange w:id="1" ${DANA}><w:tcPr><w:tcW w:w="4800" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr></w:tcPrChange>`,
      )}${cellXml(paragraph(run("Net")))}</w:tr>`,
      `<w:tr>${cellXml(paragraph(run("A1")))}${cellXml(
        paragraph(tracked("del", 2, "Dana Kim", "Old")),
        `<w:cellDel w:id="3" ${DANA}/>`,
      )}${cellXml(paragraph(run("99")))}</w:tr>`,
    ]);
    const extracted = await extractDocx(wordFile({ body: narrowedBody }));
    const tableText = extracted.units.map((u) => u.text).join("\n");
    expect(tableText).toContain("Group\tNet");
    expect(tableText).toContain("A1\t99");
    expect(tableText).not.toContain("A1\t\t99");
    expect(tableText).not.toContain("Old");

    // 2. Explicit w:gridAfter is not consumed as slack to expand an unrelated tcPrChange.
    const gridAfterBody = tblXml(3, [
      `<w:tr><w:trPr><w:gridAfter w:val="1"/></w:trPr>${cellXml(
        paragraph(run("A")),
        `<w:tcPrChange w:id="10" ${DANA}><w:tcPr><w:tcW w:w="4800" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr></w:tcPrChange>`,
      )}${cellXml(paragraph(run("B")))}</w:tr>`,
      `<w:tr>${cellXml(paragraph(run("C")))}${cellXml(paragraph(run("D")))}${cellXml(
        paragraph(tracked("del", 11, "Dana Kim", "E")),
        `<w:cellDel w:id="12" ${DANA}/>`,
      )}</w:tr>`,
    ]);
    const gridAfter = await openWordBody(gridAfterBody);
    try {
      const yTable = gridAfter.client.blocks.get(0) as Y.XmlElement;
      const firstRow = yTable.get(0) as Y.XmlElement;
      const cellA = firstRow.get(0) as Y.XmlElement;
      expect(cellA.getAttribute("colspan")).toBe(1);
    } finally {
      gridAfter.core.close();
    }

    // 3. Rejecting Dana's whole-table deletion preserves Alex's independent w:cellDel.
    const ALEX = 'w:author="Alex Chen" w:date="2026-10-03T09:00:00Z"';
    const mixedBody = tblXml(2, [
      `<w:tr><w:trPr><w:del w:id="20" ${DANA}/></w:trPr>${cellXml(
        paragraph(run("H1")),
        `<w:cellDel w:id="21" ${ALEX}/>`,
      )}${cellXml(paragraph(run("H2")))}</w:tr>`,
      `<w:tr><w:trPr><w:del w:id="22" ${DANA}/></w:trPr>${cellXml(
        paragraph(run("D1")),
      )}${cellXml(paragraph(run("D2")))}</w:tr>`,
    ]);
    const mixed = await openWordBody(mixedBody);
    try {
      await resolveChanges(mixed.client, "reject");
      const out = await exportDocx(mixed.core, mixed.mindId, { format: "docx" });
      expect(out.document).not.toContain('w:author="Dana Kim"');
      expect(out.document).toContain('w:cellDel w:id="21" w:author="Alex Chen"');
    } finally {
      mixed.core.close();
    }

    // 4. withTheirChangesAccepted narrows colspan over deleted column and shrinks rowspan over dropped rows.
    const delByDana = { id: `${WORD_CHANGE_ID}w:cellDel#1`, at: null, by: "Dana Kim" };
    const [cleaned] = withTheirChangesAccepted([
      {
        kind: "table",
        rows: [
          [
            {
              header: true,
              colspan: 2,
              rowspan: 1,
              align: null,
              content: [
                {
                  kind: "paragraph",
                  content: [{ kind: "text", text: "Group", marks: {} as never }],
                },
              ],
            },
            {
              header: true,
              colspan: 1,
              rowspan: 1,
              align: null,
              content: [
                {
                  kind: "paragraph",
                  content: [{ kind: "text", text: "Total", marks: {} as never }],
                },
              ],
            },
          ],
          [
            {
              header: false,
              colspan: 1,
              rowspan: 2,
              align: null,
              content: [
                {
                  kind: "paragraph",
                  content: [{ kind: "text", text: "North", marks: {} as never }],
                },
              ],
            },
            {
              header: false,
              colspan: 1,
              rowspan: 1,
              align: null,
              cellChange: { deleted: delByDana },
              content: [
                { kind: "paragraph", content: [{ kind: "text", text: "Old", marks: {} as never }] },
              ],
            },
            {
              header: false,
              colspan: 1,
              rowspan: 1,
              align: null,
              content: [
                { kind: "paragraph", content: [{ kind: "text", text: "500", marks: {} as never }] },
              ],
            },
          ],
          [
            {
              header: false,
              colspan: 1,
              rowspan: 1,
              align: null,
              cellChange: { deleted: delByDana },
              content: [
                {
                  kind: "paragraph",
                  content: [{ kind: "text", text: "Old2", marks: {} as never }],
                },
              ],
            },
            {
              header: false,
              colspan: 1,
              rowspan: 1,
              align: null,
              cellChange: { deleted: delByDana },
              content: [
                {
                  kind: "paragraph",
                  content: [{ kind: "text", text: "Drop", marks: {} as never }],
                },
              ],
            },
          ],
        ],
      },
    ]);
    expect(cleaned?.kind).toBe("table");
    if (cleaned?.kind === "table") {
      expect(cleaned.rows).toHaveLength(2);
      expect(cleaned.rows[0]?.[0]?.colspan).toBe(1);
      expect(cleaned.rows[1]?.[0]?.rowspan).toBe(1);
    }
  });
});
