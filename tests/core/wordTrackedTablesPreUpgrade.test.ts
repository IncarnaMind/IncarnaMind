import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { outOfDateProposals, pendingProposals } from "../../src/shared/proposals";
import {
  WORD_TABLE_CHANGES_VERSION,
  wordTableChangesVersionOf,
} from "../../src/shared/wordTableVersion";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { resolveChanges } from "../helpers/minds";
import { paragraph, run, tracked, wordFile } from "../helpers/word";
import { importLegacyWordBytes } from "../helpers/wordMinds";

const DANA = 'w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"';
const cell = (inside: string, tcPr = "") =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${inside}</w:tc>`;
const tbl = (cols: number, rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2400"/>'.repeat(cols)}</w:tblGrid>${rows.join("")}</w:tbl>`;

type TrackKind = "del" | "ins";

interface ShapeCase {
  name: string;
  body: (kind: TrackKind) => string;
  markPattern: RegExp;
  expectedCards: number;
  keptTexts: readonly string[];
  removedTexts: readonly string[];
}

const SHAPES: readonly ShapeCase[] = [
  {
    name: "row",
    body: (k) =>
      tbl(2, [
        `<w:tr>${cell(paragraph(run("Item")))}${cell(paragraph(run("Cost")))}</w:tr>`,
        `<w:tr><w:trPr><w:${k} w:id="20" ${DANA}/></w:trPr>${cell(paragraph(tracked(k, 21, "Dana Kim", "Cable")))}${cell(paragraph(tracked(k, 22, "Dana Kim", "450")))}</w:tr>`,
        `<w:tr>${cell(paragraph(run("Rope")))}${cell(paragraph(run("30")))}</w:tr>`,
      ]),
    markPattern: /<w:trPr>(?:(?!<\/w:trPr>).)*?<w:(?:del|ins)\b/s,
    expectedCards: 2,
    keptTexts: ["Item", "Cost", "Cable", "450", "Rope", "30"],
    removedTexts: ["Item", "Cost", "", "", "Rope", "30"],
  },
  {
    name: "single cell",
    body: (k) => {
      const cellTag = k === "del" ? "w:cellDel" : "w:cellIns";
      return tbl(2, [
        `<w:tr>${cell(paragraph(run("Item")))}${cell(paragraph(run("Cost")))}</w:tr>`,
        `<w:tr>${cell(paragraph(run("Cable")))}${cell(
          paragraph(tracked(k, 21, "Dana Kim", "450")),
          `<${cellTag} w:id="20" ${DANA}/>`,
        )}</w:tr>`,
      ]);
    },
    markPattern: /<w:cell(?:Del|Ins)\b/,
    expectedCards: 1,
    keptTexts: ["Item", "Cost", "Cable", "450"],
    removedTexts: ["Item", "Cost", "Cable", ""],
  },
  {
    name: "whole column",
    body: (k) => {
      const cellTag = k === "del" ? "w:cellDel" : "w:cellIns";
      return tbl(2, [
        `<w:tr>${cell(paragraph(run("Item")))}${cell(
          paragraph(tracked(k, 21, "Dana Kim", "Old")),
          `<${cellTag} w:id="20" ${DANA}/>`,
        )}</w:tr>`,
        `<w:tr>${cell(paragraph(run("Cable")))}${cell(
          paragraph(tracked(k, 23, "Dana Kim", "450")),
          `<${cellTag} w:id="22" ${DANA}/>`,
        )}</w:tr>`,
      ]);
    },
    markPattern: /<w:cell(?:Del|Ins)\b/,
    expectedCards: 2,
    keptTexts: ["Item", "Old", "Cable", "450"],
    removedTexts: ["Item", "", "Cable", ""],
  },
  {
    name: "whole table",
    body: (k) =>
      tbl(2, [
        `<w:tr><w:trPr><w:${k} w:id="20" ${DANA}/></w:trPr>${cell(paragraph(tracked(k, 21, "Dana Kim", "Item")))}${cell(paragraph(tracked(k, 22, "Dana Kim", "Cost")))}</w:tr>`,
        `<w:tr><w:trPr><w:${k} w:id="23" ${DANA}/></w:trPr>${cell(paragraph(tracked(k, 24, "Dana Kim", "Cable")))}${cell(paragraph(tracked(k, 25, "Dana Kim", "450")))}</w:tr>`,
      ]),
    markPattern: /<w:trPr>(?:(?!<\/w:trPr>).)*?<w:(?:del|ins)\b/s,
    expectedCards: 4,
    keptTexts: ["Item", "Cost", "Cable", "450"],
    removedTexts: ["", "", "", ""],
  },
];

async function exportDocXml(core: ReturnType<typeof startCore>, mindId: string) {
  const { data } = await core.exportMind(mindId, { format: "docx" });
  return unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
}

