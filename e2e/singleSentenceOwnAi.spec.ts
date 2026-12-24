import { existsSync, readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { writeMindCheck } from "../src/shared/mindCheck";
import { writeOpinionSentences } from "../src/shared/opinions";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "./app";
import { startInstallerStandIn } from "./claudeInstaller";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installAcpDryRunShim,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiControl,
} from "./ownAiStandIn";

const SPRING = "Spring tides come at new moon and at full moon.";
const TARGET = "Harbours publish the times of high water every 12 months.";
const ALPINE = "Alpine glaciers retreat fastest during warm summers.";
const OPINION = "Coastal walks feel calmer at dusk.";

async function expectCardShowsAllContent(
  window: Page,
  card: Locator,
  children: readonly Locator[],
  checkingTopY?: number,
): Promise<void> {
  await motionSettled(window);
  const cardBox = await card.boundingBox();
  expect(cardBox, "Card must have a visible bounding box").not.toBeNull();
  if (!cardBox) return;
  expect(cardBox.height, "Card must grow beyond its 46px checking header height").toBeGreaterThan(
    70,
  );
  if (checkingTopY !== undefined) {
    expect(
      Math.abs(cardBox.y - checkingTopY),
      "Card top edge must stay steady",
    ).toBeLessThanOrEqual(6);
  }
  const clipped = await card.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(clipped, "Card must not clip its result content").toBeLessThanOrEqual(2);
  for (const child of children) {
    await expect(child).toBeVisible();
    const box = await child.boundingBox();
    expect(box, "Card child must have a visible bounding box").not.toBeNull();
    if (!box) continue;
    expect(box.y).toBeGreaterThanOrEqual(cardBox.y - 2);
    expect(box.y + box.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 2);
  }
}

async function applySettings(window: Page, update: number[]) {
  const mindId = await window.getByTestId("mind-pane").last().getAttribute("data-mind-id");
  if (!mindId) throw new Error("The test Note is not open.");
  const state = await window.evaluate(
    async (id) =>
      Array.from(
        (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.openMind(id))
          .state,
      ),
    mindId,
  );
  const current = new Y.Doc();
  Y.applyUpdate(current, new Uint8Array(state));
  const vector = Y.encodeStateVector(current);
  const patch = new Y.Doc();
  Y.applyUpdate(patch, new Uint8Array(update));
  current.transact(() => {
    for (const [key, value] of patch.getMap("settings")) current.getMap("settings").set(key, value);
  });
  const change = Array.from(Y.encodeStateAsUpdate(current, vector));
  await window.evaluate(
    async ({ id, update }) => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
        id,
        new Uint8Array(update),
      );
    },
    { id: mindId, update: change },
  );
}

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

test("checking one sentence on a 30-sentence Note sends only that 1 sentence to the AI, expands the card to full height, and leaves the other 29 untouched (#4265)", async () => {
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
    const checkingTop = (await card.boundingBox())?.y;
    await rm(holdFile, { force: true });

    await expect(marks.first()).toHaveAttribute("data-check", "supported", { timeout: 30_000 });
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-check", "supported");
    await expectCardShowsAllContent(
      window,
      card,
      [card.getByTestId("claim-quote"), card.getByTestId("claim-add-citation")],
      checkingTop,
    );
    // Only that 1 sentence was marked; none of the other 29 got a mark.
    await expect(marks).toHaveCount(1);
    const logged = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { count: number; texts: string[] });
    expect(logged).toMatchObject([{ round: 0, count: 1, texts: [TARGET] }]);
  } finally {
    await app.close();
  }
});

