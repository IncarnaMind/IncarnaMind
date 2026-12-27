/**
 * Word export Saved line AI-text marking (#1258):
 * - A Note with no AI text says nothing about AI text (neither "AI text marked" nor "AI text not
 *   marked"), whether `markAiText` is on or off, for both new Word exports and Word patch exports,
 *   in English and Simplified Chinese.
 * - A Note that holds AI text says "AI text marked" when `markAiText` is on and "AI text not
 *   marked" when `markAiText` is off.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { GENERATED_MARK, MIND_CONTENT_FIELD } from "../../src/core/api";
import { chosenParts } from "../../src/shared/exportOptions";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { paragraph as docxParagraph, run as docxRun, wordFile } from "../helpers/word";

const tOf = (language: "en" | "zh-CN") => (key: MessageKey, params?: MessageParams) =>
  translate(language, key, params);

const aiParagraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text, marks: [{ type: GENERATED_MARK }] }],
});

describe("Word export AI-text marking on Saved line (#1258)", () => {
  test.each(["en", "zh-CN"] as const)(
    "native Word export with no AI text returns markAiText: null and says nothing (%s)",
    async (language) => {
      const core = startCore(await createTempDataFolder(), { now: manualClock().now });
      await core.updateSettings({ user: { language } });
      const mind = await core.createMind({ title: "Manual Report" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("Pier 2 settlement measured 11.4 mm on 14 September.")]);
      await client.settled();

      const marked = await core.exportMind(mind.id, { format: "docx", markAiText: true });
      expect(marked.markAiText).toBeNull();
      expect(chosenParts(tOf(language), { places: null, markAiText: marked.markAiText })).toEqual(
        [],
      );

      const unmarked = await core.exportMind(mind.id, { format: "docx", markAiText: false });
      expect(unmarked.markAiText).toBeNull();
      expect(chosenParts(tOf(language), { places: null, markAiText: unmarked.markAiText })).toEqual(
        [],
      );
    },
  );

  test.each(["en", "zh-CN"] as const)(
    "imported Word patch export with no AI text returns markAiText: null for both mark and leave (%s)",
    async (language) => {
      const core = startCore(await createTempDataFolder(), { now: manualClock().now });
      await core.updateSettings({ user: { language } });
      const dir = await createTempDataFolder();
      const docxPath = join(dir, "Manual.docx");
      await writeFile(
        docxPath,
        wordFile({ body: docxParagraph(docxRun("Pier 2 settlement measured 11.4 mm.")) }),
      );
      const imported = await core.importWordFile({
        path: docxPath,
        origin: "own",
        addOriginal: false,
      });
      if (!imported.ok) throw new Error(`Import failed: ${imported.refusal}`);
      const client = await connectToMind(core, imported.mind.id);
      const blocks = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
      const start = Date.now();
      while (blocks.length === 0 && Date.now() - start < 10_000) {
        await new Promise((r) => setTimeout(r, 25));
      }

      const marked = await core.exportMind(imported.mind.id, { format: "docx", markAiText: true });
      expect(marked.markAiText).toBeNull();
      expect(chosenParts(tOf(language), { places: null, markAiText: marked.markAiText })).toEqual(
        [],
      );

      const unmarked = await core.exportMind(imported.mind.id, {
        format: "docx",
        markAiText: false,
      });
      expect(unmarked.markAiText).toBeNull();
      expect(chosenParts(tOf(language), { places: null, markAiText: unmarked.markAiText })).toEqual(
        [],
      );
    },
  );

  test.each([
    { language: "en" as const, markedText: "AI text marked", unmarkedText: "AI text not marked" },
    {
      language: "zh-CN" as const,
      markedText: "已标出 AI 生成的文字",
      unmarkedText: "未标出 AI 生成的文字",
    },
  ])(
    "Word export with real AI text reports marked or unmarked accurately ($language)",
    async ({ language, markedText, unmarkedText }) => {
      const core = startCore(await createTempDataFolder(), { now: manualClock().now });
      await core.updateSettings({ user: { language } });
      const mind = await core.createMind({ title: "AI Report" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        note("Summary of readings."),
        aiParagraph("Total settlement across both piers reached 24.0 mm."),
      ]);
      await client.settled();

      const marked = await core.exportMind(mind.id, { format: "docx", markAiText: true });
      expect(marked.markAiText).toBe(true);
      expect(chosenParts(tOf(language), { places: null, markAiText: marked.markAiText })).toEqual([
        markedText,
      ]);

      const unmarked = await core.exportMind(mind.id, { format: "docx", markAiText: false });
      expect(unmarked.markAiText).toBe(false);
      expect(chosenParts(tOf(language), { places: null, markAiText: unmarked.markAiText })).toEqual(
        [unmarkedText],
      );
    },
  );
});
