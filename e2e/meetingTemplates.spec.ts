import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { createElement } from "../src/core/answers/blocks";
import {
  type AgentLaunch,
  ALL_SHARED_ID,
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  PICTURE_NODE,
} from "../src/core/api";
import {
  acceptPlainTextKeys,
  clickEndOf,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  film,
  firstTranscriptLine,
  forceQuit,
  launchApp,
  motionSettled,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
  transcriptSaved,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  OWN_AI_DRIVER_PATH,
} from "./ownAiStandIn";

const COPY = {
  en: {
    first: "Customer priorities",
    second: "Open commitments",
    ownLine: "Keep my live note intact.",
    width: 1440,
  },
  "zh-CN": {
    first: "客户重点",
    second: "未完承诺",
    ownLine: "保留我现场写下的这句笔记。",
    width: 900,
  },
} as const;

/**
 * The lines the stopped meeting's saved Transcript holds, each of which the stand-in cites once.
 * How many depends on how long the meeting recorded: a line a side for each two seconds of sound.
 */
async function linesHeard(window: Page): Promise<number> {
  await transcriptSaved(window);
  const lines = await (await coreOf(window)).evaluate(
    async (core) => (await core.listMeetings())[0]?.transcript?.lines ?? 0,
  );
  expect(lines).toBeGreaterThanOrEqual(2);
  return lines;
}

async function shot(window: Page, name: string): Promise<void> {
  const directory = process.env.INCARNAMIND_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(directory, `${name}.png`) });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a Meeting template leaves the live Note blank and a saved Note refills with one Undo and Redo (${language})`, async () => {
    const dir = await createDataFolder();
    const binDir = await createDataFolder();
    const shim = await installOwnAiDriverShim(binDir);
    const { app, window } = await launchApp(dir, { ownAi: shim });
    const words = COPY[language];
    try {
      await setWindowSize(app, window, words.width, 850);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      const bridge = await coreOf(window);
      const ids = await bridge.evaluate(async (core, titles) => {
        const first = await core.createSkill({
          name: "fixture-first",
          description: "A fixture Meeting template.",
          steps: `## Sections\n\n- ${titles.first}`,
          meetingTemplate: true,
        });
        const second = await core.createSkill({
          name: "fixture-second",
          description: "A different fixture Meeting template.",
          steps: `## Sections\n\n- ${titles.second}`,
          meetingTemplate: true,
        });
        if (!first.ok || !second.ok) throw new Error("Couldn't create the fixture templates.");
        return [first.skill.id, second.skill.id];
      }, words);
      await film(window, async () => {
        await recordMeeting(window);
        // While it records, the template is one of the Transcript sheet's ⋯ rows (#3762).
        const sheet = await openMeetingSheet(window);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
        const first = window.getByTestId("meeting-writeup-fixture-first");
        await expect(first).toBeVisible();
        await expect(window.getByTestId("meeting-writeup-default")).toHaveAttribute(
          "aria-checked",
          "true",
        );
        // Fill in again is for a saved Note only.
        await expect(window.getByTestId("meeting-writeup-again")).toHaveCount(0);
        await shot(window, `meeting-template-live-${language}`);
        await pointAndClick(window, first);
        await expect(first).toBeHidden();
        const selected = () =>
          bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId);
        await expect.poll(selected).toBe(ids[0]);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
        await expect(sheet).toBeHidden();

        const editor = window.getByTestId("mind-editor");
        await expect(editor.locator("h2")).toHaveCount(0);
        await editor.click();
        await window.keyboard.type(words.ownLine);
        await expect(editor).toContainText(words.ownLine);
        await firstTranscriptLine(window);
        await stopMeeting(window);
        const writeNotes = window.getByTestId("meeting-write-notes");
        await expect(writeNotes).toBeVisible({ timeout: 30_000 });
        await pointAndClick(window, writeNotes);
        await expect(editor.locator("h2")).toHaveText([words.first], { timeout: 30_000 });
        await expect(editor).toContainText(words.ownLine);
        const heard = await linesHeard(window);
        await expect(editor.locator("li")).toHaveCount(heard);
        await expect.poll(selected).toBe(ids[0]);
        await shot(window, `meeting-template-saved-${language}`);

        await editor.locator(":scope > p[data-id]", { hasText: words.ownLine }).click();
        await window.keyboard.press("End");
        await window.keyboard.press("Enter");
        await window.keyboard.type("/fixture-second");
        const option = window.getByTestId("slash-item-meeting-template-fixture-second");
        await expect(option).toBeVisible();
        await option.click();
        await expect(editor.locator("h2")).toHaveText([words.second], { timeout: 30_000 });
        await expect(editor).toContainText(words.ownLine);
        await expect(editor.locator("li")).toHaveCount(heard);
        await expect.poll(selected).toBe(ids[1]);
        await editor.focus();
        await window.keyboard.press("ControlOrMeta+z");
        await expect(editor.locator("h2")).toHaveText([words.first], { timeout: 15_000 });
        await expect(editor).toContainText(words.ownLine);
        await expect.poll(selected).toBe(ids[0]);
        await window.keyboard.press("ControlOrMeta+Shift+z");
        await expect(editor.locator("h2")).toHaveText([words.second], { timeout: 15_000 });
        await expect(editor).toContainText(words.ownLine);
        await expect.poll(selected).toBe(ids[1]);

        // Choosing another template from the Transcript sheet ⋯ menu and Fill in again both run cleanly.
        const savedSheet = await openMeetingSheet(window);
        await pointAndClick(window, savedSheet.getByTestId("meeting-sheet-more"));
        await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-first"));
        await expect(savedSheet).toBeHidden();
        await expect(editor.locator("h2")).toHaveText([words.first], { timeout: 30_000 });
        await expect(editor).toContainText(words.ownLine);
        await expect.poll(selected).toBe(ids[0]);

        const againSheet = await openMeetingSheet(window);
        await pointAndClick(window, againSheet.getByTestId("meeting-sheet-more"));
        await pointAndClick(window, window.getByTestId("meeting-writeup-again"));
        await expect(againSheet).toBeHidden();
        await expect(editor.locator("h2")).toHaveText([words.first], { timeout: 30_000 });
        await expect(editor).toContainText(words.ownLine);
      });
    } finally {
      await app.close();
      await removeDataFolder(dir);
      await removeDataFolder(binDir);
    }
  });
}

