import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { MIND_SETTINGS_FIELD } from "../../src/core";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { checkAgainOffer, readLess } from "../../src/renderer/src/editor/checkCardStage";
import { readNoteState } from "../../src/renderer/src/noteState";
import { CHECK_READS, mindCheckOf, writeMindCheck } from "../../src/shared/mindCheck";
import { checkGenerate, checkReply, listedSentences, type Plan } from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, heading, writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";

test.each([
  ["en", "Revenue fell 12% in Q3.", "Background"],
  ["zh-CN", "第三季度收入下降12%。", "背景"],
] as const)(
  "Check reads factual headings and sets aside plain headings (%s)",
  async (language, claim, plain) => {
    const asked: string[] = [];
    const plans: Record<string, Plan> = { [claim]: { verdict: "supported", quote: claim } };
    const model = scriptedModel((call) => checkReply(call, plans), {
      generate: (call) => {
        if (call.question === "find-claims") {
          asked.push(...listedSentences(call.prompt).map((line) => line.text));
          return { text: sortReply(call.prompt, (line) => (line === plain ? "no" : "claim")) };
        }
        return checkGenerate(plans)(call);
      },
    });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    await core.updateSettings({ user: { language } });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const folder = await createTempDataFolder();
    await addAndProcess(core, [await writeSourceFile(folder, "Evidence.md", claim)]);
    const mind = await core.createMind({ title: claim });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [heading(1, plain), heading(2, claim)]);
    await client.settled();
    const documents = await core.listDocuments();
    const state = () =>
      readNoteState({
        doc: client.doc,
        cellFigures: [],
        footing: [],
        documents,
        keptCitationTexts: [],
        folderId: null,
      });
    expect(state().health.toCheck).toHaveLength(2);
    expect(await core.planMindCheck(mind.id, "all")).toMatchObject({ kind: "ready", sentences: 2 });
    expect(
      await core.checkMind({ mindId: mind.id, requestId: "headings", mode: "all" }),
    ).toMatchObject({ kind: "checked" });
    await client.settled();
    expect(asked).toEqual([plain, claim]);
    expect(markedSentences(client.blocks).map((line) => line.check.text)).toEqual([claim]);
    expect(state().health.toCheck).toHaveLength(0);
    expect(mindCheckOf(client.doc)?.skipped).toHaveLength(1);
    const output = await createTempDataFolder();
    await core.setOutputLocation(output);
    expect((await core.saveCheckRecord(mind.id)).status).toBe("saved");
    const csv = (await readdir(output)).find((file) => file.endsWith(".csv"));
    if (!csv) throw new Error("Missing check record");
    const record = await readFile(join(output, csv), "utf8");
    expect(record).toContain(claim);
    expect(record).not.toContain(plain);

    const selectedMind = await core.createMind({ title: "Selected" });
    const selectedClient = await connectToMind(core, selectedMind.id);
    const selectedHeading = heading(2, claim);
    const blockId = selectedHeading.attrs?.id;
    if (typeof blockId !== "string") throw new Error("Missing heading id");
    writeMind(selectedClient, [selectedHeading]);
    await selectedClient.settled();
    await core.checkSentences({
      requestId: "heading-selection",
      mindId: selectedMind.id,
      action: "check-against-documents",
      from: { blockId, offset: 0 },
      to: { blockId, offset: claim.length },
    });
    await selectedClient.settled();
    expect(markedSentences(selectedClient.blocks).map((line) => line.check.text)).toEqual([claim]);
  },
  120_000,
);

test.each([
  ["en", "Background", "Background revised"],
  ["zh-CN", "背景", "新背景"],
] as const)(
  "plain headings stay quiet, then a changed heading is offered again (%s)",
  async (language, label, changed) => {
    const asked: string[] = [];
    const model = scriptedModel(() => ({ text: "" }), {
      generate: (call) => {
        if (call.question === "find-claims") {
          asked.push(...listedSentences(call.prompt).map((line) => line.text));
          return { text: sortReply(call.prompt, () => "no") };
        }
        return checkGenerate({})(call);
      },
    });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    await core.updateSettings({ user: { language } });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const folder = await createTempDataFolder();
    await addAndProcess(core, [
      await writeSourceFile(folder, "Evidence.md", "Evidence is available."),
    ]);
    const mind = await core.createMind({ title: "Title" });
    const client = await connectToMind(core, mind.id);
    const chineseLabels = [
      "背景",
      "概述",
      "方法",
      "计划",
      "范围",
      "目标",
      "进度",
      "安排",
      "流程",
      "材料",
      "人员",
      "日期",
      "地点",
      "内容",
      "时间",
      "方式",
      "步骤",
      "参考",
      "项目",
      "3. 市场",
    ];
    const labels =
      language === "en"
        ? Array.from({ length: 20 }, (_, i) => `${label} ${String.fromCharCode(65 + i)}`)
        : chineseLabels;
    writeMind(
      client,
      labels.map((line) => heading(2, line)),
    );
    await client.settled();
    const documents = await core.listDocuments();
    const state = () =>
      readNoteState({
        doc: client.doc,
        cellFigures: [],
        footing: [],
        documents,
        keptCitationTexts: [],
        folderId: null,
      });
    expect(state().health.toCheck).toHaveLength(0);
    await core.checkMind({ mindId: mind.id, requestId: "plain-headings", mode: "all" });
    await client.settled();
    expect(asked).toEqual(language === "zh-CN" ? [...labels.slice(0, 19), "市场"] : labels);
    expect(mindCheckOf(client.doc)?.skipped).toHaveLength(20);
    expect(state().health.toCheck).toHaveLength(0);
    editMind(client, (blocks) =>
      blocks.map((block, i) =>
        i === 0 ? { ...block, content: [{ type: "text", text: changed }] } : block,
      ),
    );
    await client.settled();
    expect(state().health.toCheck).toHaveLength(1);
    const newMind = await core.createMind({ title: "Title" });
    const newClient = await connectToMind(core, newMind.id);
    writeMind(newClient, [heading(2, language === "en" ? "Rent: 900" : "租金：900")]);
    await newClient.settled();
    expect(
      readNoteState({
        doc: newClient.doc,
        cellFigures: [],
        footing: [],
        documents,
        keptCitationTexts: [],
        folderId: null,
      }).health.toCheck,
    ).toHaveLength(1);
  },
  120_000,
);

test.each([
  ["en", "Revenue fell in Q3"],
  ["zh-CN", "第三季度收入下降"],
] as const)(
  "a check from before heading support offers the rest (%s)",
  async (language, claim) => {
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(
        scriptedModel(() => ({ text: "" }), { generate: checkGenerate({}) }),
      ).createChatModel,
    });
    await core.updateSettings({ user: { language } });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const folder = await createTempDataFolder();
    await addAndProcess(core, [await writeSourceFile(folder, "Evidence.md", claim)]);
    const mind = await core.createMind({ title: "Title" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [heading(2, claim)]);
    writeMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD), {
      at: "2026-12-01T00:00:00.000Z",
      sentences: 0,
      stop: null,
      skipped: [],
      unexamined: [],
      reads: CHECK_READS - 1,
    });
    await client.settled();
    const previous = mindCheckOf(client.doc);
    expect(readLess(previous)).toBe(true);
    expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({
      kind: "ready",
      sentences: 1,
    });
    expect(
      checkAgainOffer({ kind: "done", at: "2026-12-01T00:00:00.000Z" }, false, 1, previous),
    ).toBe("rest");
  },
  120_000,
);
