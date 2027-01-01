import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { ALL_SHARED_ID, type CoreBridge, type Document as CoreDocument } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  exportFromMenu,
  firstTranscriptLine,
  launchApp,
  newMind,
  panelOf,
  pointAndClick,
  pointAt,
  pressHelp,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setMeetingKeys,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  stopMeeting,
  useLocalChatModel,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  launchWithOwnAi,
  seedCitedNoteFromOutside,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/**
 * Citations and their sources (#4670):
 * - A PDF line-end hyphenated word shows as the whole sentence with the whole word in the Citation card (#905, #2739).
 * - Words in quotation marks lacking from the cited page show Quote not found and both texts side by side at 900px and 1600px in EN and zh-CN; the same page without mismatched quotes stays Found (#483).
 * - A cited Note turned into a report keeps its Citations in the reply, in the new Note, and in its Markdown export (#1800).
 * - A call-help reply keeping a Citation of another call's Transcript leaves it Not checked in the panel and explains why on its Citation card (#3005).
 */

const HARBOUR = buildPdf([
  {
    lines: [
      "Harbour committee",
      "The harbour committee will review the case for the exist-",
      "ence of tides near the pier. The long-",
      "term plan is to be settled.",
    ],
  },
]);

const SAFETY_REPORT = buildPdf([
  { lines: ["Site safety report", "This report covers the harbour sites."] },
  { lines: ["Incidents", "No lost-time incidents were recorded."] },
  { lines: ["Training", "Safety training: coverage reached 98% of site staff."] },
]);

const CHINESE_REPORT = buildPdf([{ chineseLines: ["安全培训，覆盖率达到98%。"] }]);

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

const QUOTED_CASES = {
  en: {
    file: "Safety report.pdf",
    docName: "Safety report",
    contents: SAFETY_REPORT,
    page: 3,
    sentence: "The report states “training coverage reached 98% of site staff”",
    quote: "Safety training: coverage reached 98% of site staff.",
    badge: "Quote not found on p. 3",
    answerLabel: "In the Answer",
    closestLabel: "Closest words on p. 3",
    answer: "“training coverage reached 98% of site staff”",
    missing: "training ",
    closest: "“Safety training: coverage reached 98% of site staff.”",
    matched: "coverage reached 98% of site staff",
    quotedWords: {
      answer: [
        { text: "training ", found: false },
        { text: "coverage reached 98% of site staff", found: true },
      ],
      closest: [
        { text: "Safety training: ", found: false },
        { text: "coverage reached 98% of site staff", found: true },
        { text: ".", found: false },
      ],
    },
  },
  "zh-CN": {
    file: "安全生产报告.pdf",
    docName: "安全生产报告",
    contents: CHINESE_REPORT,
    page: 1,
    sentence: "报告称“培训覆盖率达到98%”",
    quote: "安全培训，覆盖率达到98%。",
    badge: "未在第 1 页找到引文",
    answerLabel: "回答中",
    closestLabel: "第 1 页最接近的文字",
    answer: "“培训覆盖率达到98%”",
    missing: "培训",
    closest: "“安全培训，覆盖率达到98%。”",
    matched: "覆盖率达到98%",
    quotedWords: {
      answer: [
        { text: "培训", found: false },
        { text: "覆盖率达到98%", found: true },
      ],
      closest: [
        { text: "安全培训，", found: false },
        { text: "覆盖率达到98%", found: true },
        { text: "。", found: false },
      ],
    },
  },
} as const;

const CALLS = [
  {
    interface: "en" as const,
    buyer: ["Our data has to stay in Europe.", "Can we host it in Frankfurt?"],
    say: "What should I say?",
    notChecked: "Not checked",
    reason: "The quote is from another call, not this one.",
    search: "What should I say",
  },
  {
    interface: "zh-CN" as const,
    buyer: ["我们的数据必须留在欧洲。", "能放在法兰克福吗？"],
    say: "我该怎么说？",
    notChecked: "未核对",
    reason: "引文出自另一场会议，不是这一场。",
    search: "我该怎么说",
  },
];

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
let outputDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
  outputDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
  await removeDataFolder(outputDir);
});

