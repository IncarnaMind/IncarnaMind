import { existsSync, readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";

const SPRING = "Spring tides come at new moon and at full moon.";
const TARGET = "Harbours publish the times of high water every 12 months.";

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(ownBin);
  await removeDataFolder(scenarioDir);
});

test("checking one sentence on a 30-sentence Note sends only that 1 sentence to the AI and leaves the other 29 untouched (#4265)", async () => {
  test.setTimeout(180_000);
  await writeFile(
    join(sources, "Tides.pdf"),
    buildPdf([{ lines: ["Harbour times", SPRING, TARGET] }]),
  );
  const claude = await installOwnAiDriverShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1600, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);

    // 30 sentences: sentence 0 is marked not-checked (too-many), sentences 1..29 are unchecked.
    const paragraphs = Array.from({ length: 30 }, (_, index) => {
      const text =
        index === 0
          ? TARGET
          : `Harbour entry number ${index} records tidal height ${index + 10} metres.`;
      return {
        type: "paragraph",
        attrs: { id: `p-${index}` },
        content: [
          {
            type: "text",
            text,
            ...(index === 0 && {
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "past-0",
                    request: "write-1",
                    action: "check-against-documents",
                    state: "not-checked",
                    reason: "too-many",
                    text,
                    scope: { folderId: null, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: "2026-10-18T09:00:00.000Z",
                  },
                },
              ],
            }),
          },
        ],
      };
    });
    await window.getByTestId("mind-editor").evaluate((dom, content) => {
      (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
    }, paragraphs);

    const logFile = join(scenarioDir, "single-sentence-30.jsonl");
    const holdFile = join(scenarioDir, "hold-30");
    const readyFile = join(scenarioDir, "ready-30");
    await writeFile(holdFile, "hold");
    await writeOwnAiCheckConfig(scenarioDir, { logFile, holdFile, readyFile });

    const marks = window.getByTestId("claim-mark");
    await expect(marks).toHaveCount(1);
    await pointAndClick(window, marks.first());
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await pointAndClick(window, card.getByTestId("claim-check-now"));

    await expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true);
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-check", "checking");
    await rm(holdFile, { force: true });

    await expect(marks.first()).toHaveAttribute("data-check", "supported", { timeout: 30_000 });
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-check", "supported");
    // Only that 1 sentence was marked; none of the other 29 got a mark.
    await expect(marks).toHaveCount(1);
    const logged = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { count: number; texts: string[] });
    expect(logged).toEqual([{ round: 0, count: 1, texts: [TARGET] }]);
  } finally {
    await app.close();
  }
});

test("while a whole-Note own-AI check is running, pressing Check on one sentence does not start a second request (#4265)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "Tides.pdf"), buildPdf([{ lines: ["Harbour times", SPRING] }]));
  const claude = await installOwnAiDriverShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1600, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);

    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [{ type: "text", text: SPRING }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-2" },
          content: [
            {
              type: "text",
              text: "Penguins nest on the harbour cliffs.",
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "past-1",
                    request: "write-1",
                    action: "check-against-documents",
                    state: "not-checked",
                    reason: "too-many",
                    text: "Penguins nest on the harbour cliffs.",
                    scope: { folderId: null, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: "2026-10-18T09:00:00.000Z",
                  },
                },
              ],
            },
          ],
        },
      ],
    );

    const holdFile = join(scenarioDir, "hold-whole");
    const readyFile = join(scenarioDir, "ready-whole");
    await writeFile(holdFile, "hold");
    await writeOwnAiCheckConfig(scenarioDir, { holdFile, readyFile });

    // Start the whole-Note check and wait until the AI is actively running.
    await window.getByTestId("mind-tab").first().click({ button: "right" });
    await pointAndClick(window, window.getByRole("menuitem", { name: "Check", exact: true }));
    await expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true);
    await expect(window.getByTestId("note-check-stop")).toBeVisible();

    // Open past-1's card while the whole-Note check is running: Check now does not start a second check.
    const pastMark = window.locator('[data-testid="claim-mark"][data-claim="past-1"]');
    await pointAndClick(window, pastMark);
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await pointAndClick(window, card.getByTestId("claim-check-now"));
    // past-1 is NOT turned into a separate single-sentence checking run; Stop stays the whole-Note check's.
    await expect(pastMark).toHaveAttribute("data-check", "not-checked");
    await expect(window.getByTestId("note-check-stop")).toBeVisible();

    await rm(holdFile, { force: true });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
    await expect(window.getByTestId("claim-mark")).toHaveCount(2, { timeout: 30_000 });
  } finally {
    await app.close();
  }
});