for (const { language, heading, problemPattern } of [
  { language: "en" as const, heading: "Key outcomes", problemPattern: /connect your AI/i },
  { language: "zh-CN" as const, heading: "关键结论", problemPattern: /连接你的 AI/ },
]) {
  test(`picking a template with no AI connected keeps the choice, clears the problem line on connect, and uses the template on Try again (${language})`, async () => {
    const dir = await createDataFolder();
    const binDir = await createDataFolder();
    const shim = await installOwnAiDriverShim(binDir);
    const { app, window } = await launchApp(dir, { ownAi: shim });
    try {
      await setWindowSize(app, window, 1280, 850);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await assertNoBuiltInChatModel(window);
      await acceptPlainTextKeys(window);
      const bridge = await coreOf(window);
      const templateId = await bridge.evaluate(async (core, section) => {
        const created = await core.createSkill({
          name: "fixture-plain",
          description: "A fixture Meeting template.",
          steps: `## Sections\n\n- ${section}`,
          meetingTemplate: true,
        });
        if (!created.ok) throw new Error("Couldn't create fixture-plain template.");
        return created.skill.id;
      }, heading);
      await recordMeeting(window);
      await firstTranscriptLine(window);
      await stopMeeting(window);
      const sheet = await openMeetingSheet(window);
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
      await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-plain"));
      await expect(sheet).toBeHidden();
      await expect(window.getByTestId("meeting-template-problem")).toBeVisible({ timeout: 15_000 });
      await expect(window.getByTestId("meeting-template-problem")).toContainText(problemPattern);
      // Choice must be kept on the meeting rather than silently dropped.
      expect(
        await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId),
      ).toBe(templateId);

      // Connecting the User's own AI must clear the stale problem line immediately, BEFORE pressing Try again (#4319).
      await connectOwnAiStandIn(window);
      await expect(window.getByTestId("meeting-template-problem")).toHaveCount(0, {
        timeout: 15_000,
      });

      // Pressing Try again writes the notes using the chosen template (not the default template).
      const tryAgain = window.getByTestId("meeting-fill-again");
      await expect(tryAgain).toBeVisible({ timeout: 15_000 });
      await pointAndClick(window, tryAgain);
      const editor = window.getByTestId("mind-editor");
      await expect(editor.locator("h2")).toHaveText([heading], { timeout: 30_000 });
      await expect(editor.locator("li")).toHaveCount(await linesHeard(window));
      await expect
        .poll(() =>
          bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId),
        )
        .toBe(templateId);
    } finally {
      await app.close();
      await removeDataFolder(dir);
      await removeDataFolder(binDir);
    }
  });

  test(`link-only AI carries the chosen template into the handed-over request and tells the User when a template falls back to the default shape (${language})`, async () => {
    const dir = await createDataFolder();
    const { app, window } = await launchApp(dir);
    const requestRead = async (launch: AgentLaunch): Promise<string> => {
      const agent = new Client({ name: "test-agent", version: "1.0.0" });
      await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
      try {
        const read = await agent.callTool({ name: "read_request", arguments: {} });
        return (read.structuredContent as { request?: string } | undefined)?.request ?? "";
      } finally {
        await agent.close();
      }
    };
    try {
      await setWindowSize(app, window, 1280, 850);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await assertNoBuiltInChatModel(window);
      await acceptPlainTextKeys(window);
      const bridge = await coreOf(window);
      const { templateId, launch } = await bridge.evaluate(
        async (core, { section, allId }) => {
          await core.setAgentsEnabled(true);
          const { launch } = await core.connectAgent({
            name: "Desktop AI",
            client: "other",
            folderIds: [allId],
            propose: true,
          });
          const created = await core.createSkill({
            name: "fixture-link",
            description: "Template for link-only AI.",
            steps: `## Sections\n\n- ${section}`,
            meetingTemplate: true,
          });
          if (!created.ok) throw new Error("Couldn't create fixture-link template.");
          return { templateId: created.skill.id, launch };
        },
        { section: heading, allId: ALL_SHARED_ID },
      );

      await recordMeeting(window);
      await firstTranscriptLine(window);
      await stopMeeting(window);

      // 1. Choosing fixture-link through the Transcript sheet carries the template into read_request.
      const sheet = await openMeetingSheet(window);
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
      await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-link"));
      await expect(sheet).toBeHidden();
      await expect(window.getByTestId("copied-line")).toContainText(
        language === "en"
          ? /Copied\. Paste it into Desktop AI\./
          : /已复制，粘贴到\s*Desktop AI\s*中即可。/,
        { timeout: 15_000 },
      );
      const handedRequest = await requestRead(launch);
      expect(handedRequest).toContain(
        language === "en" ? "The User chose a meeting template." : "用户选择了会议模板。",
      );
      expect(handedRequest).toContain(heading);

      // 2. If the chosen template is disabled before Write notes runs, the UI says in one line that notes will use the default shape.
      await recordMeeting(window);
      const liveSheet = await openMeetingSheet(window);
      await pointAndClick(window, liveSheet.getByTestId("meeting-sheet-more"));
      await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-link"));
      await pointAndClick(window, liveSheet.getByTestId("meeting-sheet-hide"));
      await expect(liveSheet).toBeHidden();
      await firstTranscriptLine(window);
      await stopMeeting(window);
      await bridge.evaluate(
        async (core, { id }) => {
          await core.setSkillEnabled(id, false);
        },
        { id: templateId },
      );
      const writeNotes = window.getByTestId("meeting-write-notes");
      await expect(writeNotes).toBeVisible({ timeout: 30_000 });
      await pointAndClick(window, writeNotes);
      await expect(window.getByTestId("copied-line")).toContainText(
        language === "en"
          ? /The chosen template couldn’t be used, so the notes will use the default shape\./
          : /无法使用所选模板，笔记将按默认格式整理。/,
        { timeout: 15_000 },
      );
      const fallbackRequest = await requestRead(launch);
      expect(fallbackRequest).not.toContain(
        language === "en" ? "The User chose a meeting template." : "用户选择了会议模板。",
      );
      expect(fallbackRequest).not.toContain(heading);
    } finally {
      await app.close();
      await removeDataFolder(dir);
    }
  });
}

