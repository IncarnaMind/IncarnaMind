/**
 * The scenes of the README recording, in the order of the story: one person's Monday on one
 * task. Each drives the built app through the Note's own conversation and the User's own AI,
 * leaving the model's waiting out of the film.
 */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { markShownFor, noteCheck, openDocumentAt, panelOf, pointAndClick, pressHelp } from "../app";
import {
  askNoteOwnAi,
  ensureReplyOpen,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { say } from "./call";
import type { Film, Hand } from "./film";
import { SCENE_TABLE } from "./sceneTable";
import type { DemoScript } from "./script";
import { clearAside, command, dismissNotice, openMind, snap } from "./steps";
import type { Feature } from "./stills";
import type { Workspace } from "./workspace";

const repository = resolve(__dirname, "../..");

/** Where the pointer waits at the start of a scene: over nothing, so no card opens under it. */
const PARK = { x: 640, y: 600 };

export interface Take {
  window: Page;
  hand: Hand;
  film: Film;
  script: DemoScript;
  app: ElectronApplication;
  output: string;
  workspace: Workspace;
  /** Folder holding scripted stand-in scenarios (`scenario.json` / `check.json`), when scripted. */
  scenarioDir?: string;
  /** The samples of each of the call's lines, when speaking synthetic audio instead of the fake transcriber. */
  call: { samples: number[][]; voices: { them: string; me: string } };
  /** Keeps the crop of this feature picture, for the take to write once it ends. */
  still(
    name: Feature,
    targets: Locator | readonly Locator[],
    frame?: "bottom" | "top" | { anchor: "top"; topAt: Locator },
  ): Promise<void>;
}

export interface Scene {
  name: string;
  run(take: Take): Promise<void>;
  /** What the scene's picture shows, its caption and whether the film keeps its frames (see ./sceneTable). */
  still: Feature | null;
  caption: keyof DemoScript["captions"] | null;
  film: boolean;
}

const bridgeOf = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

const highlighted = (window: Page) =>
  window.getByTestId("viewer").locator("[data-quote-highlight]").first();

/** Check truth rules for the paper's draft sentences when running on the scripted stand-in. */
export function paperCheckTruth(script: DemoScript) {
  const zh = script.language === "zh-CN";
  return [
    {
      match: script.wrong.draft,
      verdict: "contradicted",
      sourceQuote: zh ? "38.6%" : "Group gross margin was 38.6%",
      explanation: zh
        ? "第三季度业绩公告写的是集团毛利率 38.6%，不是 36.8%。"
        : "Q3 2026 results report group gross margin of 38.6%, not 36.8%.",
      change: { replace: script.wrong.draft, with: script.wrong.document },
    },
    {
      match: "38.6%",
      verdict: "supported",
      sourceQuote: zh ? "38.6%" : "Group gross margin was 38.6%",
    },
    {
      match: zh ? "12.84" : "1,284",
      verdict: "supported",
      sourceQuote: zh ? "12.84" : "1,284 million",
    },
    {
      match: zh ? "11.90" : "1,190",
      verdict: "supported",
      sourceQuote: zh ? "11.90" : "1,190 million",
    },
    {
      match: "18.6%",
      verdict: "supported",
      sourceQuote: zh ? "9,600" : "Underlying EBITDA was £96 million",
      working: {
        inputs: [
          {
            name: "ebitda_2026",
            value: 96,
            sourceQuote: zh ? "9,600" : "Underlying EBITDA was £96 million",
          },
          {
            name: "ebitda_2025",
            value: 118,
            sourceQuote: zh ? "1.18" : "against £118 million a year earlier",
          },
        ],
        expression: "(ebitda_2025 - ebitda_2026) / ebitda_2025 * 100",
        figure: "18.6",
      },
    },
    {
      match: zh ? "维持现有授信额度" : "Hold the facility at its current limit",
      verdict: "own view",
    },
    {
      match: zh ? "供授信委员会审阅的草稿" : "Draft for the credit committee",
      verdict: "nothing to check",
    },
    {
      match: "3.5",
      verdict: "supported",
      sourceQuote: zh ? "3.5" : "3.5:1",
    },
    {
      match: "3.1",
      verdict: "supported",
      sourceQuote: zh ? "3.1" : "Net debt to EBITDA was 3.1 times",
    },
    {
      match: "32.1%",
      verdict: "supported",
      sourceQuote: zh ? "32.1%" : "Online gross margin fell to 32.1%",
    },
    ...(zh
      ? [
          { match: "6,277,915", verdict: "supported", sourceQuote: "北区" },
          { match: "7,282,374", verdict: "supported", sourceQuote: "南区" },
          { match: "8,286,842", verdict: "supported", sourceQuote: "东区" },
          { match: "9,291,303", verdict: "supported", sourceQuote: "西区" },
        ]
      : [
          { match: "6,277,915", verdict: "supported", sourceQuote: "North" },
          { match: "7,282,374", verdict: "supported", sourceQuote: "South" },
          { match: "8,286,842", verdict: "supported", sourceQuote: "East" },
          { match: "9,291,303", verdict: "supported", sourceQuote: "West" },
        ]),
  ];
}

/** Scene 0: the film opens on the payoff, a wrong figure caught, with its card open. */
async function hook({ window, hand, script }: Take): Promise<void> {
  const mark = window.locator('[data-testid="claim-mark"][data-check="contradicted"]');
  const box = await mark.boundingBox();
  if (!box) throw new Error("The wrong figure has no mark.");
  const card = window.getByTestId("claim-card");
  await hand.cut(
    async () => {
      await mark.click();
      await expect(card).toContainText(script.wrong.document);
      await expect(card).toContainText(script.words.contradicted);
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  await hand.hold(400);
  const sentence = window
    .getByTestId("mind-editor")
    .locator("p", { hasText: script.wrong.draft })
    .first();
  await hand.zoomOn([sentence, card], 1.5);
  await hand.hold(1350);
  await hand.zoomOut();
}

/** The Question is asked in the Note's own conversation; a Citation opens its page with the quote lit up. */
async function ask(take: Take): Promise<void> {
  const { window, hand, film, script, scenarioDir, workspace } = take;
  await hand.cut(async () => {
    const tabs = window.getByTestId("library-tab");
    while ((await tabs.count()) > 0)
      await tabs.first().locator("..").getByTestId("tab-close").click();
    await clearAside(window);
    await openMind(window, script.paper.title);
    if (scenarioDir) {
      const zh = script.language === "zh-CN";
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "reply",
        entries: [
          {
            docId: workspace.q3Id,
            quoteMatch: "32.1%",
            text: zh
              ? "第三季度线上毛利率由上年同期的 37.5% 降至 32.1%，主要受配送成本上升和免运费门槛下调影响 {{H}}。"
              : "Online gross margin fell to 32.1% from 37.5% a year earlier as delivery costs rose {{H}}.",
          },
        ],
      });
    }
  }, PARK);
  await hand.hold(300);
  await hand.cut(() => askNoteOwnAi(window, script.question, { openReply: true }));
  const reply = window.getByTestId("note-column-reply").last();
  await expect(reply).toBeVisible();
  const said = await reply.innerText();
  expect(said).not.toContain("**");
  expect(said).not.toMatch(script.words.failed);
  film.mark("answer");
  hand.caption(script.captions.click);
  film.mark("click");

  const citations = reply.getByTestId("citation");
  await expect(citations.first()).toBeVisible({ timeout: 30_000 });
  await hand.hold(300);
  const cards = window.getByTestId("citation-card");
  let picked = -1;
  for (let index = 0; index < (await citations.count()); index++) {
    await citations.nth(index).getByTestId("citation-chip").click();
    const card = cards.last();
    await expect(card).toBeVisible();
    if ((await card.innerText()).includes("32.1")) {
      picked = index;
      break;
    }
    await window.keyboard.press("Escape");
  }
  if (picked < 0) throw new Error("The Answer has no Citation to the online margin.");
  await expect(highlighted(window)).toBeVisible({ timeout: 60_000 });
  await hand.hold(300);
  await take.still("ask", cards.last());
}

/** The reply from the Note's own conversation goes into the paper as grey AI text with its Undo line. */
async function addToNote(take: Take): Promise<void> {
  const { window, hand, script } = take;
  const hold = script.language === "zh-CN" ? 3500 : 3600;
  const editor = window.getByTestId("mind-editor");
  await hand.cut(async () => {
    await clearAside(window);
    await openMind(window, script.paper.title);
    await ensureReplyOpen(window);
  }, PARK);
  const reply = window.getByTestId("note-column-reply").last();
  const putInNote = reply.getByTestId("note-column-put-in-note");
  await expect(putInNote).toBeVisible();
  await hand.hold(400);
  await hand.click(putInNote);
  await expect(editor).toContainText("32.1%", { timeout: 30_000 });
  const applied = window.getByTestId("applied-line");
  await expect(applied).toBeVisible({ timeout: 30_000 });
  await expect(applied.getByTestId("applied-undo")).toBeVisible();
  await hand.cut(async () => {
    const box = await editor.boundingBox();
    if (box) await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await window.mouse.wheel(0, 6000);
  });
  await hand.hold(hold);
  const generated = editor.locator(".generated-text").last();
  await take.still("write", [generated, applied]);
}

/** Workbook analysis via the Note's own conversation: cited table in the paper, bar chart with source card. */
async function analyse(take: Take): Promise<void> {
  const { window, hand, script, scenarioDir, workspace } = take;
  const editor = window.getByTestId("mind-editor");
  await hand.cut(async () => {
    await clearAside(window);
    await openMind(window, script.paper.title);
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 240_000 });
    if (scenarioDir) {
      const zh = script.language === "zh-CN";
      const rows = zh
        ? [
            { region: "北区", sales: "6,277,915" },
            { region: "南区", sales: "7,282,374" },
            { region: "东区", sales: "8,286,842" },
            { region: "西区", sales: "9,291,303" },
          ]
        : [
            { region: "North", sales: "6,277,915" },
            { region: "South", sales: "7,282,374" },
            { region: "East", sales: "8,286,842" },
            { region: "West", sales: "9,291,303" },
          ];
      const header = zh
        ? "| 地区 | 2026 年销售额（英镑） |\n| --- | --- |\n"
        : "| Region | 2026 sales (£) |\n| --- | --- |\n";
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "note",
        join: "inline",
        entries: rows.map((row, index) => ({
          docId: workspace.workbookId,
          quoteMatch: row.region,
          text: `${index === 0 ? header : ""}| ${row.region} | ${row.sales} {{H}} |${index === rows.length - 1 ? "" : "\n"}`,
        })),
      });
    }
  }, PARK);
  await hand.hold(200);
  await hand.cut(() => askNoteOwnAi(window, script.chartRequest));

  // Turn the cited table into a bar chart; each bar keeps its source cell.
  const table = editor.locator("table").last();
  await expect(table).toBeVisible({ timeout: 60_000 });
  const firstRegion = script.language === "zh-CN" ? "北区" : "North";
  const cell = table.locator("td", { hasText: firstRegion }).first();
  await pointAndClick(window, cell);
  await pointAndClick(window, cell, { button: "right" });
  const chartItem = window.getByTestId("block-actions").getByTestId("chart.fromTable");
  await expect(chartItem).toBeVisible();
  await pointAndClick(window, chartItem);

  const chart = editor.getByTestId("chart").last();
  await hand.cut(async () => {
    await expect(chart).toBeVisible({ timeout: 60_000 });
    await chart.scrollIntoViewIfNeeded();
    await snap(window, "chart");
  });
  await hand.hold(600);
  const point = chart.getByTestId("chart-point").first();
  await point.hover();
  const card = window.getByTestId("chart-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await hand.hold(350);
  await take.still("analyse", card);
  await hand.hold(350);
}

