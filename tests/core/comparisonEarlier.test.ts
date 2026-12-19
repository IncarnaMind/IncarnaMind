/**
 * A comparison table an earlier version filled (#4689). No version makes or fills one now, and
 * the table stays in its Note as written: it is accepted or rejected, read, exported and synced.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { describe, expect, test } from "vitest";
import { MIND_CONTENT_FIELD } from "../../src/core";
import { readBlocks } from "../../src/core/mindText";
import { setUpWithDocuments, unaskedModel } from "../helpers/citations";
import { storeLineAnswers } from "../helpers/comparisons";
import { startCore } from "../helpers/core";
import { footnotesOf, part, textOf, unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import {
  note,
  outline,
  readMind,
  resolveChanges,
  shownWithAiText,
  writeMind,
} from "../helpers/minds";

/** Three suppliers' terms, a line each. */
const SUPPLIERS = [
  {
    name: "Corvane.txt",
    contents: "Corvane Agreement.\nTermination notice: 90 days.\nLiability cap: 12 months of fees.",
  },
  {
    name: "Halvard.txt",
    contents: "Halvard MSA.\nTermination notice: 6 months.\nLiability cap: twice the annual fees.",
  },
  {
    name: "Lumeric.txt",
    contents: "Lumeric Order Form.\nTermination notice: 30 days.\nGoverning law: New York.",
  },
];
const QUESTIONS = ["Termination notice", "Liability cap"];

const suppliers = () => setUpWithDocuments(unaskedModel(), SUPPLIERS);

/** The Mind's comparison table, as the editor reads it: its waiting change and each row's cells. */
function tableIn(client: MindClient) {
  let table: ProseMirrorNode | null = null;
  readMind(client).forEach((block) => {
    if (block.type.name === "comparisonTable") table = block;
  });
  if (!table) throw new Error("There is no comparison table in the Mind.");
  const found = table as ProseMirrorNode;
  const rows: string[][] = [];
  found.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => {
      cells.push(cell.textContent.trim());
    });
    rows.push(cells);
  });
  return { proposal: found.attrs.proposal as { kind: string } | null, rows };
}