describe("tracked Word table decisions made before #5192 upgrade", () => {
  for (const shape of SHAPES) {
    for (const kind of ["del", "ins"] as const) {
      for (const decision of ["reject", "accept"] as const) {
        test(`${shape.name} (${kind}, ${decision}): stays decided before open and after upgrade`, async () => {
          const dir = await createTempDataFolder();
          let core: ReturnType<typeof startCore> | null = startCore(dir);
          try {
            const { mindId, client } = await importLegacyWordBytes(
              core,
              dir,
              wordFile({ body: shape.body(kind) }),
              { name: "R.docx", origin: "own" },
            );
            expect(pendingProposals(client.blocks)).toHaveLength(shape.expectedCards);
            await resolveChanges(client, decision);
            expect(pendingProposals(client.blocks)).toHaveLength(0);

            const keeps = (kind === "ins") === (decision === "accept");
            const expectedText = keeps ? shape.keptTexts : shape.removedTexts;
            const legacyXml = await exportDocXml(core, mindId);
            expect(shape.markPattern.test(legacyXml)).toBe(false);
            expect(acceptedParagraphs(legacyXml)).toEqual(expectedText);
            expect(rejectedParagraphs(legacyXml)).toEqual(expectedText);
            core.close();
            core = null;

            // 1. Export without opening the Note first.
            core = startCore(dir);
            const beforeOpenXml = await exportDocXml(core, mindId);
            expect(shape.markPattern.test(beforeOpenXml)).toBe(false);
            expect(acceptedParagraphs(beforeOpenXml)).toEqual(expectedText);
            expect(rejectedParagraphs(beforeOpenXml)).toEqual(expectedText);

            // 2. Open the Note (runs upgradeWordTableChanges) and verify no card comes back.
            const opened = await connectToMind(core, mindId);
            expect(pendingProposals(opened.blocks)).toHaveLength(0);
            expect(outOfDateProposals(opened.blocks).size).toBe(0);

            // 3. Export after opening and verify the table mark stays stripped.
            const afterOpenXml = await exportDocXml(core, mindId);
            expect(shape.markPattern.test(afterOpenXml)).toBe(false);
            expect(acceptedParagraphs(afterOpenXml)).toEqual(expectedText);
            expect(rejectedParagraphs(afterOpenXml)).toEqual(expectedText);
          } finally {
            core?.close();
          }
        });
      }
    }
  }

  for (const shape of SHAPES.filter((each) => each.expectedCards > 1)) {
    for (const kind of ["del", "ins"] as const) {
      for (const decision of ["reject", "accept"] as const) {
        test(`${shape.name} (${kind}, partial ${decision}): undecided inner cards stay and outer mark is stripped`, async () => {
          const dir = await createTempDataFolder();
          let core: ReturnType<typeof startCore> | null = startCore(dir);
          try {
            const { mindId, client } = await importLegacyWordBytes(
              core,
              dir,
              wordFile({ body: shape.body(kind) }),
              { name: "R.docx", origin: "own" },
            );
            const initial = pendingProposals(client.blocks);
            expect(initial).toHaveLength(shape.expectedCards);
            const firstId = initial[0]?.id;
            await resolveChanges(client, decision, (id) => id === firstId);
            const remainingBefore = pendingProposals(client.blocks);
            expect(remainingBefore).toHaveLength(shape.expectedCards - 1);

            const legacyXml = await exportDocXml(core, mindId);
            if (shape.name !== "whole table") expect(shape.markPattern.test(legacyXml)).toBe(false);
            else
              expect(legacyXml.match(new RegExp(shape.markPattern.source, "gs"))).toHaveLength(1);
            const expectedAccepted = acceptedParagraphs(legacyXml);
            const expectedRejected = rejectedParagraphs(legacyXml);
            core.close();
            core = null;

            // 1. Export before open matches alpha.14.
            core = startCore(dir);
            const beforeOpenXml = await exportDocXml(core, mindId);
            if (shape.name !== "whole table")
              expect(shape.markPattern.test(beforeOpenXml)).toBe(false);
            else
              expect(beforeOpenXml.match(new RegExp(shape.markPattern.source, "gs"))).toHaveLength(
                1,
              );
            expect(acceptedParagraphs(beforeOpenXml)).toEqual(expectedAccepted);
            expect(rejectedParagraphs(beforeOpenXml)).toEqual(expectedRejected);

            // 2. Open and upgrade: remaining inner cards stay as-is, no outer mark revived.
            const opened = await connectToMind(core, mindId);
            expect(pendingProposals(opened.blocks).map((ref) => ref.id)).toEqual(
              remainingBefore.map((ref) => ref.id),
            );

            // 3. Export after open strips the outer mark and preserves the undecided inner change.
            const afterOpenXml = await exportDocXml(core, mindId);
            expect(shape.markPattern.test(afterOpenXml)).toBe(false);
            if (shape.name === "whole table") {
              expect(acceptedParagraphs(afterOpenXml).filter(Boolean)).toEqual(
                expectedAccepted.filter(Boolean),
              );
              expect(rejectedParagraphs(afterOpenXml).filter(Boolean)).toEqual(
                expectedRejected.filter(Boolean),
              );
            } else {
              expect(acceptedParagraphs(afterOpenXml)).toEqual(expectedAccepted);
              expect(rejectedParagraphs(afterOpenXml)).toEqual(expectedRejected);
            }
          } finally {
            core?.close();
          }
        });
      }
    }
  }

  test("opening a pre-upgrade Word Note without tables succeeds while the database is locked and stamps the version on a later open", async () => {
    const dir = await createTempDataFolder();
    let core: ReturnType<typeof startCore> | null = startCore(dir);
    let locker: DatabaseSync | null = null;
    try {
      const { mindId } = await importLegacyWordBytes(
        core,
        dir,
        wordFile({ body: paragraph(run("Plain note without tables.")) }),
        { name: "Plain.docx", origin: "own" },
      );
      core.close();
      core = null;

      core = startCore(dir);
      locker = new DatabaseSync(join(dir, DATABASE_FILE));
      locker.exec("BEGIN IMMEDIATE");

      const whileLocked = await connectToMind(core, mindId);
      expect(whileLocked.blocks.toString()).toContain("Plain note without tables.");
      expect(wordTableChangesVersionOf(whileLocked.doc)).toBe(0);

      locker.close();
      locker = null;
      core.close();
      core = null;

      core = startCore(dir);
      const afterUnlock = await connectToMind(core, mindId);
      expect(wordTableChangesVersionOf(afterUnlock.doc)).toBe(WORD_TABLE_CHANGES_VERSION);
    } finally {
      locker?.close();
      core?.close();
    }
  });
});