/** Compare the three banks' term sheets in one cited table via the Note's own conversation. */
async function compare(take: Take): Promise<void> {
  const { window, hand, script, scenarioDir, workspace } = take;
  await hand.cut(async () => {
    await window.keyboard.press("Escape");
    await openMind(window, script.options.title);
    if (scenarioDir) {
      const zh = script.language === "zh-CN";
      const header = zh
        ? "| 银行 | 利差 | 期限 | 杠杆率约定 |\n| --- | --- | --- | --- |\n"
        : "| Bank | Margin | Tenor | Leverage covenant |\n| --- | --- | --- | --- |\n";
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "note",
        join: "inline",
        entries: [
          {
            docId: workspace.termSheetIds.callaway,
            quoteMatch: "1.95%",
            text: `${header}| Callaway Bank | 1.95% {{H}} | `,
          },
          {
            docId: workspace.termSheetIds.callaway,
            quoteMatch: zh ? "5 年" : "5 years",
            text: zh ? "5 年 {{H}} | " : "5 years {{H}} | ",
          },
          {
            docId: workspace.termSheetIds.callaway,
            quoteMatch: "3.00",
            text: zh ? "3.00 倍 {{H}} |\n" : "3.00:1 {{H}} |\n",
          },
          {
            docId: workspace.termSheetIds.brackwater,
            quoteMatch: "2.35%",
            text: "| Brackwater Bank | 2.35% {{H}} | ",
          },
          {
            docId: workspace.termSheetIds.brackwater,
            quoteMatch: zh ? "4 年" : "4 years",
            text: zh ? "4 年 {{H}} | " : "4 years {{H}} | ",
          },
          {
            docId: workspace.termSheetIds.brackwater,
            quoteMatch: "3.25",
            text: zh ? "3.25 倍 {{H}} |\n" : "3.25:1 {{H}} |\n",
          },
          {
            docId: workspace.termSheetIds.aldermoor,
            quoteMatch: "2.10%",
            text: "| Aldermoor Bank | 2.10% {{H}} | ",
          },
          {
            docId: workspace.termSheetIds.aldermoor,
            quoteMatch: zh ? "5 年" : "5 years",
            text: zh ? "5 年 {{H}} | " : "5 years {{H}} | ",
          },
          {
            docId: workspace.termSheetIds.aldermoor,
            quoteMatch: "3.50",
            text: zh ? "3.50 倍 {{H}} |" : "3.50:1 {{H}} |",
          },
        ],
      });
    }
  }, PARK);
  await hand.hold(200);
  const prompt =
    script.language === "zh-CN"
      ? `用表格对比三家银行条款清单的${script.compareQuestions.join("、")}，每个单元格都加引用。`
      : `Compare the three banks' term sheets in one cited table covering ${script.compareQuestions.join(", ")}.`;
  await hand.cut(() => askNoteOwnAi(window, prompt));

  const table = window.getByTestId("mind-editor").locator("table").last();
  await expect(table).toBeVisible({ timeout: 60_000 });
  await expect(table.getByTestId("citation").first()).toBeVisible();
  await hand.hold(400);
  await hand.click(table.getByTestId("citation-chip").first());
  await expect(highlighted(window)).toBeVisible({ timeout: 60_000 });
  await hand.hold(500);
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("citation-card")).toHaveCount(0);
  await hand.place(PARK.x, PARK.y);
  await hand.hold(200);
  await take.still("compare", table);

  // Close the refinancing options tab so the export scene's strip stays focused on the paper.
  await hand.cut(async () => {
    await clearAside(window);
    const tab = window.getByTestId("mind-tab").filter({ hasText: script.options.title }).first();
    if ((await tab.count()) > 0) {
      await tab.click();
      await window.keyboard.press("ControlOrMeta+w");
    }
  });
}

