/**
 * A sheet that holds an older and a current version of the same rows, the older struck through or
 * hidden by the file (#1979). What the model is shown marks each such row on its own line, with
 * its row, and says what the mark means, so an Answer about the current state never takes a
 * set-aside row for a current one, nor guesses from the rows' order.
 */
import { join } from "node:path";
import {  expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import {
  figureRetryPrompt,
  quoteRetryPrompt,
  setAsideRowsMeaning,
  setAsideRowsNote,
} from "../../src/core/answers/prompt";
import { nearestExcerpt } from "../../src/core/answers/quoteRetry";
import { withSetAsideMarks } from "../../src/core/answers/sheetRows";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { type SheetRow, sheetWithRows } from "../helpers/sheetRows";

const LANGUAGES = {
  en: {
    sheet: "Load",
    head: ["Item", "Unit mass (kg)", "Quantity", "Subtotal (kg)"],
    items: ["Glass beads", "Control weights", "TOTAL"],
    question: "What is the current total load?",
  },
  "zh-CN": {
    sheet: "载荷",
    head: ["物品", "单位质量（千克）", "数量", "小计（千克）"],
    items: ["玻璃珠", "控制砝码", "合计"],
    question: "当前的总载荷是多少？",
  },
} as const;
type Language = keyof typeof LANGUAGES;

/** The load worksheet's two versions: rows 2–4 the earlier, rows 5–7 the current. */
function worksheet(language: Language, earlier: Partial<SheetRow> = {}): Buffer {
  const { sheet, head, items } = LANGUAGES[language];
  const [beads, weights, total] = items;
  return sheetWithRows(sheet, [
    { cells: [...head] },
    { cells: [beads, 0.125, 2, 0.25], ...earlier },
    { cells: [weights, 0.05, 3, 0.15], ...earlier },
    { cells: [total, "", "", 0.4], ...earlier },
    { cells: [beads, 0.075, 2, 0.15] },
    { cells: [weights, 0.05, 2, 0.1] },
    { cells: [total, "", "", 0.25] },
  ]);
}

const NOTE =
  "Where a set-aside row and an unmarked one give one item different figures, the unmarked one is the sheet's current figure, and the set-aside one is never given as current.";









test("a workbook read before the file's set-aside rows were kept is read again and marks them", async () => {
  const dataDir = await createTempDataFolder();
  const first = startCore(dataDir);
  const path = await writeSourceFile(
    await createTempDataFolder(),
    "Load worksheet.xlsx",
    worksheet("en", { struck: true }),
  );
  const [document] = await addAndProcess(first, [path]);
  if (!document) throw new Error("Missing Document.");
  first.close();
  const labels = () =>
    queryDatabase<{ label: string }>(
      dataDir,
      "SELECT label FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
      [document.id],
    ).map((row) => JSON.parse(row.label) as { struckRows?: number[] });
  expect(labels().map((label) => label.struckRows)).toEqual([[2, 3, 4]]);

  // As the build before left it: its version, and no struck-through rows in the labels.
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.transaction(() => {
      db.run("UPDATE documents SET processing_version = 23 WHERE id = ?", [document.id]);
      for (const { id, label } of db.all<{ id: string; label: string }>(
        "SELECT id, label FROM document_pages WHERE document_id = ?",
        [document.id],
      )) {
        const { struckRows: _struck, ...rest } = JSON.parse(label) as Record<string, unknown>;
        db.run("UPDATE document_pages SET label = ? WHERE id = ?", [JSON.stringify(rest), id]);
      }
    });
  } finally {
    db.close();
  }
  expect(labels().map((label) => label.struckRows)).toEqual([undefined]);

  const again = startCore(dataDir);
  expect((await again.listDocuments())[0]).toMatchObject({ id: document.id, status: "queued" });
  await waitForProcessing(again, [document.id]);
  expect(labels().map((label) => label.struckRows)).toEqual([[2, 3, 4]]);
  again.close();
});

test("a claim check of a sentence citing a struck-through row reads the row's mark and what it means", async () => {
  const model = scriptedModel(() => ({ text: "Done." }));
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("chat", saved.service.id);
  const path = await writeSourceFile(
    await createTempDataFolder(),
    "Load worksheet.xlsx",
    worksheet("en", { struck: true }),
  );
  const [document] = await addAndProcess(core, [path]);
  const [passage] = await core.searchPassages("TOTAL");
  if (!document || !passage) throw new Error("The worksheet wasn't added.");
  await core.checkClaim({
    claim: "The current total load is 0.4 kg.",
    cited: [
      {
        documentName: document.name,
        documentId: document.id,
        contentHash: document.contentHash,
        passageId: passage.passageId,
        quote: "TOTAL\t\t\t0.4",
      },
    ],
  });
  core.close();
  const prompt = JSON.stringify(model.doStreamCalls[0]?.prompt);
  expect(prompt).toContain(JSON.stringify("[row 4, struck through] TOTAL\t\t\t0.4").slice(1, -1));
  expect(prompt).toContain(NOTE);
});