describe("A comparison table an earlier version filled", () => {
  // protects=a table that still waits for the User is left out of what is read until accepted, Accept all keeps it and Reject all takes it out; fails_when=a waiting table is read as the Note's, or either answer does the other's work; no_claim=how the buttons look.
  test("still waiting for the User: Accept all keeps it, Reject all takes it out", async () => {
    const setup = await suppliers();
    const { client } = setup;
    const first = note("Ten suppliers made the shortlist.");
    writeMind(client, [first, note("Procurement wants one name by Friday.")]);
    await client.settled();
    await storeLineAnswers(setup, SUPPLIERS, QUESTIONS, {
      waiting: true,
      afterBlockId: first.attrs?.id as string,
    });

    expect(outline(client)).toEqual(["paragraph", "comparisonTable", "paragraph"]);
    expect(tableIn(client).proposal).toMatchObject({ kind: "insert" });
    const read = () =>
      readBlocks(client.blocks, {
        includeQuestions: true,
        footnote: () => ({ source: "", unverified: false }),
        trimBeforeCitation: false,
      });
    expect(read().map((block) => block.kind)).toEqual(["paragraph", "paragraph"]);

    const accepted = await resolveChanges(client, "accept");
    expect(accepted).toHaveLength(1);
    expect(tableIn(client).proposal).toBeNull();
    expect(read().map((block) => block.kind)).toEqual(["paragraph", "table", "paragraph"]);

    await storeLineAnswers(setup, SUPPLIERS, ["Governing law"], { waiting: true });
    const tables = () => outline(client).filter((type) => type === "comparisonTable");
    expect(tables()).toHaveLength(2);
    await resolveChanges(client, "reject");
    expect(tables()).toHaveLength(1);
  });

  // protects=the cells' words stay marked as AI text after the table is accepted; fails_when=accepting the table takes the mark off its words; no_claim=none beyond protects.
  test("its cells' words are AI text, and stay AI text once the table is accepted", async () => {
    const setup = await suppliers();
    const { client } = setup;
    await storeLineAnswers(setup, SUPPLIERS, QUESTIONS, { waiting: true });
    const shownCells = () => {
      const shown: string[] = [];
      readMind(client).descendants((node) => {
        if (node.type.name !== "comparisonCell") return true;
        shown.push(shownWithAiText(node));
        return false;
      });
      return shown;
    };
    const marked = ["«90 days »￼", "«12 months of fees »￼"];
    expect(shownCells().slice(0, 2)).toEqual(marked);

    await resolveChanges(client, "accept");
    expect(tableIn(client).proposal).toBeNull();
    expect(shownCells().slice(0, 2)).toEqual(marked);
  });

  // protects=the table exports to Markdown and Word as a table, its Citations as footnotes, a removed Document's row and quote saying so, in the interface's language; fails_when=a row, a footnote or the removed mark is missing or in the wrong language; no_claim=the Excel and CSV files, which have their own tests.
  test("exports to Markdown and Word as a table with its Citations as footnotes, in the interface's language", async () => {
    const setup = await suppliers();
    const { core, mind, documents } = setup;
    await storeLineAnswers(setup, SUPPLIERS, QUESTIONS);
    const lumeric = documents[2];
    if (!lumeric) throw new Error("Lumeric wasn't added.");
    await core.deleteDocument(lumeric.id);

    const markdown = new TextDecoder().decode(
      (await core.exportMind(mind.id, { format: "markdown" })).data,
    );
    const [table, footnotes] = markdown.trim().split("\n\n");
    expect(table?.split("\n")).toEqual([
      "| Document | Termination notice | Liability cap |",
      "| --- | --- | --- |",
      "| Corvane | 90 days[^1] | 12 months of fees[^2] |",
      "| Halvard | 6 months[^3] | twice the annual fees[^4] |",
      "| Lumeric (source removed) | 30 days[^5] | not found |",
    ]);
    const notes = footnotes?.split("\n") ?? [];
    expect(notes).toHaveLength(5);
    expect(notes[0]).toMatch(/^\[\^1\]: Corvane, /);
    expect(notes[2]).toMatch(/^\[\^3\]: Halvard, /);
    // Its Document is gone, so its quote can't be checked any more.
    expect(notes[4]).toMatch(/^\[\^5\]: Lumeric, .*\[unverified\]$/);

    const files = unzip((await core.exportMind(mind.id, { format: "docx" })).data);
    const word = part(files, "word/document.xml");
    const rows = [
      ...(/<w:tbl>[\s\S]*<\/w:tbl>/.exec(word)?.[0] ?? "").matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g),
    ];
    expect(rows[0]?.[1]).toContain("<w:tblHeader/>");
    expect(
      rows.map((row) =>
        [...(row[1] ?? "").matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((cell) =>
          textOf(cell[1] ?? ""),
        ),
      ),
    ).toEqual([
      ["Document", "Termination notice", "Liability cap"],
      ["Corvane", "90 days[1]", "12 months of fees[2]"],
      ["Halvard", "6 months[3]", "twice the annual fees[4]"],
      ["Lumeric (source removed)", "30 days[5]", "not found"],
    ]);
    expect(Object.values(footnotesOf(part(files, "word/footnotes.xml")))).toHaveLength(5);

    await core.updateSettings({ user: { language: "zh-CN" } });
    const chinese = new TextDecoder().decode(
      (await core.exportMind(mind.id, { format: "markdown" })).data,
    );
    expect(chinese).toContain("| 文档 | Termination notice | Liability cap |");
    expect(chinese).toContain("| Lumeric（来源已删除） | 30 days[^5] | 未找到 |");
  });

  // protects=the table reaches another device that was offline and is there after a restart; fails_when=its cells are missing or changed on the other device or after reopening; no_claim=none beyond protects.
  test("survives sync and a restart: another device sees its cells, and they're there after reopening", async () => {
    const setup = await suppliers();
    const { core, mind, dataDir } = setup;
    const other = await connectToMind(core, mind.id);
    other.goOffline();
    writeMind(other, [note("Written offline on another computer.")]);

    await storeLineAnswers(setup, SUPPLIERS, QUESTIONS);
    await other.goOnline();
    expect(tableIn(other).rows.map((row) => row[0])).toEqual(["90 days", "6 months", "30 days"]);

    core.close();
    const reopened = startCore(dataDir);
    const again = await connectToMind(reopened, mind.id);
    expect(tableIn(again).rows.map((row) => row[1])).toEqual([
      "12 months of fees",
      "twice the annual fees",
      "",
    ]);
    expect(again.doc.getXmlFragment(MIND_CONTENT_FIELD).length).toBeGreaterThan(1);
    reopened.close();
  });
});