test("while a whole-Note own-AI check is running, the card shows the Note's running line, disables one-sentence controls, and re-enables them when done (#4265)", async () => {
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

    // Open past-1's card while the whole-Note check is running: shows running line and disables Check.
    const pastMark = window.locator('[data-testid="claim-mark"][data-claim="past-1"]');
    await pointAndClick(window, pastMark);
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("claim-note-running")).toBeVisible();
    await expect(card.getByTestId("claim-note-running")).toContainText(
      "Checking this note in Claude Code.",
    );
    await expect(card.getByTestId("claim-check-now")).toBeDisabled();
    await expect(pastMark).toHaveAttribute("data-check", "not-checked");

    await rm(holdFile, { force: true });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
    await expect(window.getByTestId("claim-mark")).toHaveCount(2, { timeout: 30_000 });
    await expect(card.getByTestId("claim-note-running")).toHaveCount(0);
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

// protects=when a one-sentence sealed run fails (StrayRunError on a tool of its own), the card stays open with its failure line and Check again inside the card box, and retrying expands to the full verdict; fails_when=the card clips its result, closes silently, or cannot retry
test("a failed one-sentence run (StrayRunError) keeps the card open with full height, plain failure line, and Check again (#4265)", async () => {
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

    await writeOwnAiCheckConfig(scenarioDir, { mode: "stray-tool" });

    const mark = window.getByTestId("claim-mark").first();
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await pointAndClick(window, card.getByTestId("claim-check-now"));

    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText("couldn’t be completed", { timeout: 15_000 });
    await expect(mark).toHaveAttribute("data-check", "not-checked");
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-reason"),
      card.getByTestId("claim-check-again"),
    ]);

    await writeOwnAiCheckConfig(scenarioDir, { mode: "normal" });
    await pointAndClick(window, card.getByTestId("claim-check-again"));
    await expect(mark).toHaveAttribute("data-check", "supported", { timeout: 20_000 });
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-quote"),
      card.getByTestId("claim-add-citation"),
    ]);
  } finally {
    await app.close();
  }
});