const PNG_1X1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";

async function installShimWithEnv(binDir: string, env: Record<string, string>): Promise<string> {
  if (process.platform === "win32") {
    const shim = join(binDir, "claude.cmd");
    const sets = Object.entries(env)
      .map(([k, v]) => `set "${k}=${v}"`)
      .join("\r\n");
    await writeFile(
      shim,
      `@echo off\r\n${sets}\r\n"${process.execPath}" "${OWN_AI_DRIVER_PATH}" %*\r\n`,
    );
    return shim;
  }
  const shim = join(binDir, "claude");
  const sq = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  const exports = Object.entries(env)
    .map(([k, v]) => `export ${k}=${sq(v)}`)
    .join("\n");
  await writeFile(
    shim,
    `#!/bin/sh\n${exports}\nexec ${sq(process.execPath)} ${sq(OWN_AI_DRIVER_PATH)} "$@"\n`,
  );
  await chmod(shim, 0o755);
  return shim;
}

function buildFiveUserBlocksUpdate(baseState: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, baseState);
    const before = Y.encodeStateVector(doc);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    doc.transact(() => {
      blocks.insert(blocks.length, [
        createElement({
          type: "table",
          attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
                      content: [{ type: "text", text: "Topic" }],
                    },
                  ],
                },
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
                      content: [{ type: "text", text: "Owner" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
                      content: [{ type: "text", text: "Rotterdam table cell" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
                      content: [{ type: "text", text: "Legal" }],
                    },
                  ],
                },
              ],
            },
          ],
        }),
        createElement({
          type: PICTURE_NODE,
          attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), src: PNG_1X1, alt: "Layout sketch" },
        }),
        createElement({
          type: "codeBlock",
          attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
          content: [{ type: "text", text: "const keepThisCode = true;" }],
        }),
        createElement({
          type: "paragraph",
          attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
          content: [{ type: "text", text: "🚀" }],
        }),
        createElement({
          type: "paragraph",
          attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
          content: [{ type: "text", text: "???" }],
        }),
      ]);
    });
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