test("a retry's excerpt that starts partway through a set-aside row keeps the row's mark", () => {
  const text = [
    "Item\tNote\tUnit mass (kg)\tQuantity",
    "[row 2, struck through] Glass beads\tWeighed on the old scale. Checked twice. Logged by the lab. Sent to the auditor.\t0.125\t2",
    "Glass beads\tWeighed on the new scale. Checked once. Logged by the lab. Sent to the buyer.\t0.075\t2",
  ].join("\n");
  const tokens = (each: string) => Math.ceil(each.length / 4);
  expect(
    nearestExcerpt(text, "Sent to the auditor.\t0.125\t2", "It was 0.125 kg.", 12, tokens),
  ).toBe("[row 2, struck through] Sent to the auditor.\t0.125\t2");
  expect(nearestExcerpt(text, "Sent to the buyer.\t0.075\t2", "It is 0.075 kg.", 12, tokens)).toBe(
    "Logged by the lab. Sent to the buyer.\t0.075\t2",
  );
});







test("a retry's excerpt of a Passage whose set-aside rows aren't marked line by line keeps saying so", () => {
  const warning = "[rows the file sets aside, not marked line by line: rows 30–31 struck through]";
  const text = [
    warning,
    ...Array.from({ length: 28 }, (_, index) => `Filler line ${index + 1}\t${index}`),
    "Glass beads\t0.125\t2",
    "Glass beads\t0.075\t2",
  ].join("\n");
  const tokens = (each: string) => Math.ceil(each.length / 4);
  const excerpt = nearestExcerpt(text, "Glass beads\t0.125\t2", "It was 0.125 kg.", 24, tokens);
  expect(excerpt.startsWith(`${warning}\n`)).toBe(true);
  expect(excerpt).toContain("Glass beads\t0.125\t2");
  expect(excerpt).not.toContain("Filler line 1\t");
});

test("a Passage found twice in its Units with other marks, or not at all, names its set-aside rows instead", () => {
  const units = [
    {
      page: 1,
      kind: "rows" as const,
      label: { sheet: "Load", from: 1, to: 4, rows: [1, 2, 3, 4], column: 0, struckRows: [4] },
      text: "Item\tQty\nBeads\t2\nWeights\t3\nBeads\t2",
    },
  ];
  const unplaced = "[rows the file sets aside, not marked line by line: row 4 struck through]";
  expect(withSetAsideMarks("Beads\t2", "Beads\t2", units)).toBe(`${unplaced}\nBeads\t2`);
  expect(withSetAsideMarks("Pins\t9", "Pins\t9", units)).toBe(`${unplaced}\nPins\t9`);
  expect(withSetAsideMarks("Weights\t3\nBeads\t2", "Weights\t3\nBeads\t2", units)).toBe(
    "Weights\t3\n[row 4, struck through] Beads\t2",
  );
  expect(withSetAsideMarks("Item\tQty\nBeads\t2", "Item\tQty\nBeads\t2", units)).toBe(
    "Item\tQty\nBeads\t2",
  );
  expect(setAsideRowsNote(unplaced)).toContain("none of them is known to be current");
  expect(setAsideRowsNote("[row 4, struck through] Beads\t2")).not.toContain("known to be current");
});

test.each([
  [
    "the request for exact quotes",
    (passage: string) =>
      quoteRetryPrompt([
        {
          marker: 1,
          sentence: "The total is 0.4 kg.",
          quote: "TOTAL 0.4",
          passage: "P1",
          text: passage,
        },
      ]),
  ],
  [
    "the request to fix figures",
    (passage: string) =>
      figureRetryPrompt([
        {
          marker: 1,
          given: "{}",
          problems: ["No such quote."],
          passages: [{ id: "P1", text: passage }],
        },
      ]),
  ],
])("%s says what a set-aside row's mark means, only when one is shown", (_name, prompt) => {
  const meaning = setAsideRowsMeaning("[row 4, struck through]");
  expect(prompt("[row 4, struck through] TOTAL\t\t\t0.4\nTOTAL\t\t\t0.25")).toContain(meaning);
  expect(prompt("TOTAL\t\t\t0.4\nTOTAL\t\t\t0.25")).not.toContain(meaning);
});