// protects=Search all Documents, Check anyway (refusing own view and landing a real verdict), and re-check after a wording edit each expand the card to full height with every line and button inside its bounding box (#4265); fails_when=the card stays clipped at 46px or own view is accepted on Check anyway
test("Search all Documents, Check anyway with own-view refusal, and wording re-check each show full card content on screen (#4265)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "Tides.pdf"), buildPdf([{ lines: ["Tides", SPRING] }]));
  await writeFile(join(sources, "Glaciers.pdf"), buildPdf([{ lines: ["Glaciers", ALPINE] }]));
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
    await addDocuments(window, [join(sources, "Tides.pdf"), join(sources, "Glaciers.pdf")]);
    await newMind(window);

    // Put Tides + Note in Coast, Glaciers in Ice (both Folders shared with Claude Code).
    const coastId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
      const ice = await core.createLibraryGroup({ name: "Ice", description: "" });
      const docs = await core.listDocuments();
      const minds = await core.listMinds();
      const tides = docs.find((d) => d.name === "Tides");
      const glaciers = docs.find((d) => d.name === "Glaciers");
      if (tides) await core.assignDocumentGroup(tides.id, coast.id);
      if (glaciers) await core.assignDocumentGroup(glaciers.id, ice.id);
      if (minds[0]) {
        await core.moveToFolder({ documentIds: [], mindIds: [minds[0].id], folderId: coast.id });
      }
      return coast.id;
    });

    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        {
          type: "paragraph",
          attrs: { id: "p-alpine" },
          content: [
            {
              type: "text",
              text: ALPINE,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "unsup-alpine",
                    request: "write-1",
                    action: "check-against-documents",
                    state: "unsupported",
                    reason: null,
                    detail: null,
                    text: ALPINE,
                    unsupported: {
                      word: "not-found",
                      reason: "Not in Coast.",
                      covered: null,
                      uncovered: null,
                    },
                    scope: { folderId: coastId, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: "2026-10-18T09:00:00.000Z",
                  },
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "p-opinion" },
          content: [{ type: "text", text: OPINION }],
        },
        {
          type: "paragraph",
          attrs: { id: "p-wording" },
          content: [
            {
              type: "text",
              text: SPRING,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "recheck-spring",
                    request: "write-1",
                    action: "check-against-documents",
                    state: "supported",
                    reason: null,
                    detail: null,
                    text: "Spring tides come at new moon.",
                    scope: { folderId: coastId, widened: false },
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
    const settings = new Y.Doc();
    writeOpinionSentences(settings, [
      {
        id: "opinion-1",
        blockId: "p-opinion",
        text: OPINION,
        occurrence: 0,
        parts: [
          {
            span: { start: 0, end: OPINION.length },
            kind: "opinion",
            verdict: null,
            evidence: [],
            says: null,
            unsupported: null,
            calculation: null,
            reason: null,
            detail: null,
            versions: [],
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
          },
        ],
      },
    ]);
    writeMindCheck(settings.getMap("settings"), {
      at: "2026-10-18T09:00:00.000Z",
      sentences: 2,
      stop: null,
      skipped: [],
      unexamined: [],
    });
    await applySettings(window, Array.from(Y.encodeStateAsUpdate(settings)));

    // 1. Search all Documents -> widens to Ice and expands the card to full quote + Add as Citation.
    const alpineMark = window.locator('[data-testid="claim-mark"][data-claim="unsup-alpine"]');
    await pointAndClick(window, alpineMark);
    const card = window.getByTestId("claim-card");
    await expect(card.getByTestId("claim-search-all")).toBeVisible();
    await pointAndClick(window, card.getByTestId("claim-search-all"));
    await expect(card).toHaveAttribute("data-check", "supported", { timeout: 30_000 });
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-quote"),
      card.getByTestId("claim-add-citation"),
    ]);
    await window.keyboard.press("Escape");

    // 2. Check anyway on an opinion where the stand-in first answers "own view": code refuses own
    // view and forces the second report ("not found"), and the card expands to show the result.
    await writeOwnAiCheckConfig(scenarioDir, {
      truth: [
        {
          match: OPINION,
          verdict: "own view",
          explanation: "Sounds like a personal impression.",
          retryVerdict: "not found",
          retryExplanation: "No Document mentions coastal walks at dusk.",
        },
      ],
    });
    const health = await checkCard(window);
    await pointAndClick(window, health.getByTestId("opinions-show").first());
    await expect(card).toHaveAttribute("data-check", "opinion");
    await pointAndClick(window, card.getByTestId("claim-part-check-anyway"));
    await expect(card).toHaveAttribute("data-check", "unsupported", { timeout: 30_000 });
    await expectCardShowsAllContent(window, card, [card.getByTestId("claim-nothing")]);
    await window.keyboard.press("Escape");

    // 3. Re-check after wording edit (needs-recheck -> Check again -> Supported with full card box).
    await writeOwnAiCheckConfig(scenarioDir, null);
    const wordingMark = window.locator('[data-testid="claim-mark"][data-claim="recheck-spring"]');
    await expect(wordingMark).toHaveAttribute("data-check", "needs-recheck");
    await pointAndClick(window, wordingMark);
    await expect(card.getByTestId("claim-check-again")).toBeVisible();
    await pointAndClick(window, card.getByTestId("claim-check-again"));
    await expect(card).toHaveAttribute("data-check", "supported", { timeout: 30_000 });
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-quote"),
      card.getByTestId("claim-add-citation"),
    ]);
  } finally {
    await app.close();
  }
});

