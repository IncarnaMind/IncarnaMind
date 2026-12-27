import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { CITATION_NODE, MIND_SETTINGS_FIELD } from "../../src/core";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { checkAgainOffer, readLess } from "../../src/renderer/src/editor/checkCardStage";
import { readNoteState } from "../../src/renderer/src/noteState";
import { CHECK_READS, mindCheckOf, writeMindCheck } from "../../src/shared/mindCheck";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkGenerate, checkReply, listedSentences, type Plan } from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, heading, note, writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";

test.each([
  ["en", "Revenue fell 12% in Q3.", "Background"],
  ["zh-CN", "第三季度收入下降12%。", "背景"],
] as const)(
  "Check reads factual headings and sets aside plain headings (%s)",
  async (language, claim, plain) => {
    const asked: string[] = [];
    const body = language === "en" ? "The report is available." : "报告已发布。";
    const evidence = claim.replace("12%", "5%");
    const plans: Record<string, Plan> = {
      [claim]: {
        verdict: "contradicted",
        quote: evidence,
        change: { from: "12%", to: "5%" },
      },
    };
    const model = scriptedModel((call) => checkReply(call, plans), {
      generate: (call) => {
        if (call.question === "find-claims") {
          asked.push(...listedSentences(call.prompt).map((line) => line.text));
          return {
            text: sortReply(call.prompt, (line) =>
              line === plain || line === body ? "no" : "claim",
            ),
          };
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
    await addAndProcess(core, [await writeSourceFile(folder, "Evidence.md", evidence)]);
    const mind = await core.createMind({ title: claim });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [heading(1, plain), heading(2, claim), note(body)]);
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
    expect(state().health.toCheck).toHaveLength(1);
    expect(await core.planMindCheck(mind.id, "all")).toMatchObject({ kind: "ready", sentences: 3 });
    expect(
      await core.checkMind({ mindId: mind.id, requestId: "headings", mode: "all" }),
    ).toMatchObject({ kind: "checked" });
    await client.settled();
    expect(asked).toEqual([plain, claim, body]);
    expect(markedSentences(client.blocks).map((line) => line.check.text)).toEqual([claim]);
    expect(state().health.toCheck).toHaveLength(0);
    expect(state().health.contradicted).toHaveLength(1);
    expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({ kind: "unchanged" });
    expect(mindCheckOf(client.doc)?.skipped).toHaveLength(2);
    const output = await createTempDataFolder();
    await core.setOutputLocation(output);
    expect((await core.saveCheckRecord(mind.id)).status).toBe("saved");
    const csv = (await readdir(output)).find((file) => file.endsWith(".csv"));
    if (!csv) throw new Error("Missing check record");
    const record = await readFile(join(output, csv), "utf8");
    expect(record).toContain(claim);
    expect(record).not.toContain(plain);
    editMind(client, (blocks) =>
      blocks.map((block, index) =>
        index === 1
          ? {
              ...block,
              content: block.content?.map((item) =>
                item.type === "text" ? { ...item, text: item.text?.replace("12%", "15%") } : item,
              ),
            }
          : block,
      ),
    );
    await client.settled();
    expect(state().health.toCheck).toHaveLength(1);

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
    writeMind(client, [
      ...labels.map((line) => heading(2, line)),
      note(language === "en" ? "Thanks!" : "谢谢！"),
    ]);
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
    expect(asked).toEqual([
      ...(language === "zh-CN" ? [...labels.slice(0, 19), "市场"] : labels),
      language === "en" ? "Thanks!" : "谢谢！",
    ]);
    expect(mindCheckOf(client.doc)?.skipped).toHaveLength(21);
    expect(state().health.toCheck).toHaveLength(0);
    const before = asked.length;
    expect(
      await core.checkMind({ mindId: mind.id, requestId: "unchanged-headings", mode: "changed" }),
    ).toMatchObject({ kind: "nothing" });
    expect(asked).toHaveLength(before);
    editMind(client, (blocks) =>
      blocks.map((block, i) =>
        i === 0 ? { ...block, content: [{ type: "text", text: changed }] } : block,
      ),
    );
    await client.settled();
    expect(state().health.toCheck).toHaveLength(0);
    await core.checkMind({ mindId: mind.id, requestId: "changed-heading", mode: "changed" });
    expect(asked.slice(before)).toEqual([changed]);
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
    ).toHaveLength(0);
  },
  120_000,
);

test.each([
  ["en", "Revenue fell in Q3"],
  ["zh-CN", "第三季度收入下降"],
] as const)(
  "a check from before heading support stays fully read (%s)",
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
    writeMind(client, [heading(2, claim), note(language === "en" ? "Thanks!" : "谢谢！")]);
    writeMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD), {
      at: "2026-12-01T00:00:00.000Z",
      sentences: 0,
      stop: null,
      skipped: [],
      unexamined: [],
      reads: 2,
    });
    await client.settled();
    const previous = mindCheckOf(client.doc);
    expect(CHECK_READS).toBe(2);
    expect(readLess(previous)).toBe(false);
    expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({
      kind: "ready",
      sentences: 2,
    });
    expect(
      checkAgainOffer({ kind: "done", at: "2026-12-01T00:00:00.000Z" }, false, 1, previous),
    ).not.toBe("rest");
  },
  120_000,
);

