import { getSchema } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { descendants, parseXml } from "../../src/core/documents/formats/xml";
import { NO_MARKS } from "../../src/core/exports/wordPatch/mind";
import type { Token } from "../../src/core/exports/wordPatch/paragraph";
import { carriedRanges } from "../../src/core/exports/wordPatch/splitCarry";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { proposalsIn } from "../../src/renderer/src/editor/proposalReview";
import {
  outOfDateProposals,
  pendingProposals,
  proposalRequestOf,
} from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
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

describe("row mark preservation across inner change decisions, cuts, and joined tokens", () => {
  const plainRow = (a: string, b: string) =>
    `<w:tr>${cell(paragraph(run(a)))}${cell(paragraph(run(b)))}</w:tr>`;
  const findText = (blocks: Y.XmlFragment, sub: string) =>
    allTexts(blocks).find((each) => each.toString().includes(sub));

  test("row mark stays on none, other-row edits, inner decisions, and cuts; leaves only when User types in the row", async () => {
    const edits: Record<string, (client: MindClient) => Promise<void>> = {
      none: async () => {},
      "other row": async (client) => {
        const text = findText(client.blocks, "Rope");
        client.doc.transact(() => text?.insert(4, "s"), "editor");
        await client.settled();
      },
      "cut word": async (client) => {
        const text = findText(client.blocks, "long");
        client.doc.transact(() => text?.delete(6, 5), "editor");
        await client.settled();
      },
      "type end": async (client) => {
        const text = findText(client.blocks, "Cable");
        client.doc.transact(() => text?.insert(text.length, " red", {}), "editor");
        await client.settled();
      },
      "type middle": async (client) => {
        const text = findText(client.blocks, "Cable");
        client.doc.transact(() => text?.insert(2, "Z"), "editor");
        await client.settled();
      },
    };

    for (const kind of ["ins", "del"] as const) {
      for (const bob of [false, true]) {
        for (const how of bob ? (["accept", "reject"] as const) : ([null] as const)) {
          for (const [editName, applyEdit] of Object.entries(edits)) {
            const inner = bob
              ? kind === "ins"
                ? tracked("del", 40, "Bob Lee", "old ")
                : tracked("ins", 40, "Bob Lee", "new ")
              : "";
            const row = `<w:tr><w:trPr><w:${kind} w:id="29" ${DANA}/></w:trPr>${cell(
              paragraph(
                tracked(kind, 30, "Dana Kim", "Cable long ") +
                  inner +
                  tracked(kind, 33, "Dana Kim", "450"),
              ),
            )}${cell(paragraph(tracked(kind, 34, "Dana Kim", "EUR")))}</w:tr>`;
            const body = tbl(2, [plainRow("Item", "Cur"), row, plainRow("Rope", "GBP")]);
            const { core, mindId, client } = await openWordBody(body);
            try {
              if (how) {
                await resolveChanges(client, how, (id) =>
                  id.includes(kind === "ins" ? "del" : "ins"),
                );
              }
              await applyEdit(client);
              const typedInRow = editName === "type end" || editName === "type middle";
              const bobWord =
                (kind === "del" && how === "accept" ? "new " : "") +
                (kind === "ins" && how === "reject" ? "old " : "");
              const mid = editName === "cut word" ? "" : "long ";
              const head = editName === "type middle" ? "CaZble " : "Cable ";
              const tail = editName === "type end" ? "450 red" : "450";
              const expectedCell = `${head}${mid}${bobWord}${tail}`;
              const label = `${kind}|bob:${how ?? "-"}|${editName}`;

              for (const trackChanges of [false, true]) {
                const { data } = await core.exportMind(mindId, {
                  format: "docx",
                  ...(trackChanges && { trackChanges: true }),
                });
                const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
                const rowMark = /<w:trPr>.*?<w:(ins|del)\b/.exec(xml)?.[1] ?? "none";
                const acc = acceptedParagraphs(xml);
                const rej = rejectedParagraphs(xml);
                const rope = editName === "other row" ? "Ropes" : "Rope";
                const ropeRej = editName === "other row" && !trackChanges ? "Ropes" : "Rope";

                expect(rowMark, `${label}|track:${trackChanges} rowMark`).toBe(
                  typedInRow ? "none" : kind,
                );
                if (!typedInRow) {
                  if (kind === "del") {
                    expect(acc, `${label}|track:${trackChanges} acc`).toEqual([
                      "Item",
                      "Cur",
                      rope,
                      "GBP",
                    ]);
                    expect(rej, `${label}|track:${trackChanges} rej`).toEqual([
                      "Item",
                      "Cur",
                      expectedCell,
                      "EUR",
                      ropeRej,
                      "GBP",
                    ]);
                  } else {
                    expect(acc, `${label}|track:${trackChanges} acc`).toEqual([
                      "Item",
                      "Cur",
                      expectedCell,
                      "EUR",
                      rope,
                      "GBP",
                    ]);
                    expect(rej, `${label}|track:${trackChanges} rej`).toEqual([
                      "Item",
                      "Cur",
                      ropeRej,
                      "GBP",
                    ]);
                  }
                } else {
                  const typedWord = editName === "type end" ? "red" : "CaZble";
                  expect(
                    acc.some((line) => line.includes(typedWord)),
                    `${label}|track:${trackChanges} typed word survives Accept All`,
                  ).toBe(true);
                  if (kind === "del") {
                    // Accepted Bob insertion stays under Dana's deletion, never leaking into Accept All.
                    expect(
                      acc.some((line) => line.includes("new")),
                      `${label}|track:${trackChanges} Bob's accepted word stays deleted`,
                    ).toBe(false);
                  }
                }
              }
            } finally {
              core.close();
            }
          }
        }
      }
    }
  }, 60_000);

  test("accepting or refusing an inner deletion that joins a number keeps Dana's inserted row rejectable", async () => {
    const BOB = 'w:author="Bob Lee" w:date="2026-10-03T09:00:00Z"';
    const cases = [
      { a: "12", x: "x", b: "00", accepted: "1200", refused: "12x00" },
      { a: "12 ", x: "old ", b: "00", accepted: "12 00", refused: "12 old 00" },
    ];
    for (const each of cases) {
      for (const how of ["accept", "reject"] as const) {
        const inner = paragraph(
          tracked("ins", 30, "Dana Kim", each.a) +
            `<w:del w:id="32" ${BOB}><w:r><w:delText xml:space="preserve">${each.x}</w:delText></w:r></w:del>` +
            tracked("ins", 33, "Dana Kim", each.b),
        );
        const body = tbl(1, [
          `<w:tr>${cell(paragraph(run("Top")))}</w:tr>`,
          `<w:tr><w:trPr><w:ins w:id="29" ${DANA}/></w:trPr>${cell(inner)}</w:tr>`,
          `<w:tr>${cell(paragraph(run("End")))}</w:tr>`,
        ]);
        const { core, mindId, client } = await openWordBody(body);
        try {
          await resolveChanges(client, how, (id) => id.includes("del"));
          expect(pendingProposals(client.blocks)).toHaveLength(1);
          const expected = how === "accept" ? each.accepted : each.refused;
          for (const trackChanges of [false, true]) {
            const { data } = await core.exportMind(mindId, {
              format: "docx",
              ...(trackChanges && { trackChanges: true }),
            });
            const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
            expect(/<w:trPr>.*?<w:ins\b/.test(xml)).toBe(true);
            expect(acceptedParagraphs(xml)).toEqual(["Top", expected, "End"]);
            expect(rejectedParagraphs(xml)).toEqual(["Top", "End"]);
          }
        } finally {
          core.close();
        }
      }
    }
  });

  test("typing in a waiting deleted row pushes Dana's deletion onto Bob's still-open insertion (other cell or same paragraph)", async () => {
    const body = tbl(2, [
      plainRow("Item", "Cur"),
      `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(
        paragraph(
          tracked("del", 30, "Dana Kim", "Cable ") + tracked("ins", 40, "Bob Lee", "extra "),
        ),
      )}${cell(paragraph(tracked("del", 34, "Dana Kim", "EUR")))}</w:tr>`,
      plainRow("Rope", "GBP"),
    ]);
    for (const target of ["EUR", "extra"] as const) {
      const { core, mindId, client } = await openWordBody(body);
      try {
        const text = findText(client.blocks, target);
        expect(text).toBeDefined();
        client.doc.transact(() => text?.insert(text.length, " 99", {}), "editor");
        await client.settled();

        const { data } = await core.exportMind(mindId, { format: "docx" });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        // Row mark leaves so " 99" survives Accept All, while Bob's waiting insertion stays deleted.
        expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(false);
        expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([
          "Item",
          "Cur",
          " 99",
          "Rope",
          "GBP",
        ]);
        expect(rejectedParagraphs(xml).some((p) => p.includes("extra"))).toBe(false);
      } finally {
        core.close();
      }
    }
  });

  test("splitting a paragraph inside a waiting deleted row keeps the row mark and removes all carried text on Accept All", async () => {
    const body = tbl(2, [
      plainRow("Item", "Cur"),
      `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(paragraph(run("Cable 450")))}${cell(paragraph(run("EUR")))}</w:tr>`,
      plainRow("Rope", "GBP"),
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      client.doc.transact(() => {
        const table = client.blocks
          .toArray()
          .find((el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table");
        const row = table?.toArray()[1] as Y.XmlElement | undefined;
        const firstCell = row?.toArray()[0] as Y.XmlElement | undefined;
        const para = firstCell?.toArray()[0] as Y.XmlElement | undefined;
        const text = para?.toArray()[0] as Y.XmlText | undefined;
        if (!firstCell || !text) throw new Error("missing cell");
        text.delete(6, 3);
        const second = new Y.XmlElement("paragraph");
        second.setAttribute("id", crypto.randomUUID());
        second.insert(0, [new Y.XmlText("450")]);
        firstCell.insert(1, [second]);
      }, "editor");
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(true);
      expect(acceptedParagraphs(xml)).toEqual(["Item", "Cur", "Rope", "GBP"]);
      expect(rejectedParagraphs(xml)).toContain("450");
    } finally {
      core.close();
    }
  });

  test("an unchanged nested table inside a waiting deleted row keeps the outer row deletion mark", async () => {
    const nested = tbl(1, [`<w:tr>${cell(paragraph(run("450")))}</w:tr>`]);
    const body = tbl(2, [
      plainRow("Item", "Cur"),
      `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(nested + paragraph(run("Cable")))}${cell(paragraph(run("EUR")))}</w:tr>`,
      plainRow("Rope", "GBP"),
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      const rope = findText(client.blocks, "Rope");
      expect(rope).toBeDefined();
      client.doc.transact(() => rope?.insert(4, "s"), "editor");
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(true);
      expect(acceptedParagraphs(xml)).toEqual(["Item", "Cur", "Ropes", "GBP"]);
    } finally {
      core.close();
    }
  });

  test("typing in a waiting deleted row containing a nested table pushes deletion into the nested table's paragraphs", async () => {
    const nested = tbl(1, [`<w:tr>${cell(paragraph(run("450")))}</w:tr>`]);
    const body = tbl(2, [
      plainRow("Item", "Cur"),
      `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(nested + paragraph(run("Cable")))}${cell(paragraph(run("EUR")))}</w:tr>`,
      plainRow("Rope", "GBP"),
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      const eur = findText(client.blocks, "EUR");
      expect(eur).toBeDefined();
      client.doc.transact(() => eur?.insert(eur.length, " 99", {}), "editor");
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(false);
      expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([
        "Item",
        "Cur",
        " 99",
        "Rope",
        "GBP",
      ]);
      expect(rejectedParagraphs(xml)).toContain("450");
    } finally {
      core.close();
    }
  });

  test("splitting a paragraph in a waiting deleted or inserted row and typing keeps carried text under the row change", async () => {
    for (const kind of ["del", "ins"] as const) {
      for (const trackChanges of [false, true]) {
        const body = tbl(2, [
          plainRow("Item", "Cur"),
          `<w:tr><w:trPr><w:${kind} w:id="29" ${DANA}/></w:trPr>${cell(paragraph(run("Cable 450")))}${cell(paragraph(run("EUR")))}</w:tr>`,
          plainRow("Rope", "GBP"),
        ]);
        const { core, mindId, client } = await openWordBody(body);
        try {
          client.doc.transact(() => {
            const table = client.blocks
              .toArray()
              .find(
                (el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table",
              );
            const row = table?.toArray()[1] as Y.XmlElement | undefined;
            const firstCell = row?.toArray()[0] as Y.XmlElement | undefined;
            const para = firstCell?.toArray()[0] as Y.XmlElement | undefined;
            const text = para?.toArray()[0] as Y.XmlText | undefined;
            const eur = findText(client.blocks, "EUR");
            if (!firstCell || !text || !eur) throw new Error("missing cell");
            text.delete(6, 3);
            const second = new Y.XmlElement("paragraph");
            second.setAttribute("id", crypto.randomUUID());
            second.insert(0, [new Y.XmlText("450")]);
            firstCell.insert(1, [second]);
            eur.insert(eur.length, " 99", {});
          }, "editor");
          await client.settled();

          const { data } = await core.exportMind(mindId, { format: "docx", trackChanges });
          const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
          expect(new RegExp(`<w:trPr>.*?<w:${kind}\\b`).test(xml)).toBe(false);
          const acc = acceptedParagraphs(xml).filter(Boolean);
          const rej = rejectedParagraphs(xml).filter(Boolean);
          if (kind === "del") {
            expect(acc).toEqual(["Item", "Cur", " 99", "Rope", "GBP"]);
            expect(rej).toEqual([
              "Item",
              "Cur",
              "Cable ",
              "450",
              trackChanges ? "EUR" : "EUR 99",
              "Rope",
              "GBP",
            ]);
          } else {
            expect(acc).toEqual(["Item", "Cur", "Cable ", "450", "EUR 99", "Rope", "GBP"]);
            expect(rej).toEqual(
              trackChanges ? ["Item", "Cur", "Rope", "GBP"] : ["Item", "Cur", " 99", "Rope", "GBP"],
            );
          }
        } finally {
          core.close();
        }
      }
    }
  });

  test("typing directly into the split paragraph inside a waiting deleted row removes carried text and keeps typed text on Accept All", async () => {
    for (const trackChanges of [false, true]) {
      const body = tbl(2, [
        plainRow("Item", "Cur"),
        `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(paragraph(run("Cable 450")))}${cell(paragraph(run("EUR")))}</w:tr>`,
        plainRow("Rope", "GBP"),
      ]);
      const { core, mindId, client } = await openWordBody(body);
      try {
        client.doc.transact(() => {
          const table = client.blocks
            .toArray()
            .find(
              (el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table",
            );
          const row = table?.toArray()[1] as Y.XmlElement | undefined;
          const firstCell = row?.toArray()[0] as Y.XmlElement | undefined;
          const para = firstCell?.toArray()[0] as Y.XmlElement | undefined;
          const text = para?.toArray()[0] as Y.XmlText | undefined;
          if (!firstCell || !text) throw new Error("missing cell");
          text.delete(6, 3);
          const second = new Y.XmlElement("paragraph");
          second.setAttribute("id", crypto.randomUUID());
          second.insert(0, [new Y.XmlText("450 99")]);
          firstCell.insert(1, [second]);
        }, "editor");
        await client.settled();

        const { data } = await core.exportMind(mindId, { format: "docx", trackChanges });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(false);
        expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([
          "Item",
          "Cur",
          " 99",
          "Rope",
          "GBP",
        ]);
        expect(rejectedParagraphs(xml).filter(Boolean)).toEqual([
          "Item",
          "Cur",
          "Cable ",
          trackChanges ? "450" : "450 99",
          "EUR",
          "Rope",
          "GBP",
        ]);
      } finally {
        core.close();
      }
    }
  });

  test("an unrelated new paragraph after a trimmed deleted paragraph keeps every letter intact", async () => {
    const body = `<w:p><w:pPr><w:rPr><w:del w:id="29" ${DANA}/></w:rPr></w:pPr><w:del w:id="30" ${DANA}><w:r><w:delText>Old clause in March.</w:delText></w:r></w:del></w:p>`;
    const { core, mindId, client } = await openWordBody(body);
    try {
      client.doc.transact(() => {
        const first = client.blocks.get(0) as Y.XmlElement;
        const text = first.get(0) as Y.XmlText;
        text.delete(10, text.length - 10);
        const added = new Y.XmlElement("paragraph");
        added.setAttribute("id", crypto.randomUUID());
        added.insert(0, [
          new Y.XmlText("Harbour staff costs came to 55,709. Freight income rose in March."),
        ]);
        client.blocks.insert(1, [added]);
      }, "editor");
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([
        "Harbour staff costs came to 55,709. Freight income rose in March.",
      ]);
    } finally {
      core.close();
    }
  });

  test("mid-word split inside a waiting deleted row removes both fragments on Accept All while keeping typed text", async () => {
    for (const trackChanges of [false, true]) {
      const body = tbl(2, [
        plainRow("Item", "Cur"),
        `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(paragraph(run("Cable 450")))}${cell(paragraph(run("EUR")))}</w:tr>`,
        plainRow("Rope", "GBP"),
      ]);
      const { core, mindId, client } = await openWordBody(body);
      try {
        client.doc.transact(() => {
          const table = client.blocks
            .toArray()
            .find(
              (el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table",
            );
          const row = table?.toArray()[1] as Y.XmlElement | undefined;
          const firstCell = row?.toArray()[0] as Y.XmlElement | undefined;
          const para = firstCell?.toArray()[0] as Y.XmlElement | undefined;
          const text = para?.toArray()[0] as Y.XmlText | undefined;
          const eur = findText(client.blocks, "EUR");
          if (!firstCell || !text || !eur) throw new Error("missing cell");
          text.delete(2, text.length - 2);
          const second = new Y.XmlElement("paragraph");
          second.setAttribute("id", crypto.randomUUID());
          second.insert(0, [new Y.XmlText("ble 450")]);
          firstCell.insert(1, [second]);
          eur.insert(eur.length, " 99", {});
        }, "editor");
        await client.settled();

        const { data } = await core.exportMind(mindId, { format: "docx", trackChanges });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(false);
        expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([
          "Item",
          "Cur",
          " 99",
          "Rope",
          "GBP",
        ]);
        expect(rejectedParagraphs(xml).filter(Boolean)).toEqual([
          "Item",
          "Cur",
          "Ca",
          "ble 450",
          trackChanges ? "EUR" : "EUR 99",
          "Rope",
          "GBP",
        ]);
      } finally {
        core.close();
      }
    }
  });

  test("editing a carried figure in a split paragraph keeps the whole edited figure live on Accept All", async () => {
    for (const edited of ["4500", "450%", "450/2"]) {
      const body = tbl(2, [
        plainRow("Item", "Cur"),
        `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(paragraph(run("Cable 450")))}${cell(paragraph(run("EUR")))}</w:tr>`,
        plainRow("Rope", "GBP"),
      ]);
      const { core, mindId, client } = await openWordBody(body);
      try {
        client.doc.transact(() => {
          const table = client.blocks
            .toArray()
            .find(
              (el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table",
            );
          const row = table?.toArray()[1] as Y.XmlElement | undefined;
          const firstCell = row?.toArray()[0] as Y.XmlElement | undefined;
          const para = firstCell?.toArray()[0] as Y.XmlElement | undefined;
          const text = para?.toArray()[0] as Y.XmlText | undefined;
          if (!firstCell || !text) throw new Error("missing cell");
          text.delete(6, 3);
          const second = new Y.XmlElement("paragraph");
          second.setAttribute("id", crypto.randomUUID());
          second.insert(0, [new Y.XmlText(edited)]);
          firstCell.insert(1, [second]);
        }, "editor");
        await client.settled();

        const { data } = await core.exportMind(mindId, { format: "docx" });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(false);
        expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([
          "Item",
          "Cur",
          edited,
          "Rope",
          "GBP",
        ]);
      } finally {
        core.close();
      }
    }
  });

  test("mid-word split plus editing a later figure removes the split word and keeps the edited figure live", async () => {
    const body = tbl(2, [
      plainRow("Item", "Cur"),
      `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(paragraph(run("Cable 450")))}${cell(paragraph(run("EUR")))}</w:tr>`,
      plainRow("Rope", "GBP"),
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      client.doc.transact(() => {
        const table = client.blocks
          .toArray()
          .find((el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table");
        const row = table?.toArray()[1] as Y.XmlElement | undefined;
        const firstCell = row?.toArray()[0] as Y.XmlElement | undefined;
        const para = firstCell?.toArray()[0] as Y.XmlElement | undefined;
        const text = para?.toArray()[0] as Y.XmlText | undefined;
        if (!firstCell || !text) throw new Error("missing cell");
        text.delete(2, text.length - 2);
        const second = new Y.XmlElement("paragraph");
        second.setAttribute("id", crypto.randomUUID());
        second.insert(0, [new Y.XmlText("ble 4500")]);
        firstCell.insert(1, [second]);
      }, "editor");
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(false);
      expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([
        "Item",
        "Cur",
        "4500",
        "Rope",
        "GBP",
      ]);
      expect(rejectedParagraphs(xml).filter(Boolean)).toEqual([
        "Item",
        "Cur",
        "Ca",
        "ble 4500",
        "EUR",
        "Rope",
        "GBP",
      ]);
    } finally {
      core.close();
    }
  });

  test("editing a carried figure consumes its source text so a separately typed third paragraph with the original figure survives Accept All", async () => {
    const body = tbl(2, [
      plainRow("Item", "Cur"),
      `<w:tr><w:trPr><w:del w:id="29" ${DANA}/></w:trPr>${cell(paragraph(run("Cable 450")))}${cell(paragraph(run("EUR")))}</w:tr>`,
      plainRow("Rope", "GBP"),
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      client.doc.transact(() => {
        const table = client.blocks
          .toArray()
          .find((el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table");
        const row = table?.toArray()[1] as Y.XmlElement | undefined;
        const firstCell = row?.toArray()[0] as Y.XmlElement | undefined;
        const para = firstCell?.toArray()[0] as Y.XmlElement | undefined;
        const text = para?.toArray()[0] as Y.XmlText | undefined;
        if (!firstCell || !text) throw new Error("missing cell");
        text.delete(2, text.length - 2);
        const second = new Y.XmlElement("paragraph");
        second.setAttribute("id", crypto.randomUUID());
        second.insert(0, [new Y.XmlText("ble 4500")]);
        const third = new Y.XmlElement("paragraph");
        third.setAttribute("id", crypto.randomUUID());
        third.insert(0, [new Y.XmlText("450")]);
        firstCell.insert(1, [second, third]);
      }, "editor");
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(/<w:trPr>.*?<w:del\b/.test(xml)).toBe(false);
      expect(acceptedParagraphs(xml).filter(Boolean)).toEqual([
        "Item",
        "Cur",
        "4500",
        "450",
        "Rope",
        "GBP",
      ]);
    } finally {
      core.close();
    }
  });

  test("whole removed table stays decidable after Bob's inner change is accepted or refused, and supports Undo", async () => {
    for (const bobDecision of ["accept", "reject"] as const) {
      for (const danaDecision of ["accept", "reject"] as const) {
        const body =
          paragraph(run("Intro")) +
          tbl(2, [
            `<w:tr><w:trPr><w:del w:id="20" ${DANA}/></w:trPr>${cell(paragraph(run("Item")))}${cell(paragraph(run("Cost")))}</w:tr>`,
            `<w:tr><w:trPr><w:del w:id="21" ${DANA}/></w:trPr>${cell(paragraph(run("Cable ") + tracked("del", 30, "Bob Lee", "old ") + run("450")))}${cell(paragraph(run("EUR")))}</w:tr>`,
          ]) +
          paragraph(run("Outro"));
        const { core, mindId, client } = await openWordBody(body);
        try {
          const undo = withProposalUndo(
            new Y.UndoManager(client.blocks, { trackedOrigins: new Set(["editor"]) }),
          );
          const initial = pendingProposals(client.blocks);
          expect(initial).toHaveLength(2);
          const byAuthor = (name: string) =>
            initial.find((ref) => {
              const req = proposalRequestOf(client.doc, ref.request);
              return req !== null && "author" in req && req.author === name;
            });
          const bob = byAuthor("Bob Lee");
          const dana = byAuthor("Dana Kim");
          expect(bob).toBeDefined();
          expect(dana).toBeDefined();

          await resolveChanges(client, bobDecision, (id) => id === bob?.id);
          expect([...outOfDateProposals(client.blocks)]).toEqual([]);
          expect(pendingProposals(client.blocks).map((ref) => ref.id)).toEqual([dana?.id]);

          undo.stopCapturing();
          const resolved = await resolveChanges(client, danaDecision, (id) => id === dana?.id);
          expect(resolved).toHaveLength(1);
          expect(pendingProposals(client.blocks)).toEqual([]);

          const { data: afterDana } = await core.exportMind(mindId, { format: "docx" });
          const xmlAfterDana = unzip(afterDana).get("word/document.xml")?.toString("utf8") ?? "";
          const expectedCable = bobDecision === "accept" ? "Cable 450" : "Cable old 450";
          if (danaDecision === "accept") {
            expect(acceptedParagraphs(xmlAfterDana).filter(Boolean)).toEqual(["Intro", "Outro"]);
          } else {
            expect(/<w:trPr>.*?<w:del\b/.test(xmlAfterDana)).toBe(false);
            expect(acceptedParagraphs(xmlAfterDana).filter(Boolean)).toEqual([
              "Intro",
              "Item",
              "Cost",
              expectedCable,
              "EUR",
              "Outro",
            ]);
          }

          undo.undo();
          await client.settled();
          expect(pendingProposals(client.blocks).map((ref) => ref.id)).toEqual([dana?.id]);
          expect([...outOfDateProposals(client.blocks)]).toEqual([]);
          const { data: afterUndo } = await core.exportMind(mindId, { format: "docx" });
          const xmlAfterUndo = unzip(afterUndo).get("word/document.xml")?.toString("utf8") ?? "";
          expect(acceptedParagraphs(xmlAfterUndo).filter(Boolean)).toEqual(["Intro", "Outro"]);
          expect(rejectedParagraphs(xmlAfterUndo).filter(Boolean)).toEqual([
            "Intro",
            "Item",
            "Cost",
            expectedCable,
            "EUR",
            "Outro",
          ]);
        } finally {
          core.close();
        }
      }
    }
  });

  test("carriedRanges consumes a differing source token only when both tokens are figures", () => {
    const tokensOf = (text: string): Token[] =>
      Array.from(text, (ch) => ({
        kind: "char",
        key: ch,
        char: ch,
        marks: NO_MARKS,
        run: null,
        source: null,
        inline: null,
        pending: {},
        ai: false,
      }));
    const runCase = (base: string, own: string, after: readonly string[]) =>
      carriedRanges(
        tokensOf(base),
        tokensOf(own),
        after.map((each) => tokensOf(each)),
      );

    expect(runCase("Intro. cats sleep well", "Intro. ", ["cars", "cats sleep well"])).toEqual([
      null,
      { from: 0, to: 15 },
    ]);
    expect(
      runCase("Intro. The fee is 12 euros", "Intro. ", ["Then we met", "The fee is 12 euros"]),
    ).toEqual([null, { from: 0, to: 19 }]);
    expect(runCase("Intro. 合同金额为十万元", "Intro. ", ["合计如下", "合同金额为十万元"])).toEqual(
      [null, { from: 0, to: 8 }],
    );
    expect(runCase("Intro. costs 12 euros", "Intro. ", ["costs 15", "12"])).toEqual([
      { from: 0, to: 6 },
      null,
    ]);
    expect(runCase("Intro. 12 euros due", "Intro. ", ["15 euros due", "12"])).toEqual([null, null]);
    expect(runCase("Cable 450", "Ca", ["ble 4500", "450"])).toEqual([{ from: 0, to: 4 }, null]);
    expect(runCase("Cable 450", "Cable ", ["450%", "450"])).toEqual([null, null]);
    expect(runCase("Cable 450", "Cable ", ["450/2", "450"])).toEqual([null, null]);
  });

  test("rejecting and trimming a nested deletion in a waiting inserted row keeps <w:trPr><w:ins/> intact", async () => {
    const WANG = 'w:author="王丽" w:date="2026-10-02T09:00:00Z"';
    const body = tbl(2, [
      `<w:tr>${cell(paragraph(run("展望")))}${cell(paragraph(run("33,090")))}</w:tr>`,
      `<w:tr><w:trPr><w:ins w:id="105" ${WANG}/></w:trPr>${cell(
        paragraph(tracked("ins", 104, "王丽", "货运收入")),
      )}${cell(
        paragraph(
          tracked("ins", 101, "王丽", "73,907 32,522 ") +
            tracked("del", 102, "陈伟", "北码头收入 37,434 ") +
            tracked("ins", 103, "王丽", "95,473"),
        ),
      )}</w:tr>`,
      `<w:tr>${cell(paragraph(run("汇总")))}${cell(paragraph(run("86,014")))}</w:tr>`,
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      const pending = pendingProposals(client.blocks);
      expect(pending).toHaveLength(2);
      const inner = pending.find((ref) => {
        const req = proposalRequestOf(client.doc, ref.id);
        return req !== null && "author" in req && req.author === "陈伟";
      });
      expect(inner).toBeDefined();

      const text = allTexts(client.blocks).find((each) => each.toString().includes("95,473"));
      expect(text).toBeDefined();
      const prefix = "73,907 32,522 ";
      client.doc.transact(() => text?.delete(0, prefix.length), "editor");
      await client.settled();

      await resolveChanges(client, "reject", (id) => id === inner?.id);
      const afterReject = text?.toString() ?? "";
      const cutAt = afterReject.indexOf("37,434");
      expect(cutAt).toBeGreaterThanOrEqual(0);
      client.doc.transact(() => text?.delete(cutAt, "37,434".length), "editor");
      await client.settled();

      for (const trackChanges of [false, true]) {
        const { data } = await core.exportMind(mindId, {
          format: "docx",
          ...(trackChanges && { trackChanges: true }),
        });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        const row = descendants(parseXml(xml), "w:tr").find((each) =>
          xml.slice(each.start ?? 0, each.end ?? 0).includes("95,473"),
        );
        expect(row).toBeDefined();
        const rowXml = xml.slice(row?.start ?? 0, row?.end ?? 0);
        expect(rowXml).toContain('<w:ins w:id="105"');
        expect(
          acceptedParagraphs(xml).some((p) => p.includes("北码头收入") && p.includes("95,473")),
        ).toBe(true);
        expect(
          rejectedParagraphs(xml).some((p) => p.includes("北码头收入") || p.includes("95,473")),
        ).toBe(false);
      }
    } finally {
      core.close();
    }
  });

  test("accepting a deletion and typing a short sentence ending with the same period drops the deleted text", async () => {
    const body = paragraph(
      run("Note: ") + tracked("del", 10, "Dana Kim", "Long deleted sentence."),
    );
    const { core, mindId, client } = await openWordBody(body);
    try {
      await resolveChanges(client, "accept");
      const text = allTexts(client.blocks)[0];
      expect(text).toBeDefined();
      client.doc.transact(() => text?.insert(text.length, "Short."), "editor");
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx", trackChanges: true });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(xml).not.toContain("Long deleted sentence");
      expect(acceptedParagraphs(xml)).toEqual(["Note: Short."]);
      expect(rejectedParagraphs(xml)).toEqual(["Note: "]);
    } finally {
      core.close();
    }
  });

  test("resolving a tracked sentence and typing a new one sharing a word keeps one clean insertion", async () => {
    const cases = [
      {
        label: "accepted deletion sharing 'the'",
        base: "Rent is due monthly. ",
        change: tracked(
          "del",
          10,
          "Dana Kim",
          "The tenant pays the service charge on the first day of the month.",
        ),
        how: "accept" as const,
        typed: "Interest runs from the due date.",
      },
      {
        label: "refused insertion sharing 'the'",
        base: "Rent is due monthly. ",
        change: tracked(
          "ins",
          10,
          "Dana Kim",
          "The tenant pays the service charge on the first day of the month.",
        ),
        how: "reject" as const,
        typed: "Interest runs from the due date.",
      },
      {
        label: "accepted deletion in Chinese sharing 的",
        base: "租金按月支付。",
        change: tracked("del", 10, "Dana Kim", "租户应在每月第一天支付服务费的全部金额。"),
        how: "accept" as const,
        typed: "逾期的利息从到期日起算。",
      },
    ];
    for (const each of cases) {
      const { core, mindId, client } = await openWordBody(paragraph(run(each.base) + each.change));
      try {
        await resolveChanges(client, each.how);
        const text = allTexts(client.blocks)[0];
        expect(text, each.label).toBeDefined();
        client.doc.transact(() => text?.insert(text.length, each.typed), "editor");
        await client.settled();

        const { data } = await core.exportMind(mindId, { format: "docx", trackChanges: true });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        const insertions = descendants(parseXml(xml), "w:ins").map((el) =>
          xml.slice(el.start ?? 0, el.end ?? 0).replace(/<[^>]+>/g, ""),
        );
        expect(insertions, each.label).toEqual([each.typed]);
        expect(descendants(parseXml(xml), "w:del"), each.label).toHaveLength(0);
        expect(acceptedParagraphs(xml), each.label).toEqual([each.base + each.typed]);
        expect(rejectedParagraphs(xml), each.label).toEqual([each.base]);
      } finally {
        core.close();
      }
    }
  });

  test("untouched cell at the intersection of a Word-tracked row and column keeps its revision ids verbatim", async () => {
    const ROBIN = 'w:author="Robin Vale" w:date="2026-10-02T09:00:00Z"';
    const insPara = (pId: number, tId: number, val: string) =>
      `<w:p><w:pPr><w:rPr><w:ins w:id="${pId}" ${ROBIN}/></w:rPr></w:pPr><w:ins w:id="${tId}" ${ROBIN}><w:r><w:t xml:space="preserve">${val}</w:t></w:r></w:ins></w:p>`;
    const body = tbl(3, [
      `<w:tr>${cell(paragraph(run("Cost")))}${cell(paragraph(run("65,114")))}${cell(insPara(7, 6, "Notes"), `<w:cellIns w:id="5" ${ROBIN}/>`)}</w:tr>`,
      `<w:tr>${cell(paragraph(run("Port")))}${cell(paragraph(run("11,238")))}${cell(insPara(15, 14, "65,851"), `<w:cellIns w:id="13" ${ROBIN}/>`)}</w:tr>`,
      `<w:tr><w:trPr><w:ins w:id="24" ${ROBIN}/></w:trPr>${cell(insPara(18, 17, "East"))}${cell(insPara(20, 19, "79,417"))}${cell(insPara(23, 22, "27,008"), `<w:cellIns w:id="21" ${ROBIN}/>`)}</w:tr>`,
    ]);
    const { core, mindId, client } = await openWordBody(body);
    try {
      const target = allTexts(client.blocks).find((each) => each.toString() === "65,114");
      expect(target).toBeDefined();
      client.doc.transact(() => {
        target?.delete(0, target.length);
        target?.insert(0, "66,000");
      }, "editor");
      await client.settled();

      const { data } = await core.exportMind(mindId, { format: "docx" });
      const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      expect(xml).toContain(`<w:cellIns w:id="21" ${ROBIN}/>`);
      expect(xml).toContain(insPara(23, 22, "27,008"));

      // Rejecting the inserted column still drops the intersection cell cleanly.
      const colProp = pendingProposals(client.blocks).find(
        (ref) => ref.id.includes("cellIns") || ref.id !== pendingProposals(client.blocks)[0]?.id,
      );
      expect(colProp).toBeDefined();
      await resolveChanges(client, "reject", (id) => id === colProp?.id);
      const { data: afterReject } = await core.exportMind(mindId, { format: "docx" });
      const afterXml = unzip(afterReject).get("word/document.xml")?.toString("utf8") ?? "";
      const widths = descendants(parseXml(afterXml), "w:tr").map(
        (tr) => descendants(tr, "w:tc").length,
      );
      expect(widths).toEqual([2, 2, 2]);
      expect(afterXml).not.toContain("27,008");
    } finally {
      core.close();
    }
  });
});