async function insertQuotedCitation(
  window: Page,
  doc: Pick<CoreDocument, "id" | "name" | "contentHash">,
  wanted: (typeof QUOTED_CASES)["en"] | (typeof QUOTED_CASES)["zh-CN"],
): Promise<void> {
  const editor = window.getByTestId("mind-editor");
  await editor.evaluate(
    (dom, content) => {
      (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
    },
    [
      {
        type: "paragraph",
        content: [
          { type: "text", text: wanted.sentence },
          {
            type: "citation",
            attrs: {
              passageId: "passage-1",
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash,
              pageFrom: wanted.page,
              pageTo: wanted.page,
              location: { kind: "page", from: wanted.page, to: wanted.page },
              quote: wanted.quote,
              check: "not-found",
              checkReason: "quoted-words-not-on-pages",
              quotedWords: wanted.quotedWords,
            },
          },
        ],
      },
    ],
  );
}

test("a Citation's card shows a quote cut at a line-end hyphen in its whole sentence, the word whole, and the quote is still found", async () => {
  await writeFile(join(sources, "Harbour.pdf"), HARBOUR);
  const claude = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Harbour.pdf")]);
    const harbourId = await documentIdOf(window, "Harbour");
    await newMind(window);
    await window.getByTestId("mind-editor").click();

    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId: harbourId,
          quoteMatch: "harbour committee will review",
          text: "The committee will review the existence of tides {{H}}.",
        },
      ],
    });
    await askNoteOwnAi(window, "Does the committee review the existence of tides?");

    const editor = window.getByTestId("mind-editor");
    const citation = editor.getByTestId("citation").first();
    await expect(citation).toHaveAttribute("data-check", "found");
    await pointAt(window, citation.getByTestId("citation-chip"));
    const quote = window.getByTestId("citation-card").locator("blockquote");
    await expect(quote).toHaveText(
      "The harbour committee will review the case for the existence of tides near the pier.",
    );
    // Wrapped at any width, it has no scrollbar under it: which width leaves one depends on the font.
    const widthsWithBar = await quote.evaluate((element) => {
      if (!(element instanceof HTMLElement)) throw new Error("The quote isn't an element.");
      const full = element.clientWidth;
      const found: number[] = [];
      for (let width = full; width > full - 80; width--) {
        element.style.width = `${width}px`;
        if (element.offsetHeight > element.clientHeight) found.push(width);
      }
      element.style.removeProperty("width");
      return found;
    });
    expect(widthsWithBar).toEqual([]);
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  const wanted = QUOTED_CASES[language];
  for (const width of [900, 1600]) {
    test(`words in quotation marks that the page lacks show Quote not found, and the card sets both texts side by side, at ${width}px in ${language}`, async () => {
      await writeFile(join(sources, wanted.file), wanted.contents);
      const { app, window } = await launchApp(dataDir, { home: sources });
      try {
        await setWindowSize(app, window, width, 900);
        await dismissChatSetup(window);
        await assertNoBuiltInChatModel(window);
        await setLanguage(window, language);
        await addDocuments(window, [join(sources, wanted.file)]);
        await newMind(window);
        await window.getByTestId("mind-editor").click();

        const doc = await window.evaluate(async (name) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const found = (await core.listDocuments()).find((each) => each.name === name);
          return found ? { id: found.id, name: found.name, contentHash: found.contentHash } : null;
        }, wanted.docName);
        if (!doc) throw new Error(`Document ${wanted.docName} not found.`);

        // Core's own recheckCitation confirms the quoted words are not on the cited page.
        const rechecked = await window.evaluate(
          async ({ docInfo, item }) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return core.recheckCitation({
              documentId: docInfo.id,
              quote: item.quote,
              pageFrom: item.page,
              pageTo: item.page,
              contentHash: docInfo.contentHash,
              location: { kind: "page", from: item.page, to: item.page },
              quotedWords: {
                answer: [...item.quotedWords.answer],
                closest: [...item.quotedWords.closest],
              },
              mindId: null,
            });
          },
          { docInfo: doc, item: wanted },
        );
        expect("check" in rechecked).toBe(true);
        if ("check" in rechecked) {
          expect(rechecked.check).toBe("not-found");
          expect(rechecked.checkReason).toBe("quoted-words-not-on-pages");
        }

        await insertQuotedCitation(window, doc, wanted);
        const editor = window.getByTestId("mind-editor");
        const citation = editor.getByTestId("citation");
        await expect(citation).toHaveCount(1);
        await expect(citation).toHaveAttribute("data-check", "not-found");
        await expect(citation).toHaveAttribute("data-reason", "quoted-words-not-on-pages");

        await citation.getByTestId("citation-chip").click();
        const card = window.getByTestId("citation-card");
        await expect(card).toBeVisible();
        await expect(card.getByTestId("citation-badge")).toHaveText(wanted.badge);

        const inAnswer = card.getByTestId("citation-answer-words");
        const onPage = card.getByTestId("citation-closest-words");
        await expect(inAnswer).toContainText(wanted.answerLabel);
        await expect(inAnswer.locator("blockquote")).toHaveText(wanted.answer);
        await expect(inAnswer.locator(".citation-card-wash")).toHaveText(wanted.missing);
        await expect(onPage).toContainText(wanted.closestLabel);
        await expect(onPage.locator("blockquote")).toHaveText(wanted.closest);
        await expect(onPage.locator(".citation-card-match")).toHaveText(wanted.matched);
        await expect(card.getByTestId("citation-reason")).toBeVisible();

        const [cardBox, answerBox, pageBox] = await Promise.all([
          card.boundingBox(),
          inAnswer.boundingBox(),
          onPage.boundingBox(),
        ]);
        expect(cardBox && answerBox && pageBox).toBeTruthy();
        expect((answerBox?.y ?? 0) + (answerBox?.height ?? 0)).toBeLessThanOrEqual(
          (pageBox?.y ?? 0) + 1,
        );
        expect(cardBox?.x ?? -1).toBeGreaterThanOrEqual(0);
        expect((cardBox?.x ?? 0) + (cardBox?.width ?? 0)).toBeLessThanOrEqual(width);
        expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );
      } finally {
        await app.close();
      }
    });
  }
}