/** The meeting the window records: its Mind, kind and how many lines its transcript has. */
async function meetingNow(
  window: Page,
): Promise<{ id: string; mindId: string; template: string | null } | null> {
  return window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [meeting] = await bridge.listMeetings();
    if (!meeting) return null;
    return {
      id: meeting.id,
      mindId: meeting.mindId,
      template: meeting.helpTemplate,
    };
  });
}

const meetingTab = (window: Page, mindId: string) =>
  window.locator(`[data-testid="mind-tab"][data-mind-id="${mindId}"]`);

/** The talk so far, said in order when using synthetic audio capture. */
async function speak(take: Take, from: number, to: number): Promise<void> {
  if (take.call.samples.length === 0) return;
  const { script, app } = take;
  for (let index = from; index < to; index++) {
    const line = script.call.lines[index];
    const samples = take.call.samples[index];
    if (!line || !samples) throw new Error(`The call has no line ${index}.`);
    await say(app, line.side === "me" ? "microphone" : "system", samples);
  }
}

/** An expert interview: the floating call-help panel suggests a follow-up and missed guide topics, then notes fill after Stop. */
async function call(take: Take): Promise<void> {
  const { window, hand, script, app, workspace, scenarioDir } = take;
  await hand.cut(async () => {
    await clearAside(window);
    await openMind(window, script.paper.title);
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 240_000 });
    // Remove any leftover scenario.json so the meeting fill runs through the default meeting-fill handler.
    if (scenarioDir) await writeOwnAiScenario(scenarioDir, { mode: "meeting-fill" });
    await command(window, hand, script.words.typed.record, script.words.recordCommand);
    const start = window.getByTestId("first-recording-start");
    if (await start.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await hand.click(start);
    }
    await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording", {
      timeout: 30_000,
    });
  }, PARK);
  await hand.hold(250);
  const sheet = window.getByTestId("meeting-sheet");

  const meeting = await hand.cut(async () => {
    const started = await meetingNow(window);
    if (!started) throw new Error("The call did not start.");
    // File the meeting Note in the credit review Folder so the User's own AI reads the guide and transcript.
    await window.evaluate(
      async ({ mindId, folderId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.moveToFolder({ mindIds: [mindId], folderId });
      },
      { mindId: started.mindId, folderId: workspace.creditFolderId },
    );
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type(script.words.templateCommand);
    await expect(
      window.getByTestId("palette-item").filter({ hasText: script.words.templateCommand }).first(),
    ).toBeVisible();
    await window.keyboard.press("Enter");
    await expect.poll(async () => (await meetingNow(window))?.template).toBe("interview");
    await window.getByTestId("mind-editor").click();
    await window.keyboard.type(script.callNote);
    return started;
  });

  // Live transcript arrives beside the Note.
  await hand.cut(async () => {
    await speak(take, 0, 3);
    await window.getByTestId("meeting-foot-transcript").click();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("meeting-sheet-beside")).toBeEnabled({ timeout: 120_000 });
  });
  await hand.click(sheet.getByTestId("meeting-sheet-beside"));
  await expect(window.getByTestId("transcript-line").first()).toBeVisible({ timeout: 120_000 });
  await hand.cut(async () => {
    const lines = window.getByTestId("transcript-line");
    await expect
      .poll(async () => (await lines.allInnerTexts()).join(" "), { timeout: 120_000 })
      .toMatch(script.words.heard);
  });
  await hand.hold(500);

  // Floating call-help panel powered by the User's own AI: follow-up question, then not covered yet.
  await meetingTab(window, meeting.mindId).click();
  const panel = await panelOf(app);
  const followUp = await pressHelp(panel, script.words.followUp);
  await expect(followUp.getByTestId("help-option").first()).toBeVisible({ timeout: 60_000 });
  await hand.hold(400);

  await hand.cut(async () => {
    await speak(take, 3, 5);
  });
  hand.caption(script.captions.notCovered);
  const notCovered = await pressHelp(panel, script.words.notCovered);
  await expect(notCovered.getByTestId("help-option").first()).toBeVisible({ timeout: 60_000 });
  await hand.hold(300);
  await take.still("meet", window.getByTestId("mind-editor"));

  await hand.cut(async () => {
    await speak(take, 5, 7);
  });

  // Stop the call, then press Write notes so the User's own AI fills cited notes from the transcript.
  await hand.click(window.getByTestId("meeting-foot-stop"));
  const writeNotes = window.getByTestId("meeting-write-notes");
  await expect(writeNotes).toBeVisible({ timeout: 120_000 });
  await hand.click(writeNotes);
  await hand.cut(async () => {
    await expect(window.getByTestId("note-ask-undo")).toBeVisible({ timeout: 120_000 });
    await expect(window.getByTestId("mind-editor").getByTestId("citation").first()).toBeVisible({
      timeout: 60_000,
    });
  });
  hand.caption(script.captions.callNotes);
  await hand.hold(650);
}

