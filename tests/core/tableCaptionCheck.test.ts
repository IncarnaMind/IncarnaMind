/**
 * A caption beside a table can state a claim ("Table 2: Settlement at Pier 2 stopped in May",
 * "表 2：2号墩的沉降在5月停止"), so code never skips typed captions before the check sees them:
 * `core.checkSentences` sends both the English and Chinese captions beside a table to the model.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD } from "../../src/core/api";
import { checkingModel, isCheckRun, type Plan, sentenceOf } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModels } from "../helpers/models";

const tableNode = (rows: readonly (readonly string[])[]): JSONContent => ({
  type: "table",
  content: rows.map((cells, rowIndex) => ({
    type: "tableRow",
    content: cells.map((value) => ({
      type: rowIndex === 0 ? "tableHeader" : "tableCell",
      content: [note(value)],
    })),
  })),
});

describe("typed captions beside a table reach core.checkSentences", () => {
  test.each([
    {
      lang: "en" as const,
      sourceName: "readings-en.md",
      sourceText: "Pier 2 continued settling at 0.8 mm per month through August.",
      caption: "Table 2: Settlement at Pier 2 stopped in May",
      rows: [
        ["Pier", "Settlement (mm)"],
        ["Pier 2", "12.6"],
      ],
    },
    {
      lang: "zh-CN" as const,
      sourceName: "readings-zh.md",
      sourceText: "2号墩的沉降在6月至8月期间持续以每月0.8毫米的速率发展。",
      caption: "表 2：2号墩的沉降在5月停止",
      rows: [
        ["桥墩", "沉降量（毫米）"],
        ["2号墩", "12.6"],
      ],
    },
  ])(
    "sends a claim-bearing caption beside a table to the model ($lang)",
    async ({ lang, sourceName, sourceText, caption, rows }) => {
      const calls: ModelCall[] = [];
      const plans: Record<string, Plan> = {
        [caption]: {
          verdict: "contradicted",
          quote: sourceText,
        },
      };
      const models = scriptedModels(checkingModel(plans, calls));
      const core = startCore(await createTempDataFolder(), {
        createChatModel: models.createChatModel,
      });
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await core.updateSettings({ user: { language: lang } });

      const folder = await core.createLibraryGroup({ name: `Captions-${lang}`, description: "" });
      const [source] = await addAndProcess(core, [
        await writeSourceFile(await createSourceFolder(), sourceName, sourceText),
      ]);
      if (!source) throw new Error("Expected source document");
      await core.assignDocumentGroup(source.id, folder.id);

      const mind = await core.createMind({ title: `Report ${lang}`, folderId: folder.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note(caption), tableNode(rows)]);
      await client.settled();

      const firstBlock = client.doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
      const blockId =
        firstBlock && "getAttribute" in firstBlock
          ? String(firstBlock.getAttribute(BLOCK_ID_ATTRIBUTE) ?? "")
          : "";
      expect(blockId).not.toBe("");

      await core.checkSentences({
        requestId: `caption-${lang}`,
        mindId: mind.id,
        action: "check-against-documents",
        from: { blockId, offset: 0 },
        to: { blockId, offset: caption.length },
      });

      const checked = [...new Set(calls.filter(isCheckRun).map(sentenceOf))];
      expect(checked).toContain(caption);
    },
    30_000,
  );
});