// protects=a signed-out own AI shows its sign-in line + action inside the card without touching the mark (B3a), and Search all Documents when a Folder isn't shared with the AI explains Settings › AI without offering Search all Documents again (Small #1); fails_when=the press does nothing or loops on Search all Documents
test("signed-out AI shows Sign in inside the card, and Search all Documents against an unshared Folder names the AI and Settings › AI without re-offering Search all Documents (#4265)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "Tides.pdf"), buildPdf([{ lines: ["Tides", SPRING] }]));
  await writeFile(join(sources, "Glaciers.pdf"), buildPdf([{ lines: ["Glaciers", ALPINE] }]));
  const claude = await installOwnAiDriverShim(ownBin);
  const installer = await startInstallerStandIn({ binary: "/tmp/fake-claude", signIn: "hold" });
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    claudeInstaller: installer.origin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1600, 900);
    await addDocuments(window, [join(sources, "Tides.pdf"), join(sources, "Glaciers.pdf")]);
    await newMind(window);

    // Share ONLY Coast with Claude Code; leave Ice (Glaciers.pdf) unshared.
    const coastId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
      const ice = await core.createLibraryGroup({ name: "Ice", description: "" });
      const docs = await core.listDocuments();
      const minds = await core.listMinds();
      const tides = docs.find((d) => d.name === "Tides");
      const glaciers = docs.find((d) => d.name === "Glaciers");
      if (tides) await core.assignDocumentGroup(tides.id, coast.id);
      if (glaciers) await core.assignDocumentGroup(glaciers.id, ice.id);
      if (minds[0]) {
        await core.moveToFolder({ documentIds: [], mindIds: [minds[0].id], folderId: coast.id });
      }
      return coast.id;
    });
    await connectOwnAiStandIn(window, [coastId]);

    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [
            {
              type: "text",
              text: SPRING,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "signed-out-mark",
                    request: "write-1",
                    action: "check-against-documents",
                    state: "not-checked",
                    reason: "too-many",
                    text: SPRING,
                    scope: { folderId: coastId, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: "2026-10-18T09:00:00.000Z",
                  },
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "p-2" },
          content: [
            {
              type: "text",
              text: ALPINE,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "unshared-mark",
                    request: "write-1",
                    action: "check-against-documents",
                    state: "unsupported",
                    reason: null,
                    detail: null,
                    text: ALPINE,
                    unsupported: {
                      word: "not-found",
                      reason: "Not in Coast.",
                      covered: null,
                      uncovered: null,
                    },
                    scope: { folderId: coastId, widened: false },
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

    // 1. Signed-out pre-start problem appears inside the card with Sign in; mark untouched.
    await writeOwnAiControl(scenarioDir, { signedOut: true });
    const signedOutMark = window.locator(
      '[data-testid="claim-mark"][data-claim="signed-out-mark"]',
    );
    await pointAndClick(window, signedOutMark);
    const card = window.getByTestId("claim-card");
    await pointAndClick(window, card.getByTestId("claim-check-now"));
    await expect(card.getByTestId("claim-own-ai-problem")).toBeVisible({ timeout: 15_000 });
    await expect(card.getByTestId("claim-own-ai-problem")).toContainText(
      "isn’t signed in on this computer",
    );
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-own-ai-problem"),
      card.getByTestId("claim-sign-in"),
    ]);
    await expect(signedOutMark).toHaveAttribute("data-check", "not-checked");

    // Sign in opens the browser and the card says how it goes; signed in, Check again checks it.
    await pointAndClick(window, card.getByTestId("claim-sign-in"));
    await expect(card.getByTestId("claim-own-ai-problem")).toContainText(
      translate("en", "setupPage.ai.install.signIn"),
    );
    installer.behavior.signIn = "signed-in";
    installer.behavior.auth = "signed-in";
    await writeOwnAiControl(scenarioDir, null);
    await pointAndClick(window, card.getByTestId("claim-sign-in"));
    await expect(card.getByTestId("claim-own-ai-problem")).toContainText(
      translate("en", "agents.install.signIn.signedIn"),
    );
    await expect(card.getByTestId("claim-sign-in")).toHaveCount(0);
    await pointAndClick(window, card.getByTestId("claim-own-ai-retry"));
    await expect(signedOutMark).toHaveAttribute("data-check", "supported", { timeout: 30_000 });
    await expect(card.getByTestId("claim-own-ai-problem")).toHaveCount(0);
    await window.keyboard.press("Escape");

    // 2. Search all Documents when Ice isn't shared with Claude Code -> beyond-reach wording + Open Settings, no Search all Documents loop.
    const unsharedMark = window.locator('[data-testid="claim-mark"][data-claim="unshared-mark"]');
    await pointAndClick(window, unsharedMark);
    await expect(card.getByTestId("claim-search-all")).toBeVisible();
    await pointAndClick(window, card.getByTestId("claim-search-all"));
    await expect(card).toHaveAttribute("data-check", "not-checked", { timeout: 30_000 });
    await expect(card.getByTestId("claim-reason")).toContainText("Claude Code");
    await expect(card.getByTestId("claim-reason")).toContainText("Settings › AI");
    await expect(card.getByTestId("claim-search-all")).toHaveCount(0);
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-reason"),
      card.getByTestId("claim-open-settings"),
    ]);

    // Its button opens Settings › AI, where the Folder can be shared, and the card goes.
    await pointAndClick(window, card.getByTestId("claim-open-settings"));
    await expect(card).toHaveCount(0);
    await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
  } finally {
    await app.close();
    await installer.close();
  }
});