/** After Stop: the notes the call filled in, and one citation opening its transcript line. */
async function notes(take: Take): Promise<void> {
  const { window, hand, script } = take;
  const hold = script.language === "zh-CN" ? 800 : 900;
  const editor = window.getByTestId("mind-editor");
  await hand.cut(async () => {
    await expect(editor.getByTestId("citation").first()).toBeVisible({ timeout: 60_000 });
    await window.keyboard.press("Escape");
  });
  await hand.hold(150);
  const citation = editor.getByTestId("citation").last();
  await hand.click(citation);
  await expect(window.getByTestId("citation-card")).toBeVisible();
  await hand.hold(250);
  await hand.click(window.getByTestId("citation-open"));
  await expect(window.getByTestId("transcript-line").first()).toBeVisible({ timeout: 60_000 });
  await hand.hold(350);
  const quoted = highlighted(window);
  const line =
    (await quoted.count()) > 0 ? quoted.first() : window.getByTestId("transcript-line").first();
  await hand.hold(300);
  await hand.zoomOn(line, 1.5);
  await hand.hold(hold);
  await hand.zoomOut();
}

/**
 * Check this Note: the wrong figure's card opens the page it contradicts, the fix turns the mark
 * green, and a calculated figure's card shows its formula and cited inputs.
 */