test("with no AI connected, pressing Check on one sentence opens the check card asking to Connect your AI (#4265)", async () => {
  test.setTimeout(120_000);
  await writeFile(join(sources, "Tides.pdf"), buildPdf([{ lines: ["Harbour times", SPRING] }]));
  const { app, window } = await launchApp(dataDir);
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1600, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);

    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        {
          type: "paragraph",
          attrs: { id: "p-no-ai" },
          content: [
            {
              type: "text",
              text: "Penguins nest on the harbour cliffs.",
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "past-no-ai",
                    request: "write-1",
                    action: "check-against-documents",
                    state: "not-checked",
                    reason: "too-many",
                    text: "Penguins nest on the harbour cliffs.",
                    scope: { folderId: null, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: "2026-10-18T09:00:00.000Z",
                  },
                },
              ],
            },
          ],
        },
      ],
    );

    const mark = window.getByTestId("claim-mark").first();
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await pointAndClick(window, card.getByTestId("claim-check-now"));

    // Shows the line asking to connect an AI, never does nothing, and leaves the mark unchanged.
    const checkCardEl = window.getByTestId("check-card");
    await expect(checkCardEl).toBeVisible();
    await expect(checkCardEl.getByTestId("checks-connect-ai")).toBeVisible();
    await expect(mark).toHaveAttribute("data-claim", "past-no-ai");
    await expect(mark).toHaveAttribute("data-check", "not-checked");
  } finally {
    await app.close();
  }
});

// protects=when a one-sentence sealed run fails (StrayRunError on a tool of its own), the card stays open with a plain failure line and offers Check again, which lands the verdict; fails_when=the card closes silently, reverts without explanation, or cannot retry
test("a failed one-sentence run (StrayRunError) keeps the card open with a plain failure line and Check again (#4265)", async () => {
  await writeFile(join(sources, "Tides.pdf"), buildPdf([{ lines: ["Tides", SPRING] }]));
  const claude = await installOwnAiDriverShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1600, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);

    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        {
          type: "paragraph",
          attrs: { id: "p-stray" },
          content: [
            {
              type: "text",
              text: SPRING,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "past-stray",
                    request: "write-1",
                    action: "check-against-documents",
                    state: "not-checked",
                    reason: "too-many",
                    text: SPRING,
                    scope: { folderId: null, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: "2026-10-18T09:00:00.000Z",
                  },
                },
              ],
            },
          ],
        },
      ],
    );

    // First run triggers a real StrayRunError ("a call to a tool of its own") after check_mind_yourself.
    await writeOwnAiCheckConfig(scenarioDir, { mode: "stray-tool" });

    const mark = window.getByTestId("claim-mark").first();
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await pointAndClick(window, card.getByTestId("claim-check-now"));

    // Card stays open with the plain failure line and Check again button (never reverts silently).
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText("couldn’t be completed", { timeout: 15_000 });
    await expect(card.getByTestId("claim-check-again")).toBeVisible();
    await expect(mark).toHaveAttribute("data-check", "not-checked");

    // Clearing the fault and pressing Check again lands Supported on that sentence.
    await writeOwnAiCheckConfig(scenarioDir, { mode: "normal" });
    await pointAndClick(window, card.getByTestId("claim-check-again"));
    await expect(mark).toHaveAttribute("data-check", "supported", { timeout: 20_000 });
  } finally {
    await app.close();
  }
});