// protects=an ACP-only own AI (Antigravity) runs a single-sentence check end to end on the narrowed preloaded offer without Connect your AI and shows the full result card (#4265); fails_when=ACP shows Connect your AI or fails to land the verdict
test("an ACP-only own AI (Antigravity) checks one sentence end to end and expands the card to full height (#4265)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "Tides.pdf"), buildPdf([{ lines: ["Tides", SPRING] }]));
  const agyShim = await installAcpDryRunShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agyShim },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1600, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);

    const mindId = await window.getByTestId("mind-pane").last().getAttribute("data-mind-id");
    if (!mindId) throw new Error("Missing mindId.");
    await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.setOwnAiProgram("antigravity", true);
      await core.chooseNoteMode(id, null, "auto");
    }, mindId);

    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        {
          type: "paragraph",
          attrs: { id: "p-acp" },
          content: [
            {
              type: "text",
              text: SPRING,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "acp-past-1",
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

    const mark = window.getByTestId("claim-mark").first();
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await pointAndClick(window, card.getByTestId("claim-check-now"));

    await expect(mark).toHaveAttribute("data-check", "supported", { timeout: 30_000 });
    await expect(card).toHaveAttribute("data-check", "supported");
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-quote"),
      card.getByTestId("claim-add-citation"),
    ]);
  } finally {
    await app.close();
  }
});