async function check(take: Take): Promise<void> {
  const { window, hand, film, script, scenarioDir } = take;
  const editor = window.getByTestId("mind-editor");
  await hand.cut(async () => {
    await clearAside(window);
    await openMind(window, script.paper.title);
    if (scenarioDir) {
      await writeOwnAiCheckConfig(scenarioDir, { truth: paperCheckTruth(script) });
    }
    const box = await editor.boundingBox();
    if (box) await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await window.mouse.wheel(0, -6000);
  }, PARK);
  await hand.hold(200);
  await command(window, hand, script.words.typed.check, script.words.checkCommand);
  const ask = window.getByTestId("mind-check-check");
  const stop = window.getByTestId("note-check-stop");
  await hand.cut(async () => {
    const shown = await ask
      .waitFor({ state: "visible", timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
    if (shown) await ask.click();
  });
  await hand.cut(() =>
    expect(window.getByTestId("claim-mark").first()).toBeAttached({ timeout: 180_000 }),
  );
  if (!film.isDryRun) {
    const counted = film.kept;
    film.speed(2);
    while ((await stop.count()) > 0 && film.kept - counted < 1.6) {
      await hand.hold(100);
    }
    film.speed(1);
  }
  await hand.cut(async () => {
    await expect(stop).toHaveCount(0, { timeout: 240_000 });
    await window.keyboard.press("Escape");
  });
  const wrong = window.locator('[data-testid="claim-mark"][data-check="contradicted"]');
  await expect(wrong).toHaveCount(1);
  const sentence = editor.locator("p", { hasText: script.wrong.draft }).first();
  const box = await sentence.boundingBox();
  if (!box) throw new Error("The wrong figure's sentence isn't showing.");
  film.mark("wrong");
  await hand.click(wrong);
  const card = window.getByTestId("claim-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText(script.words.contradicted);
  await hand.hold(200);
  await take.still(
    "check",
    [
      card.getByTestId("claim-badge"),
      card.getByTestId("claim-quote"),
      card.getByTestId("claim-source"),
    ],
    "bottom",
  );
  await hand.click(
    card
      .getByTestId("claim-open-quote")
      .or(card.getByTestId("claim-open-place"))
      .or(card.getByTestId("claim-open"))
      .first(),
  );
  await expect(highlighted(window)).toBeVisible({ timeout: 60_000 });
  await hand.hold(800);

  // Back to the memo, to fix the wrong figure in place.
  await hand.cut(async () => {
    await window.keyboard.press("ControlOrMeta+w");
    await openMind(window, script.paper.title);
    await editor.locator("p", { hasText: script.wrong.draft }).first().scrollIntoViewIfNeeded();
  });
  const figure = await figureBounds(window, script.wrong.draft);
  hand.caption(script.captions.fixed);
  await hand.glide(figure.x, figure.y);
  await window.mouse.move(figure.left, figure.y);
  await window.mouse.down();
  await window.mouse.move(figure.right, figure.y, { steps: 6 });
  await window.mouse.up();
  await hand.hold(150);
  await hand.type(script.wrong.document, 80);
  await expect(editor).toContainText(script.wrong.document);
  await expect(editor).not.toContainText(script.wrong.draft);
  await hand.hold(200);

  await hand.cut(async () => {
    await command(window, hand, script.words.typed.check, script.words.checkCommand);
    const againAsk = window.getByTestId("mind-check-check");
    const shown = await againAsk
      .waitFor({ state: "visible", timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
    if (shown) await againAsk.click();
    await expect(wrong).toHaveCount(0, { timeout: 120_000 });
    await expect(stop).toHaveCount(0, { timeout: 240_000 });
    await expect(window.getByTestId("claim-mark").first()).toBeAttached();
    await window.keyboard.press("Escape");
  });
  await expect(wrong).toHaveCount(0);
  await expect(
    window.locator('[data-testid="claim-mark"][data-check="needs-recheck"]'),
  ).toHaveCount(0);
  await expect(window.locator('[data-testid="claim-mark"][data-check="checking"]')).toHaveCount(0);
  await hand.hold(900);
  film.mark("fixed");

  // Settle any remaining items that need a look, as the analyst does.
  const checkState = noteCheck(window);
  const settle = async (): Promise<boolean> => {
    for (const state of ["unsupported", "contradicted"] as const) {
      const mark = window.locator(`[data-testid="claim-mark"][data-check="${state}"]`).first();
      if ((await mark.count()) === 0) continue;
      await hand.click(mark);
      const keep = window.getByTestId("claim-keep");
      if (!(await keep.isVisible().catch(() => false))) continue;
      await hand.click(keep);
      return true;
    }
    const citation = window.locator('[data-testid="citation"][data-check="not-found"]').first();
    if ((await citation.count()) > 0) {
      await hand.click(citation);
      const remove = window.getByTestId("citation-remove");
      if (!(await remove.isVisible().catch(() => false))) return false;
      await hand.click(remove);
      return true;
    }
    return false;
  };
  for (let round = 0; round < 2; round++) {
    if ((await checkState.getAttribute("data-state")) !== "look") break;
    if (!(await settle())) break;
    await hand.cut(() =>
      expect
        .poll(async () => checkState.getAttribute("data-state"), { timeout: 30_000 })
        .not.toBe("look")
        .catch(() => undefined),
    );
  }

  // The calculated figure: its card shows the formula and cited inputs.
  hand.caption(script.captions.working);
  const derived = script.paper.blocks[6]?.text.slice(0, 12) ?? "";
  await hand.cut(async () => {
    const paragraph = editor.locator("p", { hasText: derived }).first();
    await paragraph.scrollIntoViewIfNeeded();
    const pBox = await paragraph.boundingBox();
    if (!pBox) throw new Error("The calculated figure's sentence isn't showing.");
    const claimCard = window.getByTestId("claim-card");
    const marks = window.getByTestId("claim-mark");
    for (let index = 0; index < (await marks.count()); index++) {
      const mark = marks.nth(index);
      const at = await mark.boundingBox();
      if (
        !at ||
        at.y + at.height / 2 < pBox.y - 4 ||
        at.y + at.height / 2 > pBox.y + pBox.height + 4
      ) {
        continue;
      }
      await markShownFor(window, mark);
      await mark.click();
      const worked = claimCard
        .getByTestId("claim-worked-out")
        .or(claimCard.getByTestId("claim-working"))
        .first();
      if (await worked.isVisible().catch(() => false)) return;
      await window.keyboard.press("Escape");
    }
    throw new Error("The calculated figure's card is not beside its sentence.");
  });
  const working = window.getByTestId("claim-card");
  await expect(
    working.getByTestId("claim-worked-out").or(working.getByTestId("claim-working")).first(),
  ).toBeVisible();
  await hand.hold(200);
  await hand.zoomOn(working, 1.5);
  await hand.hold(800);
  await hand.zoomOut();
}

/** The horizontal bounds and middle of a text in the Mind, in the window's pixels. */
async function figureBounds(
  window: Page,
  text: string,
): Promise<{ left: number; right: number; x: number; y: number }> {
  const at = await window.evaluate((needle) => {
    const root = document.querySelector('[data-testid="mind-editor"]');
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const start = node.data.indexOf(needle);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + needle.length);
      const box = range.getBoundingClientRect();
      return {
        left: box.left + 1,
        right: box.right - 1,
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      };
    }
    return null;
  }, text);
  if (!at) throw new Error(`The Mind has no “${text}”.`);
  return at;
}

/** Export to Word, the Saved line, and the file's footnotes in the viewer. */
async function exportToWord(take: Take): Promise<void> {
  const { window, hand, script } = take;
  const hold = script.language === "zh-CN" ? 1650 : 1750;
  await hand.cut(async () => {
    await clearAside(window);
    await openMind(window, script.paper.title);
  }, PARK);
  await hand.hold(200);
  await hand.click(window.getByTestId("export-mind"));
  const menu = window.getByTestId("export-menu");
  await expect(menu).toBeVisible();
  if ((await menu.getByTestId("export-as-docx").count()) === 0) {
    await hand.click(menu.getByTestId("export-more"));
  }
  await hand.hold(200);
  await take.still("export", window.getByTestId("export-as-docx"));
  await hand.click(window.getByTestId("export-as-docx"));
  const done = window.getByTestId("export-result").getByTestId("export-done");
  await expect(done).toContainText(script.words.saved, { timeout: 60_000 });
  await hand.hold(300);

  await hand.cut(async () => {
    const path = (await done.getAttribute("title")) ?? "";
    const documentId = await (await bridgeOf(window)).evaluate(async (bridge, file) => {
      const [added] = (await bridge.addDocuments([file], {})).documents;
      return added?.id ?? "";
    }, path);
    await window.waitForFunction(
      async (id) =>
        (
          await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments()
        ).some((each) => each.id === id && each.status === "ready"),
      documentId,
      { timeout: 60_000 },
    );
    const open = window.getByTestId("mind-tab");
    while ((await open.count()) > 0) {
      await open.first().click();
      await window.keyboard.press("ControlOrMeta+w");
    }
    await openDocumentAt(window, { documentId });
    await expect(window.getByTestId("viewer")).toBeVisible();
    await dismissNotice(window);
    await expect(window.getByTestId("viewer-docx")).toHaveAttribute("data-rendered", "yes");
  });
  await hand.hold(100);
  const pane = window.getByTestId("viewer-docx");
  const footnote = pane.getByText(script.words.footnote).last();
  await hand.cut(async () => {
    const at = await pane.boundingBox();
    if (at) await hand.place(at.x + at.width / 2, at.y + at.height / 2);
    const [paneBox, noteBox] = await Promise.all([pane.boundingBox(), footnote.boundingBox()]);
    let remaining =
      (noteBox?.y ?? 0) +
      (noteBox?.height ?? 0) +
      30 -
      ((paneBox?.y ?? 0) + (paneBox?.height ?? 0));
    while (remaining > 0) {
      const step = Math.min(120, remaining);
      await window.mouse.wheel(0, step);
      remaining -= step;
      await hand.hold(40);
    }
  });
  await hand.hold(hold);
}

/** The end card's words, from the README's own, and the app's icon. */
export async function endCardContent(
  script: DemoScript,
): Promise<{ icon: string; lines: string[] }> {
  const readme = await readFile(join(repository, script.readme), "utf8");
  const headline = readme.match(/<p align="center"><b>([^<]+)<\/b><\/p>/)?.[1];
  if (!headline) throw new Error("The README has no first line for the end card.");
  const icon = await readFile(join(repository, "build/icon/svg/mac-light.svg"));
  return {
    icon: `data:image/svg+xml;base64,${icon.toString("base64")}`,
    lines: [headline, ...script.endCard.lines],
  };
}

/** The end card: a still. */
async function endCard({ hand, script }: Take): Promise<void> {
  const card = await endCardContent(script);
  await hand.cut(() => hand.endCard(card));
  await hand.hold(2350);
}

/** What each scene runs: a name in ./sceneTable without a run here is a scene the take cannot film. */
const RUN: Readonly<Record<string, (take: Take) => Promise<void>>> = {
  hook,
  ask,
  "add to note": addToNote,
  analyse,
  check,
  compare,
  export: exportToWord,
  call,
  notes,
  "end card": endCard,
};

/** The scenes in the table's order, each with the film and picture the table gives it. */
export const SCENES: Scene[] = SCENE_TABLE.map((row) => {
  const run = RUN[row.scene];
  if (!run) throw new Error(`The scene table names “${row.scene}”, which has no run.`);
  return { name: row.scene, run, still: row.still, caption: row.caption, film: row.film };
});