test("a supported heading is supported rather than offered in the not-yet-cited row", async () => {
  const claim = "Revenue rose by 12% in Q3.";
  const plans: Record<string, Plan> = { [claim]: { verdict: "supported", quote: claim } };
  const model = scriptedModel((call) => checkReply(call, plans), {
    generate: (call) =>
      call.question === "find-claims"
        ? { text: sortReply(call.prompt, (line) => (line === claim ? "claim" : "no")) }
        : checkGenerate(plans)(call),
  });
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const folder = await createTempDataFolder();
  await addAndProcess(core, [await writeSourceFile(folder, "Evidence.md", claim)]);
  const mind = await core.createMind({ title: "Report" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [heading(2, claim), note("Background.")]);
  await client.settled();
  await core.checkMind({ mindId: mind.id, requestId: "supported-heading", mode: "all" });
  await client.settled();
  const state = readNoteState({
    doc: client.doc,
    cellFigures: [],
    footing: [],
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId: null,
  });
  expect(state.health.supported).toBe(1);
  expect(state.health.notYetCited).toEqual([]);
  expect(state.health.citable).toEqual([]);
  expect(state.health.noCitation).toEqual([]);
  await core.close();
}, 120_000);

test("a whole check of a heading-only Note sends no requests", async () => {
  const calls: string[] = [];
  const model = scriptedModel(
    () => {
      calls.push("reply");
      return { text: "" };
    },
    {
      generate: (call) => {
        calls.push(call.question ?? "generate");
        return { text: sortReply(call.prompt, () => "no") };
      },
    },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const folder = await createTempDataFolder();
  await addAndProcess(core, [await writeSourceFile(folder, "Evidence.md", "A report.")]);
  const mind = await core.createMind({ title: "Report" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [heading(1, "Background")]);
  await client.settled();
  expect(await core.planMindCheck(mind.id, "all")).toMatchObject({ kind: "nothing" });
  expect(
    await core.checkMind({ mindId: mind.id, requestId: "heading-only", mode: "all" }),
  ).toMatchObject({ kind: "nothing" });
  expect(calls).toEqual([]);
  await core.close();
}, 120_000);

test("a Note heading settled as kept-inside counts as Not checked in Note state, Check record, and connected AI while untried or set-aside headings stay uncounted", async () => {
  const bodyClaim = "Public baseline is 100.";
  const plans: Record<string, Plan> = {
    [bodyClaim]: { verdict: "supported", quote: bodyClaim },
  };
  const model = scriptedModel((call) => checkReply(call, plans), {
    generate: (call) =>
      call.question === "find-claims"
        ? { text: sortReply(call.prompt, (line) => (line === "Overview" ? "no" : "claim")) }
        : checkGenerate(plans)(call),
  });
  const { core } = await startAgentsCore(model);
  const output = await createTempDataFolder();
  await core.setOutputLocation(output);
  const sourceDir = await createTempDataFolder();

  const openFolder = await core.createLibraryGroup({ name: "OpenFolder", description: "" });
  const walledFolder = await core.createLibraryGroup({
    name: "VaultHeading",
    description: "",
    keepInside: true,
  });
  const [walledDoc] = await addAndProcess(core, [
    await writeSourceFile(sourceDir, "Secret.md", "Revenue grew 12% in Q3."),
  ]);
  if (!walledDoc) throw new Error("Expected walledDoc");
  await core.assignDocumentGroup(walledDoc.id, walledFolder.id);
  const [openDoc] = await addAndProcess(core, [
    await writeSourceFile(sourceDir, "Open.md", bodyClaim),
  ]);
  if (!openDoc) throw new Error("Expected openDoc");
  await core.assignDocumentGroup(openDoc.id, openFolder.id);

  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Checker",
    client: "claude-code",
    folderIds: [openFolder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const createdMind = (await agent.callTool({
    name: "create_mind",
    arguments: { title: "Report", folderId: openFolder.id, markdown: "Seed." },
  })) as { structuredContent?: { mindId?: string } };
  const mindId = createdMind.structuredContent?.mindId;
  if (!mindId) throw new Error("Expected mindId");

  const client = await connectToMind(core, mindId);
  writeMind(client, [
    heading(1, "Overview"),
    {
      type: "heading",
      attrs: { id: randomUUID(), level: 2 },
      content: [
        { type: "text", text: "Revenue grew 12% in Q3." },
        {
          type: CITATION_NODE,
          attrs: {
            documentId: walledDoc.id,
            documentName: walledDoc.name,
            contentHash: walledDoc.contentHash,
            quote: "Revenue grew 12% in Q3.",
            pageFrom: 1,
            pageTo: 1,
          },
        },
      ],
    },
    note(bodyClaim),
  ]);
  await client.settled();

  await core.checkMind({ mindId, requestId: "heading-wall", mode: "all" });
  await client.settled();

  const saved = await core.saveCheckRecord(mindId);
  expect(saved.status).toBe("saved");
  const csvName = (await readdir(output)).find((file) => file.endsWith(".csv"));
  if (!csvName) throw new Error("Missing CSV check record");
  const csv = await readFile(join(output, csvName), "utf8");
  expect(csv).toContain("Sentences,Supported 1; Not checked 1");
  expect(csv).toContain("Sentence,Revenue grew 12% in Q3.,Not checked");
  expect(csv).not.toContain("Sentence,Overview,");

  const agentRes = (await agent.callTool({
    name: "check_mind",
    arguments: { mindId },
  })) as {
    isError?: boolean;
    structuredContent?: { claims?: { sentence: string }[] };
  };
  expect(agentRes.isError ?? false).toBe(false);
  expect(
    agentRes.structuredContent?.claims?.some((c) => c.sentence.includes("Revenue grew 12% in Q3.")),
  ).toBe(true);

  const documents = await core.listDocuments();
  const noteReading = readNoteState({
    doc: client.doc,
    cellFigures: [],
    footing: [],
    documents,
    keptCitationTexts: [],
    folderId: openFolder.id,
    keptInside: (id) => (id === walledDoc.id ? walledFolder.name : null),
  });
  expect(noteReading.health.supported).toBe(1);
  expect(noteReading.state?.cantCheck).toBe(1);
  expect(noteReading.state?.tone).not.toBe("success");
  await core.close();
}, 120_000);

test("a heading-only Note with a walled Citation has nothing to check and writes no mark", async () => {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(
      scriptedModel(() => ({ text: "" }), { generate: checkGenerate({}) }),
    ).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sourceDir = await createTempDataFolder();
  const walledFolder = await core.createLibraryGroup({
    name: "VaultHeadingOnly",
    description: "",
    keepInside: true,
  });
  const [walledDoc] = await addAndProcess(core, [
    await writeSourceFile(sourceDir, "VaultOnly.md", "Secret Q4 margin was 38%."),
  ]);
  if (!walledDoc) throw new Error("Expected walledDoc");
  await core.assignDocumentGroup(walledDoc.id, walledFolder.id);
  await addAndProcess(core, [await writeSourceFile(sourceDir, "Open.md", "Open doc.")]);

  const mind = await core.createMind({ title: "Heading Only" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    {
      type: "heading",
      attrs: { id: randomUUID(), level: 1 },
      content: [
        { type: "text", text: "Secret Q4 margin was 38%." },
        {
          type: CITATION_NODE,
          attrs: {
            documentId: walledDoc.id,
            documentName: walledDoc.name,
            contentHash: walledDoc.contentHash,
            quote: "Secret Q4 margin was 38%.",
            pageFrom: 1,
            pageTo: 1,
          },
        },
      ],
    },
  ]);
  await client.settled();

  expect(await core.planMindCheck(mind.id, "all")).toMatchObject({ kind: "nothing" });
  expect(
    await core.checkMind({ mindId: mind.id, requestId: "heading-only-wall", mode: "all" }),
  ).toMatchObject({ kind: "nothing" });
  await client.settled();
  expect(markedSentences(client.blocks)).toHaveLength(0);
  await core.close();
}, 120_000);

test("built-in checkSentences on a selected walled sentence settles kept-inside and returns checked", async () => {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(
      scriptedModel(() => ({ text: "" }), { generate: checkGenerate({}) }),
    ).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sourceDir = await createTempDataFolder();
  const walledFolder = await core.createLibraryGroup({
    name: "VaultSingle",
    description: "",
    keepInside: true,
  });
  const [walledDoc] = await addAndProcess(core, [
    await writeSourceFile(sourceDir, "VaultSingle.md", "Private EBITDA was 42 million."),
  ]);
  if (!walledDoc) throw new Error("Expected walledDoc");
  await core.assignDocumentGroup(walledDoc.id, walledFolder.id);
  await addAndProcess(core, [await writeSourceFile(sourceDir, "Open.md", "Open context.")]);

  const mind = await core.createMind({ title: "Single Check" });
  const client = await connectToMind(core, mind.id);
  const blockId = randomUUID();
  const sentence = "Private EBITDA was 42 million.";
  writeMind(client, [
    {
      type: "paragraph",
      attrs: { id: blockId },
      content: [
        { type: "text", text: sentence },
        {
          type: CITATION_NODE,
          attrs: {
            documentId: walledDoc.id,
            documentName: walledDoc.name,
            contentHash: walledDoc.contentHash,
            quote: sentence,
            pageFrom: 1,
            pageTo: 1,
          },
        },
      ],
    },
  ]);
  await client.settled();

  const result = await core.checkSentences({
    mindId: mind.id,
    requestId: "single-wall",
    action: "check-against-documents",
    from: { blockId, offset: 0 },
    to: { blockId, offset: sentence.length + 1 },
  });
  await client.settled();

  const marks = markedSentences(client.blocks);
  expect(marks).toHaveLength(1);
  expect(marks[0]?.check.reason).toBe("kept-inside");
  expect(result).toMatchObject({ kind: "checked", sentences: 1, checked: 0, smallModel: false });
  await core.close();
}, 120_000);

test("a heading the AI set aside never counts as checked or Not checked", async () => {
  const bodyClaim = "Revenue rose 5% in Q2.";
  const plans: Record<string, Plan> = {
    [bodyClaim]: { verdict: "supported", quote: bodyClaim },
  };
  const model = scriptedModel((call) => checkReply(call, plans), {
    generate: (call) =>
      call.question === "find-claims"
        ? { text: sortReply(call.prompt, (line) => (line === "Background" ? "no" : "claim")) }
        : checkGenerate(plans)(call),
  });
  const { core } = await startAgentsCore(model);
  const output = await createTempDataFolder();
  await core.setOutputLocation(output);
  const sourceDir = await createTempDataFolder();
  await addAndProcess(core, [await writeSourceFile(sourceDir, "Doc.md", bodyClaim)]);

  const mind = await core.createMind({ title: "Set Aside Heading" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [heading(1, "Background"), note(bodyClaim)]);
  await client.settled();

  const beforeDocs = await core.listDocuments();
  const read = () =>
    readNoteState({
      doc: client.doc,
      cellFigures: [],
      footing: [],
      documents: beforeDocs,
      keptCitationTexts: [],
      folderId: null,
    });
  expect(read().health.toCheck).toHaveLength(1);
  expect(read().state?.cantCheck ?? 0).toBe(0);

  await core.checkMind({ mindId: mind.id, requestId: "set-aside-heading", mode: "all" });
  await client.settled();

  // No mark is written on the set-aside heading; counts stay Supported 1, Not checked 0.
  expect(markedSentences(client.blocks).map((line) => line.check.text)).toEqual([bodyClaim]);
  expect(read().health.supported).toBe(1);
  expect(read().health.toCheck).toHaveLength(0);
  expect(read().state?.cantCheck ?? 0).toBe(0);
  expect(read().state?.tone).toBe("success");

  expect((await core.saveCheckRecord(mind.id)).status).toBe("saved");
  const csvName = (await readdir(output)).find((file) => file.endsWith(".csv"));
  if (!csvName) throw new Error("Missing CSV check record");
  const csv = await readFile(join(output, csvName), "utf8");
  expect(csv).toContain("Sentences,Supported 1");
  expect(csv).not.toContain("Not checked");
  expect(csv).not.toContain("Background");
  await core.close();
}, 120_000);

test("checkSentences does not return checked when the last Document in scope is deleted while preparing", async () => {
  let deleteLastDoc: (() => void) | null = null;
  const models = scriptedModels(
    scriptedModel(() => ({ text: "" }), { generate: checkGenerate({}) }),
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: (provider) => {
      deleteLastDoc?.();
      deleteLastDoc = null;
      return models.createChatModel(provider);
    },
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sourceDir = await createTempDataFolder();
  const openFolder = await core.createLibraryGroup({ name: "OpenScope", description: "" });
  const walledFolder = await core.createLibraryGroup({
    name: "VaultScope",
    description: "",
    keepInside: true,
  });
  const [walledDoc] = await addAndProcess(core, [
    await writeSourceFile(sourceDir, "VaultScope.md", "Private margin was 42%."),
  ]);
  const [openDoc] = await addAndProcess(core, [
    await writeSourceFile(sourceDir, "OpenScope.md", "Open context."),
  ]);
  if (!walledDoc || !openDoc) throw new Error("Expected docs");
  await core.assignDocumentGroup(walledDoc.id, walledFolder.id);
  await core.assignDocumentGroup(openDoc.id, openFolder.id);

  const mind = await core.createMind({ title: "Scope Deleted", folderId: openFolder.id });
  const client = await connectToMind(core, mind.id);
  const blockId = randomUUID();
  const sentence = "Private margin was 42%.";
  writeMind(client, [
    {
      type: "paragraph",
      attrs: { id: blockId },
      content: [
        { type: "text", text: sentence },
        {
          type: CITATION_NODE,
          attrs: {
            documentId: walledDoc.id,
            documentName: walledDoc.name,
            contentHash: walledDoc.contentHash,
            quote: sentence,
            pageFrom: 1,
            pageTo: 1,
          },
        },
      ],
    },
  ]);
  await client.settled();

  deleteLastDoc = () => {
    void core.deleteDocument(openDoc.id);
  };
  const result = await core.checkSentences({
    mindId: mind.id,
    requestId: "deleted-scope-wall",
    action: "check-against-documents",
    from: { blockId, offset: 0 },
    to: { blockId, offset: sentence.length + 1 },
  });
  await client.settled();

  expect(markedSentences(client.blocks)).toHaveLength(0);
  expect(result.kind).not.toBe("checked");
  await core.close();
}, 120_000);
