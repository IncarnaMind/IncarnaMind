import { getSchema } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { proposalsIn } from "../../src/renderer/src/editor/proposalReview";
import { outOfDateProposals, pendingProposals } from "../../src/shared/proposals";
import { createTempDataFolder, startCore } from "../helpers/core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "../helpers/docx";
import type { MindClient } from "../helpers/mindClient";
import { readMind, resolveChanges } from "../helpers/minds";
import { paragraph, run, tracked, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const DANA = 'w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"';
const schema = getSchema(noteExtensions());
const cell = (inside: string, tcPr = "") =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${inside}</w:tc>`;
const tbl = (cols: number, rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2400"/>'.repeat(cols)}</w:tblGrid>${rows.join("")}</w:tbl>`;

function allTexts(el: Y.XmlFragment | Y.XmlElement, out: Y.XmlText[] = []): Y.XmlText[] {
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) out.push(child);
    else if (child instanceof Y.XmlElement) allTexts(child, out);
  }
  return out;
}

function editorOutOfDateIds(client: MindClient): Set<string> {
  const doc = schema.nodeFromJSON(readMind(client).toJSON());
  return new Set(
    proposalsIn(doc)
      .filter((each) => each.outOfDate)
      .map((each) => each.id),
  );
}

async function openWordBody(body: string) {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  const { mindId, client } = await importWordBytes(core, dataDir, wordFile({ body }), {
    name: "R.docx",
    origin: "own",
  });
  return { core, mindId, client };
}

describe("other authors' changes nested inside Word tracked table parts", () => {
  for (const kind of ["ins", "del"] as const) {
    test(`typing inside Bob's struck words in Dana's ${kind} row marks Bob stale and Accept All keeps the typed words`, async () => {
      const body = tbl(2, [
        `<w:tr>${cell(paragraph(run("Item")))}${cell(paragraph(run("Cost")))}</w:tr>`,
        `<w:tr><w:trPr><w:${kind} w:id="20" ${DANA}/></w:trPr>${cell(paragraph(run("Cable")))}${cell(
          paragraph(run("450 ") + tracked("del", 22, "Bob Ray", "plus delivery")),
        )}</w:tr>`,
        `<w:tr>${cell(paragraph(run("Rope")))}${cell(paragraph(run("30")))}</w:tr>`,
      ]);
      const { core, mindId, client } = await openWordBody(body);
      try {
        const text = allTexts(client.blocks).find((each) =>
          JSON.stringify(each.toDelta()).includes("plus delivery"),
        );
        expect(text).toBeDefined();
        client.doc.transact(() => text?.insert(9, "75 EUR "), "editor");
        await client.settled();

        const pending = pendingProposals(client.blocks);
        expect(pending).toHaveLength(2);
        const bob = pending.find((ref) => ref.id !== pending[0]?.id);
        expect(bob).toBeDefined();

        const stale = outOfDateProposals(client.blocks);
        expect(stale.has(bob?.id ?? "")).toBe(true);
        expect(stale.size).toBe(kind === "ins" ? 1 : 2);
        // Core outOfDateProposals and editor proposalsIn agree.
        expect(editorOutOfDateIds(client)).toEqual(stale);

        await resolveChanges(client, "accept");
        const noteJson = allTexts(client.blocks)
          .map((each) => each.toJSON())
          .join("\n");
        expect(noteJson).toContain("75 EUR");
        expect(noteJson).toContain("plus 75 EUR delivery");

        const { data } = await core.exportMind(mindId, { format: "docx" });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        expect(xml).toContain("75 EUR");
        expect(rejectedParagraphs(xml)).toContain("450 plus 75 EUR delivery");
      } finally {
        core.close();
      }
    });
  }

  test("typing inside Bob's struck words in Dana's cellDel cell or whole-table del keeps typed words on Accept All", async () => {
    const cellBody = tbl(2, [
      `<w:tr>${cell(paragraph(run("Item")))}${cell(paragraph(run("Cost")))}</w:tr>`,
      `<w:tr>${cell(paragraph(run("Cable")))}${cell(
        paragraph(run("450 ") + tracked("del", 22, "Bob Ray", "plus tax")),
        `<w:cellDel w:id="20" ${DANA}/>`,
      )}</w:tr>`,
    ]);
    const wholeBody = tbl(2, [
      `<w:tr><w:trPr><w:del w:id="30" ${DANA}/></w:trPr>${cell(paragraph(run("Item")))}${cell(paragraph(run("Cost")))}</w:tr>`,
      `<w:tr><w:trPr><w:del w:id="31" ${DANA}/></w:trPr>${cell(paragraph(run("Cable")))}${cell(
        paragraph(run("450 ") + tracked("del", 32, "Bob Ray", "plus tax")),
      )}</w:tr>`,
    ]);
    for (const body of [cellBody, wholeBody]) {
      const { core, mindId, client } = await openWordBody(body);
      try {
        const text = allTexts(client.blocks).find((each) =>
          JSON.stringify(each.toDelta()).includes("plus tax"),
        );
        expect(text).toBeDefined();
        client.doc.transact(() => text?.insert(9, "12 EUR "), "editor");
        await client.settled();

        const stale = outOfDateProposals(client.blocks);
        expect(stale.size).toBe(2);
        expect(editorOutOfDateIds(client)).toEqual(stale);

        await resolveChanges(client, "accept");
        expect(
          allTexts(client.blocks)
            .map((each) => each.toJSON())
            .join("\n"),
        ).toContain("plus 12 EUR tax");

        const { data } = await core.exportMind(mindId, { format: "docx" });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        expect(xml).toContain("12 EUR");
      } finally {
        core.close();
      }
    }
  });

  test("accepting an unedited inner change keeps the enclosing Word deleted row decidable", async () => {
    const body = tbl(2, [
      `<w:tr>${cell(paragraph(run("Item")))}${cell(paragraph(run("Cost")))}</w:tr>`,
      `<w:tr><w:trPr><w:del w:id="20" ${DANA}/></w:trPr>${cell(paragraph(run("Cable")))}${cell(
        paragraph(run("450 ") + tracked("del", 22, "Bob Ray", "plus delivery")),
      )}</w:tr>`,
      `<w:tr>${cell(paragraph(run("Rope")))}${cell(paragraph(run("30")))}</w:tr>`,
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      const [dana, bob] = pendingProposals(client.blocks);
      expect(dana).toBeDefined();
      expect(bob).toBeDefined();

      // Accept only Bob's unedited inner deletion: Dana's enclosing deleted row stays up to date.
      await resolveChanges(client, "accept", (id) => id === bob?.id);
      expect(outOfDateProposals(client.blocks).size).toBe(0);
      expect(pendingProposals(client.blocks).map((ref) => ref.id)).toEqual([dana?.id]);

      // Accepting Dana's row now removes the row cleanly.
      await resolveChanges(client, "accept", (id) => id === dana?.id);
      expect(pendingProposals(client.blocks)).toHaveLength(0);
      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(acceptedParagraphs(xml)).toEqual(["Item", "Cost", "Rope", "30"]);
    } finally {
      core.close();
    }
  });
});