// protects=when the own AI is too old or present-but-unable-to-run, one-sentence Check and Check anyway show the line and Ask hand-off inside the sentence card at 1440px without opening the overlapping Note check card (#4278); fails_when=the sentence card stays unchanged or check-card opens over it
test("too-old or broken own AI shows its line and Ask hand-off inside the sentence card at 1440px without overlapping check-card (#4278)", async () => {
  test.setTimeout(180_000);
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
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);

    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        {
          type: "paragraph",
          attrs: { id: "p-old" },
          content: [
            {
              type: "text",
              text: SPRING,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "old-mark",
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
        {
          type: "paragraph",
          attrs: { id: "p-op" },
          content: [{ type: "text", text: OPINION }],
        },
      ],
    );
    const settings = new Y.Doc();
    writeOpinionSentences(settings, [
      {
        id: "opinion-old",
        blockId: "p-op",
        text: OPINION,
        occurrence: 0,
        parts: [
          {
            span: { start: 0, end: OPINION.length },
            kind: "opinion",
            verdict: null,
            evidence: [],
            says: null,
            unsupported: null,
            calculation: null,
            reason: null,
            detail: null,
            versions: [],
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
          },
        ],
      },
    ]);
    writeMindCheck(settings.getMap("settings"), {
      at: "2026-10-18T09:00:00.000Z",
      sentences: 1,
      stop: null,
      skipped: [],
      unexamined: [],
    });
    await applySettings(window, Array.from(Y.encodeStateAsUpdate(settings)));

    // 1. Too-old Claude Code on plain Check -> line + Ask Claude Code + Check again in claim-card; check-card stays closed.
    await writeOwnAiControl(scenarioDir, { version: "2.0.1" });
    const mark = window.locator('[data-testid="claim-mark"][data-claim="old-mark"]');
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await pointAndClick(window, card.getByTestId("claim-check-now"));
    await expect(card.getByTestId("claim-own-ai-problem")).toBeVisible({ timeout: 15_000 });
    await expect(card.getByTestId("claim-own-ai-problem")).toContainText(
      "Claude Code 2.0.1 is too old",
    );
    await expect(window.getByTestId("check-card")).toHaveCount(0);
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-own-ai-problem"),
      card.getByTestId("claim-ask-agent"),
      card.getByTestId("claim-own-ai-retry"),
    ]);

    // Opening check-card closes claim-card (never overlapping).
    const health = await checkCard(window);
    await expect(card).toHaveCount(0);

    // 2. Too-old Claude Code on Check anyway -> line + Ask Claude Code in claim-card; check-card closed.
    await pointAndClick(window, health.getByTestId("opinions-show").first());
    await expect(card).toHaveAttribute("data-check", "opinion");
    await expect(window.getByTestId("check-card")).toHaveCount(0);
    await pointAndClick(window, card.getByTestId("claim-part-check-anyway"));
    await expect(card.getByTestId("claim-own-ai-problem")).toBeVisible({ timeout: 15_000 });
    await expect(card.getByTestId("claim-own-ai-problem")).toContainText(
      "Claude Code 2.0.1 is too old",
    );
    await expect(window.getByTestId("check-card")).toHaveCount(0);
    // Ask Claude Code hands the check over in Claude Code's own window, and the card goes.
    await pointAndClick(window, card.getByTestId("claim-ask-agent"));
    await expect(card).toHaveCount(0);
    await expect.poll(async () => (await urlsOpened(app)).at(-1)).toMatch(/^claude-cli:/);
    await expect(window.getByTestId("copied-line")).toBeVisible();

    // 3. Present binary unable to run (versionFail) -> unreachable line + Check again in claim-card; check-card closed (#4260).
    await writeOwnAiControl(scenarioDir, { versionFail: true });
    await pointAndClick(window, mark);
    await pointAndClick(window, card.getByTestId("claim-check-now"));
    await expect(card.getByTestId("claim-own-ai-problem")).toBeVisible({ timeout: 15_000 });
    await expect(card.getByTestId("claim-own-ai-problem")).toContainText(
      "Claude Code can’t be reached right now.",
    );
    await expect(card.getByTestId("claim-own-ai-problem")).not.toContainText("isn’t installed");
    await expect(window.getByTestId("check-card")).toHaveCount(0);
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-own-ai-problem"),
      card.getByTestId("claim-own-ai-retry"),
    ]);

    // Taken off the computer, Check again says it is missing and opens Settings › AI.
    await rm(claude);
    await pointAndClick(window, card.getByTestId("claim-own-ai-retry"));
    await pointAndClick(window, card.getByTestId("claim-open-settings"));
    await expect(card).toHaveCount(0);
    await expect(window.getByTestId("settings")).toHaveAttribute("data-page", "ai");
    await closeSettings(window);

    // Back and able to run, it checks the sentence.
    await installOwnAiDriverShim(ownBin);
    await writeOwnAiControl(scenarioDir, null);
    await pointAndClick(window, mark);
    await pointAndClick(window, card.getByTestId("claim-check-now"));
    await expect(mark).toHaveAttribute("data-check", "supported", { timeout: 30_000 });
    await expect(card.getByTestId("claim-own-ai-problem")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

// protects=a mid-run plan limit uses the exact same plan-limit wording in both the sentence card and the whole-Note check card (#4278); fails_when=either falls back to generic failed or uses different wording
test("mid-run plan limit names the plan limit with the exact same wording in one-sentence and whole-Note checks (#4278)", async () => {
  test.setTimeout(180_000);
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
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);

    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.setContent(content);
      },
      [
        {
          type: "paragraph",
          attrs: { id: "p-limit" },
          content: [
            {
              type: "text",
              text: SPRING,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "limit-mark",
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

    const expectedWording =
      "Claude Code stopped: your Claude plan or API key has reached its limit. Try again later.";
    await writeOwnAiCheckConfig(scenarioDir, { mode: "limit" });

    // 1. One-sentence check hits mid-run plan limit.
    const mark = window.getByTestId("claim-mark").first();
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await pointAndClick(window, card.getByTestId("claim-check-now"));
    await expect(card.getByTestId("claim-reason")).toHaveText(expectedWording, { timeout: 20_000 });
    await expectCardShowsAllContent(window, card, [
      card.getByTestId("claim-reason"),
      card.getByTestId("claim-check-again"),
    ]);
    const singleSentenceText = (await card.getByTestId("claim-reason").innerText()).trim();
    await window.keyboard.press("Escape");

    // 2. Whole-Note check on a fresh Note hits the same mid-run plan limit and shows the exact same wording.
    await newMind(window);
    await window.getByTestId("mind-editor").evaluate((dom, text) => {
      (dom as unknown as { editor: Editor }).editor.commands.setContent([
        { type: "paragraph", attrs: { id: "p-whole-limit" }, content: [{ type: "text", text }] },
      ]);
    }, SPRING);
    const wholeBadge = noteCheck(window);
    await expect(wholeBadge).toHaveAttribute("data-state", "check", { timeout: 10_000 });
    await pointAndClick(window, wholeBadge);
    const wholeCard = window.getByTestId("check-card");
    await expect(wholeCard.getByTestId("checks-asked")).toHaveText(expectedWording, {
      timeout: 20_000,
    });
    const wholeNoteText = (await wholeCard.getByTestId("checks-asked").innerText()).trim();
    expect(singleSentenceText).toBe(wholeNoteText);
  } finally {
    await app.close();
  }
});

// protects=when nothing-to-check lands on a never-checked Note via one-sentence Check, the badge and check card agree with a whole-Note Check (Checked + Check done + no-claims line, not disabled unavailable) (#4278); fails_when=the badge becomes disabled unavailable or the card has no record
test("nothing-to-check on a never-checked Note leaves the same Checked badge and Check done card for one-sentence and whole-Note checks (#4278)", async () => {
  test.setTimeout(180_000);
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
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);

    const NOTHING = "Thank you for reading this report.";
    await writeOwnAiCheckConfig(scenarioDir, {
      truth: [{ match: NOTHING, verdict: "nothing to check" }],
    });

    // Note A: one-sentence Check on a never-checked Note returning "nothing to check".
    await newMind(window);
    await window.getByTestId("mind-editor").evaluate((dom, text) => {
      (dom as unknown as { editor: Editor }).editor.commands.setContent([
        {
          type: "paragraph",
          attrs: { id: "p-skip-one" },
          content: [
            {
              type: "text",
              text,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "skip-one-mark",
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
            },
          ],
        },
      ]);
    }, NOTHING);
    await pointAndClick(window, window.getByTestId("claim-mark").first());
    const claimCard = window.getByTestId("claim-card");
    await pointAndClick(window, claimCard.getByTestId("claim-check-now"));
    await expect(window.getByTestId("claim-mark")).toHaveCount(0, { timeout: 20_000 });

    const badgeA = noteCheck(window);
    await expect(badgeA).toHaveAttribute("data-state", "checked", { timeout: 10_000 });
    await expect(badgeA).toBeEnabled();
    await expect(badgeA).toContainText("Checked");
    await pointAndClick(window, badgeA);
    const cardA = window.getByTestId("check-card");
    await expect(cardA).toBeVisible();
    await expect(cardA.getByTestId("check-card-head")).toContainText("Check done");
    await expect(cardA.getByTestId("health-no-claims")).toHaveText(
      "This note has no sentences to check.",
    );
    const noteACardText = (await cardA.getByTestId("health-no-claims").innerText()).trim();

    // Note B: whole-Note Check on a fresh never-checked Note returning "nothing to check".
    await newMind(window);
    await window.getByTestId("mind-editor").evaluate((dom, text) => {
      (dom as unknown as { editor: Editor }).editor.commands.setContent([
        { type: "paragraph", attrs: { id: "p-skip-whole" }, content: [{ type: "text", text }] },
      ]);
    }, NOTHING);
    const badgeB = noteCheck(window);
    await expect(badgeB).toHaveAttribute("data-state", "check", { timeout: 10_000 });
    await pointAndClick(window, badgeB);
    await expect(badgeB).toHaveAttribute("data-state", "checked", { timeout: 20_000 });
    await expect(badgeB).toBeEnabled();
    await expect(badgeB).toContainText("Checked");
    await pointAndClick(window, badgeB);
    const cardB = window.getByTestId("check-card");
    await expect(cardB).toBeVisible();
    await expect(cardB.getByTestId("check-card-head")).toContainText("Check done");
    await expect(cardB.getByTestId("health-no-claims")).toHaveText(noteACardText);
  } finally {
    await app.close();
  }
});