test("a quote the page has, asked without quotation marks, stays found", async () => {
  await writeFile(join(sources, QUOTED_CASES.en.file), QUOTED_CASES.en.contents);
  const claude = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, {
    home: sources,
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await addDocuments(window, [join(sources, QUOTED_CASES.en.file)]);
    const docId = await documentIdOf(window, QUOTED_CASES.en.docName);
    await newMind(window);
    await window.getByTestId("mind-editor").click();

    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId,
          quoteMatch: "coverage reached 98%",
          text: "Training coverage reached 98% of site staff {{H}}.",
        },
      ],
    });
    await askNoteOwnAi(window, "What does the report say about training coverage?");

    const editor = window.getByTestId("mind-editor");
    const citation = editor.getByTestId("citation");
    await expect(citation).toHaveCount(1);
    await expect(citation).toHaveAttribute("data-check", "found");
    await citation.getByTestId("citation-chip").click();
    const card = window.getByTestId("citation-card");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("citation-badge")).toHaveText("Quote found on p. 3");
    await expect(card.getByTestId("citation-answer-words")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("a cited Note turned into a report keeps its Citations in the new Note and in its Markdown export", async () => {
  test.setTimeout(120_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchWithOwnAi(dataDir);
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const tidesId = await documentIdOf(window, "Tides");
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    const mindId = await window.evaluate(async () => {
      const minds = await (
        globalThis as unknown as { incarnamind: CoreBridge }
      ).incarnamind.listMinds();
      return minds[0]?.id ?? "";
    });

    await seedCitedNoteFromOutside(window, mindId, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId: tidesId,
          quoteMatch: "Spring tides happen",
          text: "Spring tides occur at new moon and full moon {{H}}.",
        },
      ],
    });
    await expect(editor.getByTestId("citation").first()).toHaveAttribute("data-check", "found");

    // An outside desktop agent reads the cited Note (receiving [cite:…] tokens) and turns it
    // into a new report Note via create_mind, preserving its Citations (#1800).
    const outside = await window.evaluate(
      async ({ ids }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const { pairing, launch } = await core.connectAgent({
          name: "Outside Report Agent",
          folderIds: [...ids],
          propose: true,
        });
        return { pairingId: pairing.id, launch };
      },
      { ids: [ALL_SHARED_ID] },
    );
    const agent = new Client({ name: "e2e-outside-report", version: "1.0.0" });
    try {
      await agent.connect(new StdioClientTransport({ ...outside.launch, stderr: "pipe" }));
      const readRes = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as { structuredContent?: { markdown?: string } };
      const token = (readRes.structuredContent?.markdown ?? "").match(/\[cite:[^\]]+\]/)?.[0] ?? "";
      expect(token).toMatch(/^\[cite:/);
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Tides report",
          markdown: `# Tides Report\n\nSpring tides occur at new moon and full moon ${token}.`,
        },
      });
    } finally {
      await agent.close().catch(() => undefined);
      await window
        .evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await core.disconnectAgent(id);
        }, outside.pairingId)
        .catch(() => undefined);
    }

    // The new report Note created by the AI opens in its own tab and keeps its Citations.
    await expect(window.getByTestId("mind-tab")).toHaveCount(2);
    await pointAndClick(window, window.getByTestId("mind-tab").filter({ hasText: "Tides report" }));
    const reportEditor = window.locator('[data-testid="mind-editor"]:visible').first();
    await expect(reportEditor).toContainText("Tides Report");
    await expect(reportEditor.getByTestId("citation").first()).toHaveAttribute(
      "data-check",
      "found",
    );
    await expect(reportEditor).not.toContainText(/C\d|\[Tides|\[cite:/);

    await setOutputLocation(window, outputDir);
    await exportFromMenu(window, "markdown");
    await expect(window.getByTestId("export-done")).toBeVisible({ timeout: 30_000 });
    const [file] = (await readdir(outputDir)).filter((name) => name.endsWith(".md"));
    const markdown = await readFile(join(outputDir, file ?? ""), "utf8");
    expect(markdown).toMatch(/\[\^1\]/);
    expect(markdown).toMatch(/^\[\^1\]: .*Tides/m);
    expect(markdown).not.toMatch(/C\d|\[Tides|\[cite:/);
  } finally {
    await app.close();
  }
});

for (const call of CALLS) {
  test(`call help in ${call.interface}: a Citation of another call a press's reply keeps says why it isn't checked`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir, {
      fakeChat: true,
      transcriber: { theirLines: call.buyer },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await setLanguage(window, call.interface);
      await setMeetingKeys(window);
      // biome-ignore lint/correctness/useHookAtTopLevel: e2e helper whose name begins with "use".
      await useLocalChatModel(window, "fake-model-cites-the-note");
      const bridge = await window.evaluateHandle(
        () => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind,
      );

      // The earlier call, recorded and stopped.
      await recordMeeting(window);
      await firstTranscriptLine(window);
      await stopMeeting(window);
      await expect
        .poll(
          () =>
            bridge.evaluate(async (core) =>
              (await core.listMeetings()).some(
                (meeting) => meeting.status === "stopped" && meeting.transcript?.state === "saved",
              ),
            ),
          { timeout: 30_000 },
        )
        .toBe(true);

      // The live call, in a Note of its own that keeps a Citation of the earlier call's line.
      await recordMeeting(window);
      await firstTranscriptLine(window);
      await bridge.evaluate(async (core, line) => {
        const meetings = await core.listMeetings();
        const before = meetings.find((meeting) => meeting.status === "stopped");
        const live = meetings.find((meeting) => meeting.status === "recording");
        const transcript = before?.transcript?.documentId;
        if (!live || !transcript) throw new Error("No earlier call or live call.");
        const found = await core.findPassages({ text: line, mindId: null, scope: null });
        const passage = found.find((each) => each.documentId === transcript);
        if (!passage) throw new Error("The earlier call's line isn't found.");
        const citation = await core.citePassage({ passageId: passage.passageId, text: line });
        if (!citation) throw new Error("The earlier call's line can't be cited.");
        await core.addToNote({
          mindId: live.mindId,
          blocks: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: `${citation.quote} ` },
                { type: "citation", attrs: citation },
              ],
            },
          ],
          origin: null,
          model: null,
          generated: false,
          recordUse: false,
        });
      }, call.buyer[0] ?? "");

      // In the floating call-help panel, the quote from another call stays Not checked with no ✓.
      const panel = await panelOf(app);
      const reply = await pressHelp(panel, call.say);
      const quoteRow = reply.getByTestId("help-quote").first();
      await expect(quoteRow).toHaveAttribute("data-state", "not-checked", { timeout: 20_000 });
      await expect(quoteRow).toContainText(call.notChecked);
      await expect(quoteRow.getByTestId("help-quote-found")).toHaveCount(0);

      // Opening that call-help conversation in the read-only conversation sheet shows the Citation card
      // with the specific other-call reason, no Check again, and Open still available.
      await window.keyboard.press("ControlOrMeta+k");
      const search = window.getByTestId("palette-search");
      await expect(search).toBeFocused();
      await window.keyboard.type(call.search);
      const saidItem = window.getByTestId("palette").locator('[data-key^="said:"]').first();
      await expect(saidItem).toBeVisible({ timeout: 15_000 });
      await pointAndClick(window, saidItem);

      const sheet = window.getByTestId("old-conversation-sheet");
      await expect(sheet).toBeVisible();
      const chip = sheet.getByTestId("citation-chip").first();
      await expect(chip).toHaveAttribute("data-check", "not-checked");
      await pointAt(window, chip);
      const card = window.getByTestId("citation-card");
      await expect(card).toBeVisible();
      await expect(card.getByTestId("citation-reason")).toHaveText(call.reason);
      await expect(card.getByTestId("citation-check-again")).toHaveCount(0);
      await expect(card.getByTestId("citation-open")).toBeVisible();

      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await pointAndClick(window, sheet.getByTestId("old-conversation-close"));
      await expect(sheet).toBeHidden();
    } finally {
      await app.close();
    }
  });
}
