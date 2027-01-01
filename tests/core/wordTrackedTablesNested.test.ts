import { getSchema } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { descendants, parseXml } from "../../src/core/documents/formats/xml";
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
      expect(acceptedParagraphs(xml).filter(Boolean)).toEqual(["Item", "Cost", "Rope", "30"]);
    } finally {
      core.close();
    }
  });

  test("refusing an inner deletion inside a waiting deleted row keeps the words struck under the row", async () => {
    const body = tbl(2, [
      `<w:tr>${cell(paragraph(run("Item")))}${cell(paragraph(run("Cost")))}</w:tr>`,
      `<w:tr><w:trPr><w:del w:id="20" ${DANA}/></w:trPr>${cell(paragraph(run("Cable")))}${cell(
        paragraph(
          tracked("del", 21, "Dana Kim", "450 ") + tracked("del", 22, "Bob Ray", "plus delivery"),
        ),
      )}</w:tr>`,
      `<w:tr>${cell(paragraph(run("Rope")))}${cell(paragraph(run("30")))}</w:tr>`,
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      const [dana, bob] = pendingProposals(client.blocks);
      expect(dana).toBeDefined();
      expect(bob).toBeDefined();

      // Refuse Bob's inner deletion while Dana's enclosing deleted row still waits.
      await resolveChanges(client, "reject", (id) => id === bob?.id);
      expect(pendingProposals(client.blocks).map((ref) => ref.id)).toEqual([dana?.id]);

      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(acceptedParagraphs(xml).filter(Boolean)).toEqual(["Item", "Cost", "Rope", "30"]);
      expect(rejectedParagraphs(xml)).toContain("450 plus delivery");
    } finally {
      core.close();
    }
  });
});

describe("authorless tracked tables and partial deletion of struck text", () => {
  const authorAttrs = (author: string | null) =>
    `${author === null ? "" : `w:author="${author}" `}w:date="2026-10-02T09:00:00Z"`;

  for (const author of ["Dana", "", null] as const) {
    for (const shape of ["table", "row"] as const) {
      test(`pressing Keep on a removed ${shape} with author=${JSON.stringify(author)} strips row deletion marks`, async () => {
        const inner = (id: number, text: string) =>
          paragraph(
            `<w:del w:id="${id}" ${authorAttrs(author)}><w:r><w:delText>${text}</w:delText></w:r></w:del>`,
          );
        const delRow = (id: number, a: string, b: string) =>
          `<w:tr><w:trPr><w:del w:id="${id}" ${authorAttrs(author)}/></w:trPr>${cell(inner(id + 1, a))}${cell(inner(id + 2, b))}</w:tr>`;
        const rows = [
          shape === "row"
            ? `<w:tr>${cell(paragraph(run("H")))}${cell(paragraph(run("V")))}</w:tr>`
            : delRow(40, "H", "V"),
          delRow(50, "Cable", "450"),
        ];
        const { core, mindId, client } = await openWordBody(
          paragraph(run("Start")) + tbl(2, rows) + paragraph(run("End")),
        );
        try {
          await resolveChanges(client, "reject");
          expect(pendingProposals(client.blocks)).toHaveLength(0);
          const { data } = await core.exportMind(mindId, { format: "docx" });
          const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
          expect(xml).not.toContain("<w:del");
          expect(acceptedParagraphs(xml)).toEqual(["Start", "H", "V", "Cable", "450", "End"]);
          expect(rejectedParagraphs(xml)).toEqual(["Start", "H", "V", "Cable", "450", "End"]);
        } finally {
          core.close();
        }
      });
    }
  }

  const words = "12,345 67,890 23,456";
  const partialShapes: Record<string, { body: string; accepted: string[] }> = {
    paragraph: {
      body: `<w:p><w:pPr><w:rPr><w:del w:id="9" ${DANA}/></w:rPr></w:pPr>${tracked("del", 10, "Dana Kim", words)}</w:p>${paragraph(run("End"))}`,
      accepted: ["End"],
    },
    row: {
      body: tbl(1, [
        `<w:tr>${cell(paragraph(run("Top")))}</w:tr>`,
        `<w:tr><w:trPr><w:del w:id="9" ${DANA}/></w:trPr>${cell(paragraph(tracked("del", 10, "Dana Kim", words)))}</w:tr>`,
        `<w:tr>${cell(paragraph(run("End")))}</w:tr>`,
      ]),
      accepted: ["Top", "End"],
    },
    table: {
      body:
        paragraph(run("Top")) +
        tbl(1, [
          `<w:tr><w:trPr><w:del w:id="8" ${DANA}/></w:trPr>${cell(paragraph(tracked("del", 9, "Dana Kim", "Header")))}</w:tr>`,
          `<w:tr><w:trPr><w:del w:id="10" ${DANA}/></w:trPr>${cell(paragraph(tracked("del", 11, "Dana Kim", words)))}</w:tr>`,
        ]) +
        paragraph(run("End")),
      accepted: ["Top", "End"],
    },
  };

  for (const [shape, { body, accepted }] of Object.entries(partialShapes)) {
    for (const trackChanges of [false, true]) {
      test(`deleting part of struck words in a ${shape} (trackChanges=${trackChanges}) keeps the remaining text struck under Dana`, async () => {
        const { core, mindId, client } = await openWordBody(body);
        try {
          const text = allTexts(client.blocks).find((each) => each.toString().includes("12,345"));
          expect(text).toBeDefined();
          client.doc.transact(() => text?.delete(6, (text?.length ?? 0) - 6), "editor");
          await client.settled();

          expect(pendingProposals(client.blocks)).toHaveLength(1);
          const { data } = await core.exportMind(mindId, {
            format: "docx",
            ...(trackChanges && { trackChanges: true }),
          });
          const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
          expect(acceptedParagraphs(xml).filter(Boolean)).toEqual(accepted);
          expect(rejectedParagraphs(xml)).toContain("12,345");
          const insWithFigure = descendants(parseXml(xml), "w:ins").some((el) =>
            xml.slice(el.start ?? 0, el.end ?? 0).includes("12,345"),
          );
          expect(insWithFigure).toBe(false);
        } finally {
          core.close();
        }
      });
    }
  }
});
