import { describe, expect, test } from "vitest";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import {
  checkGenerate,
  checkReply,
  isCheckRun,
  listedSentences,
  type Plan,
  sentenceOf,
} from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { checkFile } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

const CASES = [
  { language: "en", item: "Item", cash: "Cash", receivables: "Receivables" },
  { language: "zh-CN", item: "项目", cash: "现金", receivables: "应收款项" },
] as const;

async function setUp(example: (typeof CASES)[number]) {
  const original = `${example.cash} — 2025: 3,820; 2024: 3,145`;
  const otherRow = `${example.receivables} — 2025: 2,610; 2024: 2,290`;
  const tableSorts: string[][] = [];
  const calls: ModelCall[] = [];
  const plans: Record<string, Plan> = { [original]: { verdict: "unsupported" } };
  const model = scriptedModel(
    (call) => {
      calls.push(call);
      return checkReply(call, plans);
    },
    {
      generate(call) {
        if (call.question !== "find-claims") return checkGenerate(plans)(call);
        const sentences = listedSentences(call.prompt);
        if (sentences.some(({ text }) => text === otherRow)) {
          tableSorts.push(sentences.map(({ text }) => text));
        }
        return { text: sortReply(call.prompt, (text) => (text === original ? "claim" : "no")) };
      },
    },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(sources, "Evidence.md", "These records describe published accounts."),
  ]);
  const row = (y: number, cells: readonly string[]) =>
    cells.map((text, column) => ({ text, x: [72, 260, 340][column] ?? 72, y }));
  const path = await writeSourceFile(
    sources,
    "Accounts.pdf",
    buildPdf([
      {
        placed: [
          ...row(720, [example.item, "2025", "2024"]),
          ...row(706, [example.cash, "3,820", "3,145"]),
          ...row(692, [example.receivables, "2,610", "2,290"]),
        ],
      },
    ]),
  );
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error("The report wasn't added.");
  const checked = () => calls.filter((call) => isCheckRun(call) && call.fresh).map(sentenceOf);
  return { core, documentId: document.id, tableSorts, original, checked };
}

for (const example of CASES)
  describe(`Verify sorting freshness, ${example.language}`, () => {
    test("an unchanged full table row reuses its completed sort", async () => {
      const setup = await setUp(example);
      const { start, client } = await checkFile(setup.core, setup.documentId);
      if (!client) throw new Error("The report's check wasn't made.");
      expect(start).toMatchObject({
        kind: "app",
        result: { kind: "checked", claims: 1, checked: 1 },
      });
      expect(readMind(client).content.content.map((block) => block.type.name)).toEqual(["table"]);
      expect(setup.tableSorts).toHaveLength(1);
      expect(setup.tableSorts[0]).toContain(setup.original);
      expect(setup.checked()).toEqual([setup.original]);
      expect(claimSpans(readMind(client), null).map((span) => span.sentence.text)).toEqual([
        example.cash,
      ]);
    });
  });