test("first Write notes and all three refill ways keep User table, picture, code block, emoji, punctuation, and Document chip even when the AI first tries to remove picture and code block (#4270)", async () => {
  const dir = await createDataFolder();
  const binDir = await createDataFolder();
  const scenarioDir = await createDataFolder();
  const shim = await installShimWithEnv(binDir, {
    INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir,
    EVAL_MEETING_TEMPLATES_FAULT: "drop-then-correct",
  });
  const { app, window } = await launchApp(dir, { ownAi: shim });
  try {
    await setWindowSize(app, window, 1440, 850);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    const bridge = await coreOf(window);
    await bridge.evaluate(async (core) => {
      const first = await core.createSkill({
        name: "fixture-first",
        description: "First fixture template.",
        steps: "## Sections\n\n- Customer priorities",
        meetingTemplate: true,
      });
      const second = await core.createSkill({
        name: "fixture-second",
        description: "Second fixture template.",
        steps: "## Sections\n\n- Open commitments",
        meetingTemplate: true,
      });
      if (!first.ok || !second.ok) throw new Error("Couldn't create fixture templates.");
    });

    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    const mindId = await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.mindId);
    if (!mindId) throw new Error("Expected meeting mindId");
    const stateArr = await bridge.evaluate(async (core, id) => {
      const [snap] = await core.readMindContents([id]);
      if (!snap) throw new Error("Expected meeting Mind snapshot.");
      return [...snap.state];
    }, mindId);
    const update = buildFiveUserBlocksUpdate(Uint8Array.from(stateArr));
    await bridge.evaluate(
      async (core, { id, bytes }) => {
        await core.applyMindUpdate(id, Uint8Array.from(bytes));
      },
      { id: mindId, bytes: [...update] },
    );

    const readRefusals = async (): Promise<string[]> => {
      try {
        const raw = await readFile(join(scenarioDir, "propose-refusals.jsonl"), "utf8");
        return raw
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => (JSON.parse(line) as { text: string }).text);
      } catch {
        return [];
      }
    };

    const editor = window.getByTestId("mind-editor");
    const assertAllFiveKept = async (expectedItems: number) => {
      await expect(editor).toContainText("Rotterdam table cell");
      await expect(editor.locator('img[alt="Layout sketch"]')).toHaveCount(1);
      await expect(editor.locator("pre")).toContainText("const keepThisCode = true;");
      await expect(editor).toContainText("🚀");
      await expect(editor).toContainText("???");
      await expect(editor.locator("li")).toHaveCount(expectedItems);
    };

    // 1. First Write notes over existing User blocks: stand-in first tries removing picture + code block, guard refuses with its line, retry lands.
    await pointAndClick(window, window.getByTestId("meeting-write-notes"));
    await expect(editor.locator("h2")).toHaveText(["Meeting notes"], { timeout: 30_000 });
    const heard = await linesHeard(window);
    await assertAllFiveKept(heard);
    const afterFirstRefusals = await readRefusals();
    expect(afterFirstRefusals.length).toBeGreaterThanOrEqual(1);
    expect(afterFirstRefusals.at(-1)).toMatch(
      /Nothing was written: ¶\d+, ¶\d+ aren’t part of the earlier meeting notes \(they are the User’s, or another request wrote them\) and can’t be removed or replaced when writing meeting notes\./,
    );

    // Insert a Document chip inside the first AI-written bullet via "@" so the sheet menu refill must keep it.
    await pointAndClick(window, editor.locator("ul li p").first());
    await window.keyboard.press("End");
    await window.keyboard.type(" @");
    await expect(window.getByTestId("scope-picker")).toBeVisible();
    await window.keyboard.press("Enter");
    await expect(editor.getByTestId("document-chip")).toHaveCount(1);

    // 2. Sheet menu refill keeps all 5 User blocks AND the User's Document chip inside the AI bullet,
    // so that bullet stays beside the new one per line.
    const sheet = await openMeetingSheet(window);
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
    await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-first"));
    await expect(editor.locator("h2")).toHaveText(["Customer priorities"], { timeout: 30_000 });
    await assertAllFiveKept(heard + 1);
    await expect(editor.getByTestId("document-chip")).toHaveCount(1);

    // 3. Slash menu refill.
    await clickEndOf(window, editor.locator(":scope > p[data-id], :scope > ul li p").last());
    await window.keyboard.press("Enter");
    await window.keyboard.press("Enter");
    await window.keyboard.type("/fixture-second");
    await pointAndClick(window, window.getByTestId("slash-item-meeting-template-fixture-second"));
    await expect(editor.locator("h2")).toHaveText(["Open commitments"], { timeout: 30_000 });
    await assertAllFiveKept(heard + 1);
    await expect(editor.getByTestId("document-chip")).toHaveCount(1);

    // 4. Fill in again (heading is already "Open commitments", so wait for its refusal+retry to land).
    const againSheet = await openMeetingSheet(window);
    await pointAndClick(window, againSheet.getByTestId("meeting-sheet-more"));
    await pointAndClick(window, window.getByTestId("meeting-writeup-again"));
    await expect.poll(async () => (await readRefusals()).length, { timeout: 30_000 }).toBe(4);
    await expect(editor.locator("h2")).toHaveText(["Open commitments"], { timeout: 30_000 });
    await assertAllFiveKept(heard + 1);
    await expect(editor.getByTestId("document-chip")).toHaveCount(1);

    const allRefusals = await readRefusals();
    expect(allRefusals).toHaveLength(4);
    for (const msg of allRefusals) {
      expect(msg).toMatch(
        /Nothing was written: ¶\d+, ¶\d+ aren’t part of the earlier meeting notes \(they are the User’s, or another request wrote them\) and can’t be removed or replaced when writing meeting notes\./,
      );
    }
  } finally {
    await app.close();
    await removeDataFolder(dir);
    await removeDataFolder(binDir);
    await removeDataFolder(scenarioDir);
  }
});

