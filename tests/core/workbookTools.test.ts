import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import {  type ShownPassage, shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { libreOfficeFixture } from "../helpers/workbookFixtures";

type Call = { tool: string; input: unknown };

function modelling(plan: {
  query: string;
  calls: ((passage: string) => Call)[];
  answer: string;
}): MockLanguageModelV4 {
  return scriptedModel((call) => {
    const searches = call.results.filter((result) => result.tool === "search_documents");
    if (searches.length === 0)
      return { calls: [{ tool: "search_documents", input: { query: plan.query } }] };
    const passages: ShownPassage[] = searches.flatMap((each) => shownPassages(each.text));
    const passage = passages[0]?.id ?? "P1";
    const done = call.results.filter(
      (result) => result.tool === "trace_formulas" || result.tool === "what_if",
    ).length;
    const next = plan.calls[done];
    if (next) return { calls: [next(passage)] };
    return { text: plan.answer };
  });
}


async function setUp(
  model: MockLanguageModelV4,
  name: string,
  contents: Uint8Array,
  ownWorkings = false,
) {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("chat", saved.service.id);
  const file = await writeSourceFile(await createTempDataFolder(), name, contents);
  const [document] = await addAndProcess(core, [file]);
  if (ownWorkings && document) await core.setNotCited(document.id, true);
  return { core, file, document };
}




describe("a workbook's formulas in an Answer", () => {



  test("the viewer gets a workbook's text without the formulas and saved values only the core reads", async () => {
    const model = modelling({ query: "EBITDA", calls: [], answer: "Answered." });
    const { core, document } = await setUp(model, "dcf.xlsx", libreOfficeFixture("dcf"));
    if (!document) throw new Error("The workbook wasn't added.");
    const labels = (await core.readDocumentText(document.id)).pages.map((page) => page.label);
    expect(labels.map((label) => label?.sheet)).toContain("DCF");
    expect(labels.filter((label) => label?.formulas || label?.saved || label?.workbook)).toEqual(
      [],
    );
  });






  




});