async function interruptedRefill(ending: "quit" | "kill" | "update"): Promise<void> {
  test.setTimeout(120_000);
  const dir = await createDataFolder();
  const binDir = await createDataFolder();
  const scenarioDir = await createDataFolder();
  const shim = await installShimWithEnv(binDir, {
    INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir,
  });
  let secondId = "";
  let mindId = "";
  const firstRun = await launchApp(dir, {
    ownAi: shim,
    ...(ending === "update" && { update: { version: "9.9.0", installable: true } }),
  });
  try {
    const { app, window } = firstRun;
    await setWindowSize(app, window, 1440, 850);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    const bridge = await coreOf(window);
    secondId = await bridge.evaluate(async (core) => {
      const created = await core.createSkill({
        name: "fixture-second",
        description: "Second fixture template.",
        steps: "## Sections\n\n- Open commitments",
        meetingTemplate: true,
      });
      if (!created.ok) throw new Error("Couldn't create fixture-second.");
      return created.skill.id;
    });
    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    mindId = (await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.mindId)) ?? "";
    await pointAndClick(window, window.getByTestId("meeting-write-notes"));
    const editor = window.getByTestId("mind-editor");
    await expect(editor.locator("h2")).toHaveText(["Meeting notes"], { timeout: 30_000 });
    if (ending === "update") await expect(window.getByTestId("update-card")).toBeVisible();

    // Gate the refill before its first word, then quit.
    await writeFile(
      join(scenarioDir, "scenario.json"),
      JSON.stringify({ key: "quit-refill", mode: "gate-before-first-word", lang: "en" }),
    );
    await writeFile(join(scenarioDir, "step.quit-refill"), "0");
    const sheet = await openMeetingSheet(window);
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
    await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-second"));
    await expect
      .poll(
        async () => {
          try {
            return (await readFile(join(scenarioDir, "stage.quit-refill"), "utf8")).trim();
          } catch {
            return "";
          }
        },
        { timeout: 15_000 },
      )
      .toBe("before-first-word");
    if (ending === "kill") {
      const driverPid = Number(
        (await readFile(join(scenarioDir, "pid.quit-refill"), "utf8")).trim(),
      );
      if (!Number.isSafeInteger(driverPid) || driverPid <= 1)
        throw new Error("Invalid driver PID.");
      const closed = forceQuit(app);
      process.kill(driverPid, "SIGKILL");
      await closed;
    } else if (ending === "update") {
      await expect(window.getByTestId("update-card")).toHaveCount(0);
    }
    if (ending !== "kill") await app.close();
  } catch (error) {
    await firstRun.app.close().catch(() => undefined);
    throw error;
  }

  // Clear the gate scenario and reopen on the same data folder.
  await writeFile(
    join(scenarioDir, "scenario.json"),
    JSON.stringify({ key: "normal", mode: "meeting-fill" }),
  );
  const reopened = await launchApp(dir, { ownAi: shim });
  try {
    const { app, window } = reopened;
    await setWindowSize(app, window, 1440, 850);
    await dismissChatSetup(window);
    const bridge = await coreOf(window);
    await window.evaluate((id) => {
      const link = document.querySelector<HTMLElement>(`[data-mind-id="${id}"]`);
      link?.click();
    }, mindId);
    const editor = window.getByTestId("mind-editor");
    await expect(editor.locator("h2")).toHaveText(["Meeting notes"], { timeout: 15_000 });
    // Control must still show Default (the template on the page), NOT fixture-second.
    expect(
      await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId),
    ).toBeUndefined();
    // Standing "asked and not run" line with Ask again must show.
    await expect(window.getByTestId("note-ask-problem")).toContainText(
      "IncarnaMind closed before this request finished.",
      { timeout: 15_000 },
    );
    const askAgain = window.getByTestId("note-ask-try-again");
    await expect(askAgain).toHaveText("Ask again");

    // Pressing Ask again finishes the interrupted fixture-second refill and updates the control.
    await pointAndClick(window, askAgain);
    await expect(editor.locator("h2")).toHaveText(["Open commitments"], { timeout: 30_000 });
    await expect
      .poll(() =>
        bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId),
      )
      .toBe(secondId);
  } finally {
    await reopened.app.close();
    await removeDataFolder(dir);
    await removeDataFolder(binDir);
    await removeDataFolder(scenarioDir);
  }
}

for (const ending of ["quit", "kill", "update"] as const) {
  const interruption = ending === "update" ? "quit with an update ready" : ending;
  test(`recovers ${interruption} while writing notes`, () => interruptedRefill(ending));
}

for (const { language, initialHeading, secondHeading } of [
  { language: "en" as const, initialHeading: "Meeting notes", secondHeading: "Open commitments" },
  { language: "zh-CN" as const, initialHeading: "会议笔记", secondHeading: "未完承诺" },
]) {
  test(`quit after AI proposed its rewrite, then Accept on reopen moves the template control (${language}) (#4319)`, async () => {
    const dir = await createDataFolder();
    const binDir = await createDataFolder();
    const scenarioDir = await createDataFolder();
    const shim = await installShimWithEnv(binDir, {
      INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir,
    });
    let secondId = "";
    let mindId = "";
    const firstRun = await launchApp(dir, { ownAi: shim });
    try {
      const { app, window } = firstRun;
      await setWindowSize(app, window, 1440, 850);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      const bridge = await coreOf(window);
      secondId = await bridge.evaluate(async (core, section) => {
        const created = await core.createSkill({
          name: "fixture-second",
          description: "Second fixture template.",
          steps: `## Sections\n\n- ${section}`,
          meetingTemplate: true,
        });
        if (!created.ok) throw new Error("Couldn't create fixture-second.");
        return created.skill.id;
      }, secondHeading);
      await recordMeeting(window);
      await firstTranscriptLine(window);
      await stopMeeting(window);
      mindId =
        (await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.mindId)) ?? "";
      await pointAndClick(window, window.getByTestId("meeting-write-notes"));
      const editor = window.getByTestId("mind-editor");
      await expect(editor.locator("h2")).toHaveText([initialHeading], { timeout: 30_000 });

      // Propose the fixture-second rewrite, then gate right after propose_changes and quit.
      await writeFile(
        join(scenarioDir, "scenario.json"),
        JSON.stringify({
          key: "quit-after-propose",
          mode: "meeting-fill",
          gateAfterPropose: true,
        }),
      );
      await writeFile(join(scenarioDir, "step.quit-after-propose"), "0");
      const sheet = await openMeetingSheet(window);
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
      await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-second"));
      await expect
        .poll(
          async () => {
            try {
              return (await readFile(join(scenarioDir, "stage.quit-after-propose"), "utf8")).trim();
            } catch {
              return "";
            }
          },
          { timeout: 30_000 },
        )
        .toBe("after-propose");
      await app.close();
    } catch (error) {
      await firstRun.app.close().catch(() => undefined);
      throw error;
    }

    // Reopen on the same data folder: pending card is left, control is still Default until Accept.
    await writeFile(
      join(scenarioDir, "scenario.json"),
      JSON.stringify({ key: "normal", mode: "meeting-fill" }),
    );
    const reopened = await launchApp(dir, { ownAi: shim });
    try {
      const { app, window } = reopened;
      await setWindowSize(app, window, 1440, 850);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const bridge = await coreOf(window);
      await window.evaluate((id) => {
        const link = document.querySelector<HTMLElement>(`[data-mind-id="${id}"]`);
        link?.click();
      }, mindId);

      // Control stays on Default while the proposed rewrite waits for Accept.
      expect(
        await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId),
      ).toBeUndefined();

      // Accept the pending review card left behind after the quit.
      const acceptButton = window
        .getByTestId("change-bar")
        .getByRole("button", { name: language === "en" ? "Accept" : "接受" });
      await expect(acceptButton).toBeVisible({ timeout: 15_000 });
      await pointAndClick(window, acceptButton);

      const editor = window.getByTestId("mind-editor");
      await expect(editor.locator("h2")).toHaveText([secondHeading], { timeout: 15_000 });
      await expect
        .poll(() =>
          bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId),
        )
        .toBe(secondId);
    } finally {
      await reopened.app.close();
      await removeDataFolder(dir);
      await removeDataFolder(binDir);
      await removeDataFolder(scenarioDir);
    }
  });

  test(`uncorrected refused rewrite shows Note line and rewrite step wording, and refill replaces AI codeBlock while keeping User codeBlock (${language}) (#4319)`, async () => {
    const dir = await createDataFolder();
    const binDir = await createDataFolder();
    const scenarioDir = await createDataFolder();
    const shim = await installShimWithEnv(binDir, {
      INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir,
    });
    const { app, window } = await launchApp(dir, { ownAi: shim });
    try {
      await setWindowSize(app, window, 1440, 850);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      const bridge = await coreOf(window);
      const secondId = await bridge.evaluate(async (core, section) => {
        const created = await core.createSkill({
          name: "fixture-second",
          description: "Second fixture template.",
          steps: `## Sections\n\n- ${section}`,
          meetingTemplate: true,
        });
        if (!created.ok) throw new Error("Couldn't create fixture-second.");
        return created.skill.id;
      }, secondHeading);

      // 1. Write initial notes including an AI-written code block.
      await writeFile(
        join(scenarioDir, "scenario.json"),
        JSON.stringify({ key: "initial", mode: "meeting-fill", includeAiCodeBlock: true }),
      );
      await recordMeeting(window);
      await firstTranscriptLine(window);
      await stopMeeting(window);
      const mindId =
        (await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.mindId)) ?? "";
      await pointAndClick(window, window.getByTestId("meeting-write-notes"));
      const editor = window.getByTestId("mind-editor");
      await expect(editor.locator("h2")).toHaveText([initialHeading], { timeout: 30_000 });
      await expect(editor.locator("pre")).toContainText("const aiSnippet = 1;");

      // Add a User-written code block beside the AI-written code block.
      const stateArr = await bridge.evaluate(async (core, id) => {
        const [snap] = await core.readMindContents([id]);
        if (!snap) throw new Error("Expected meeting Mind snapshot.");
        return [...snap.state];
      }, mindId);
      const userDoc = new Y.Doc();
      Y.applyUpdate(userDoc, Uint8Array.from(stateArr));
      const beforeVec = Y.encodeStateVector(userDoc);
      userDoc.transact(() => {
        userDoc.getXmlFragment(MIND_CONTENT_FIELD).push([
          createElement({
            type: "codeBlock",
            attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID(), language: "ts" },
            content: [{ type: "text", text: "const keepUserCode = 2;" }],
          }),
        ]);
      });
      const userUpdate = Y.encodeStateAsUpdate(userDoc, beforeVec);
      userDoc.destroy();
      await bridge.evaluate(
        async (core, { id, bytes }) => {
          await core.applyMindUpdate(id, Uint8Array.from(bytes));
        },
        { id: mindId, bytes: [...userUpdate] },
      );
      await expect(editor).toContainText("const keepUserCode = 2;");

      // 2. Refill with fault="drop-user": AI tries removing User block and never corrects itself.
      await writeFile(
        join(scenarioDir, "scenario.json"),
        JSON.stringify({ key: "refuse-only", mode: "meeting-fill", fault: "drop-user" }),
      );
      const sheet = await openMeetingSheet(window);
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
      await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-second"));
      await expect(sheet).toBeHidden();

      const problemLine = window.getByTestId("note-ask-problem");
      await expect(problemLine).toBeVisible({ timeout: 30_000 });
      await expect(problemLine).toContainText(
        language === "en"
          ? /tried to remove your additions, so they were kept and the notes weren’t rewritten\./
          : /试图删掉你在笔记中添加的内容，你的内容已保留，笔记未重写。/,
      );
      // Earlier notes and User code block remain untouched, control stays on Default.
      await expect(editor.locator("h2")).toHaveText([initialHeading]);
      await expect(editor).toContainText("const keepUserCode = 2;");
      expect(
        await bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId),
      ).toBeUndefined();

      // Open the conversation and expand steps to check the rewrite-specific step wording.
      const toggle = window.getByTestId("note-ask-handle-toggle");
      if (await toggle.isVisible().catch(() => false)) {
        await pointAndClick(window, toggle);
      }
      const stepsToggle = window.getByTestId("note-column-steps-toggle").last();
      await expect(stepsToggle).toBeVisible({ timeout: 15_000 });
      await pointAndClick(window, stepsToggle);
      await expect(window.getByTestId("note-conversation-body")).toContainText(
        language === "en"
          ? /The rewrite tried to remove your additions, so it was stopped to keep them\./
          : /这次重写试图删掉你添加的内容，已拦截以保留你的内容。/,
      );

      // 3. Switch back to normal refill and retry: AI codeBlock is replaced, User codeBlock stays.
      await writeFile(
        join(scenarioDir, "scenario.json"),
        JSON.stringify({ key: "refill-clean", mode: "meeting-fill" }),
      );
      const tryAgain = window.getByTestId("note-ask-try-again");
      if (await tryAgain.isVisible().catch(() => false)) {
        await pointAndClick(window, tryAgain);
      } else {
        const retrySheet = await openMeetingSheet(window);
        await pointAndClick(window, retrySheet.getByTestId("meeting-sheet-more"));
        await pointAndClick(window, window.getByTestId("meeting-writeup-fixture-second"));
      }
      await expect(editor.locator("h2")).toHaveText([secondHeading], { timeout: 30_000 });
      await expect(editor).not.toContainText("const aiSnippet = 1;");
      await expect(editor).toContainText("const keepUserCode = 2;");
      await expect
        .poll(() =>
          bridge.evaluate(async (core) => (await core.listMeetings())[0]?.writeupTemplateId),
        )
        .toBe(secondId);
    } finally {
      await app.close();
      await removeDataFolder(dir);
      await removeDataFolder(binDir);
      await removeDataFolder(scenarioDir);
    }
  });
}
