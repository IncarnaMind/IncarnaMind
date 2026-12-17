/**
 * UI audit, part A: walks the app as a person does (the mouse slides in steps,
 * hovers before it clicks; keys are typed with a person's delays) and saves a
 * screenshot of every surface, with contrast, focus and overflow probes.
 * Each step records its own failure and the walk goes on.
 */
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { pagesOffered, settingsPages } from "../../src/renderer/src/settingsPages";
import type { TestHooks } from "../../src/shared/testHooks";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { writeFixtures } from "./fixtures";
import {
  allItemNamed,
  answerOpenDialog,
  click,
  close,
  contrastScan,
  focusWalk,
  glide,
  type Launched,
  launch,
  record,
  removeDir,
  sealShell,
  setWindowSize,
  shot,
  showAllDocuments,
  startFrames,
  tempDir,
  typeLike,
} from "./harness";

const failures: { test: string; step: string; error: string }[] = [];
const failedSteps = new Set<string>();
const contrast: Record<string, unknown> = {};

type Run = () => Promise<void>;

// Steps of the working session that later steps need.
const MIND = "a Mind: a heading, a Note, Questions";
const LISTED = "list every Document in the sidebar";

/**
 * Runs one step of a walk. A failure is recorded and the walk goes on. A step that
 * `needs` earlier ones is skipped, and recorded as failed too, when any of them failed:
 * without its Documents or its Answer it would only wait out its timeouts.
 */
function step(testName: string, name: string, run: Run): Promise<void>;
function step(testName: string, name: string, needs: readonly string[], run: Run): Promise<void>;
async function step(testName: string, name: string, ...rest: [Run] | [readonly string[], Run]) {
  const [needs, run] = rest.length === 1 ? [[], rest[0]] : rest;
  const missing = needs.find((each) => failedSteps.has(`${testName}/${each}`));
  if (missing !== undefined) {
    failedSteps.add(`${testName}/${name}`);
    failures.push({
      test: testName,
      step: name,
      error: `skipped, as "${missing}" failed before it`,
    });
    record("walk.failures", failures);
    return;
  }
  try {
    await run();
  } catch (error) {
    const message =
      error instanceof Error
        ? stripVTControlCharacters(error.message)
            .split("\n")
            .filter((line) => line.trim())
            .slice(0, 4)
            .join(" | ")
        : String(error);
    failedSteps.add(`${testName}/${name}`);
    failures.push({ test: testName, step: name, error: message });
    record("walk.failures", failures);
  }
}

async function scan(window: Page, name: string) {
  const result = await contrastScan(window);
  contrast[name] = result;
  record("walk.contrast", contrast);
}

/** Waits until every Document is processed (ready or failed), polling the core every second. */
async function documentsSettled(window: Page, expected: number, timeout = 180_000) {
  const until = Date.now() + timeout;
  for (;;) {
    const states = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await bridge.listDocuments();
      return docs.map((doc) => doc.status);
    });
    const done = states.filter((s) => s === "ready" || s === "failed").length;
    if (states.length >= expected && done === states.length) return states;
    if (Date.now() > until) throw new Error(`Documents not settled: ${done}/${states.length}`);
    await window.waitForTimeout(1000);
  }
}

/** Overflow probe: elements whose text is cut off or that spill out of their parent. */
function overflowProbe(window: Page) {
  return window.evaluate(() => {
    const out: { where: string; text: string; kind: string }[] = [];
    const describe = (el: Element) => {
      const id =
        el.getAttribute("data-testid") ?? el.closest("[data-testid]")?.getAttribute("data-testid");
      return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ""}`;
    };
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > innerHeight) continue;
      const style = getComputedStyle(el);
      if (
        style.visibility === "hidden" ||
        el.closest("[aria-hidden='true'],svg,canvas,.katex,[data-testid='viewer']")
      )
        continue;
      const text =
        el.childNodes.length &&
        [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())
          ? (el.textContent ?? "").trim().slice(0, 50)
          : "";
      if (!text) continue;
      const clipsX = el.scrollWidth > el.clientWidth + 1 && style.overflowX !== "visible";
      const ellipsis = style.textOverflow === "ellipsis";
      if (clipsX && !ellipsis)
        out.push({ where: describe(el), text, kind: "clipped without ellipsis" });
      if (
        el.scrollHeight > el.clientHeight + 2 &&
        style.overflowY === "hidden" &&
        !style.webkitLineClamp?.match(/\d/)
      ) {
        out.push({ where: describe(el), text, kind: "cut vertically" });
      }
      // Spills out of the window.
      if (rect.right > innerWidth + 1)
        out.push({ where: describe(el), text, kind: "past the window's right edge" });
    }
    return out.slice(0, 40);
  });
}

/** Hover / pressed / disabled styles of a control. */
async function states(window: Page, target: Locator) {
  const read = () =>
    target.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        bg: s.backgroundColor,
        color: s.color,
        cursor: s.cursor,
        opacity: s.opacity,
        outline: s.outlineStyle,
      };
    });
  const rest = await read();
  await glide(window, target);
  await window.waitForTimeout(150);
  const hover = await read();
  await window.mouse.down();
  await window.waitForTimeout(60);
  const active = await read();
  // Move off before releasing, so nothing is clicked.
  await window.mouse.move(2, 400, { steps: 6 });
  await window.mouse.up();
  return { rest, hover, active };
}

/** Puts the cursor at the end of the Mind, on a fresh line. */
async function endOfMind(window: Page) {
  const editor = window.getByTestId("mind-editor");
  const last = editor.locator(":scope > p").last();
  await click(window, last, { x: 6, y: 14 });
  await window.keyboard.press("End");
}

test.describe.configure({ mode: "serial" });

// A step's failure doesn't stop the walk, so the run ends by saying which failed: it
// exits non-zero, and `walk.failures` is written even when empty, over an older run's.
test.afterAll(() => {
  record("walk.failures", failures);
  if (failures.length === 0) return;
  const lines = failures.map((each) => `  ${each.test} › ${each.step}: ${each.error}`);
  throw new Error(
    `${failures.length} steps of the walk failed or were skipped:\n${lines.join("\n")}`,
  );
});

test("A1 first run: the example Mind and its Citation card", async () => {
  const T = "A1";
  const dataDir = tempDir("data");
  const root = tempDir("fixtures");
  const binDir = tempDir("bin");
  const scenarioDir = tempDir("scenario");
  const shim = await installOwnAiDriverShim(binDir);
  const fixtures = writeFixtures(root, 0);
  let app: Launched | undefined;
  try {
    app = await launch(dataDir, {
      examples: true,
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    const { window } = app;
    await sealShell(app.app);
    await assertNoBuiltInChatModel(window);
    await step(T, "example mind", async () => {
      await click(
        window,
        (await allItemNamed(window, "Draft: credit committee paper")).getByTestId("all-open"),
      );
      await expect(window.getByTestId("mind-editor").locator("h1")).toHaveText(
        "Draft: credit committee paper",
        { timeout: 20_000 },
      );
      await expect(window.getByTestId("claim-mark")).toHaveCount(1, { timeout: 20_000 });
      await window.mouse.move(700, 400);
      await shot(window, "A01-first-run-example-mind");
      await scan(window, "A01-first-run-example-mind");
    });
    await step(T, "hover a claim mark", async () => {
      const mark = window.getByTestId("claim-mark").first();
      await glide(window, mark);
      await window.waitForTimeout(300);
      await shot(window, "A02-claim-mark-hover");
    });
    await step(T, "claim card from click and Escape", async () => {
      await click(window, window.getByTestId("claim-mark").first());
      const card = window.getByTestId("claim-card");
      await expect(card).toBeVisible();
      await window.waitForTimeout(250);
      await shot(window, "A03-claim-card");
      await scan(window, "A03-claim-card");
      await window.keyboard.press("Escape");
      await window.waitForTimeout(250);
      record("walk.escape.claimCard", { closes: !(await card.isVisible()) });
    });
    await step(T, "the example's line above its foot", async () => {
      const line = window.getByTestId("example-line");
      await expect(line).toBeVisible();
      await shot(line, "A04-example-line");
    });
    await step(T, "focus walk from the window", async () => {
      await window.mouse.click(5, 5);
      const stops = await focusWalk(window, 45, "focus/A05");
      record("walk.focus.exampleMind", stops);
    });
    // A folder linked from the example's line, as a first run does; asked about those Documents
    // on the User's own AI stand-in.
    await step(T, "a Question about the folder linked: the own-AI reply", async () => {
      await window.keyboard.press("Escape");
      await answerOpenDialog((app as Launched).app, fixtures.formats);
      await click(window, window.getByTestId("example-add-own"));
      await click(window, window.getByRole("menuitem", { name: "Link a folder…" }));
      const dialog = window.getByTestId("link-folder-dialog");
      await expect(dialog.getByTestId("link-folder-files")).toBeVisible({ timeout: 20_000 });
      await click(window, dialog.getByTestId("link-folder-confirm"));
      await expect(dialog).toBeHidden();
      await documentsSettled(window, 14);
      await connectOwnAiStandIn(window);
      await click(window, window.getByTestId("plus-menu"));
      await click(window, window.getByTestId("plus-new-mind"));
      await writeOwnAiScenario(scenarioDir, {
        mode: "plain",
        reply: "The linked files outline the harbour budget and seasonal survey costs.",
      });
      await askNoteOwnAi(window, "What do my files say about the budget?", { openReply: true });
      await window.waitForTimeout(300);
      await shot(window, "A06-own-question");
    });
  } finally {
    if (app) await close(app);
    removeDir(dataDir);
    removeDir(root);
    removeDir(binDir);
    removeDir(scenarioDir);
  }
});

test("A2 first run without examples: the line to connect an AI, the empty Mind, Settings", async () => {
  const T = "A2";
  const dataDir = tempDir("data");
  let app: Launched | undefined;
  try {
    app = await launch(dataDir);
    const { window } = app;
    await sealShell(app.app);
    await assertNoBuiltInChatModel(window);
    // No chat model is set up in the interface (#3767): a first own Note says asking needs
    // the User's AI, and ⌘J goes to its Connect your AI.
    await step(T, "the line to connect an AI at the first own Note", async () => {
      await click(window, window.getByTestId("plus-menu"));
      await click(window, window.getByTestId("plus-new-mind"));
      await window.getByTestId("mind-editor").click();
      await window.keyboard.press("ControlOrMeta+j");
      await expect(window.getByTestId("note-ask-connect")).toBeFocused({ timeout: 15_000 });
      await shot(window, "A10-connect-your-ai");
      await scan(window, "A10-connect-your-ai");
      const stops = await focusWalk(window, 14, "focus/A10");
      record("walk.focus.connectYourAi", stops);
    });
    await step(T, "empty Mind", async () => {
      await click(window, window.getByTestId("plus-menu"));
      await click(window, window.getByTestId("plus-new-mind"));
      await expect(window.getByTestId("mind-editor")).toBeVisible();
      await window.waitForTimeout(500);
      await shot(window, "A12-empty-mind");
      await scan(window, "A12-empty-mind");
      record("walk.emptyMind.readiness", {
        chatReadinessNotice: await window.getByTestId("chat-readiness").count(),
        noAiLine: await window.getByTestId("note-ask-no-ai").allTextContents(),
      });
    });
    await step(T, "documents empty state", async () => {
      await shot(window.getByTestId("sidebar"), "A13-sidebar-empty");
    });
    await step(T, "Settings, every page", async () => {
      await click(window, window.getByRole("button", { name: "Settings", exact: true }));
      const settings = window.getByTestId("settings");
      await expect(settings).toBeVisible();
      for (const page of settingsPages) {
        const nav = settings.getByTestId(`settings-nav-${page}`);
        if (!(await nav.count())) continue;
        await click(window, nav);
        await expect(settings).toHaveAttribute("data-page", page);
        await window.waitForTimeout(700);
        await shot(window, `A14-settings-${page}`);
        await scan(window, `A14-settings-${page}`);
        // Long pages: the bottom too.
        const body = settings.getByTestId(`settings-page-${page}`);
        const tall = await body
          .evaluate((el) => el.scrollHeight > el.clientHeight + 40)
          .catch(() => false);
        if (tall) {
          await glide(window, body);
          await window.mouse.wheel(0, 4000);
          await window.waitForTimeout(300);
          await shot(window, `A14-settings-${page}-end`);
        }
      }
      const stops = await focusWalk(window, 20, "focus/A14");
      record("walk.focus.settings", stops);
      await window.keyboard.press("Escape");
      await window.waitForTimeout(300);
      record("walk.escape.settings", { closes: !(await settings.isVisible()) });
    });
    await step(T, "focus walk in an empty Mind window", async () => {
      await window.mouse.click(5, 5);
      record("walk.focus.emptyMind", await focusWalk(window, 30));
    });
  } finally {
    if (app) await close(app);
    removeDir(dataDir);
  }
});

test("A3 a working session: a Linked folder, own-AI replies with Citations, the viewer, Library, Tags, export, states", async () => {
  test.setTimeout(25 * 60_000);
  const T = "A3";
  const dataDir = tempDir("data");
  const root = tempDir("fixtures");
  const binDir = tempDir("bin");
  const scenarioDir = tempDir("scenario");
  const shim = await installOwnAiDriverShim(binDir);
  const fixtures = writeFixtures(root, 0);
  let app: Launched | undefined;
  try {
    app = await launch(dataDir, {
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    const { window } = app;
    await sealShell(app.app);
    await connectOwnAiStandIn(window);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      for (const [name, description] of [
        ["Field research", "Field notes, surveys and measurements"],
        ["Reports", "Reports and reviews for a board or a client"],
        ["Reading", "Papers, articles and reading notes"],
      ]) {
        await bridge.createLibraryGroup({
          name: name as string,
          description: description as string,
        });
      }
    });

    await step(T, "link a folder", async () => {
      await answerOpenDialog((app as Launched).app, fixtures.formats);
      await click(window, window.getByTestId("plus-menu"));
      await click(window, window.getByTestId("plus-add-documents"));
      const dialog = window.getByTestId("link-folder-dialog");
      await expect(dialog.getByTestId("link-folder-files")).toBeVisible({ timeout: 20_000 });
      await window.waitForTimeout(300);
      await shot(window, "A20-link-folder-dialog");
      await scan(window, "A20-link-folder-dialog");
      await click(window, dialog.getByTestId("link-folder-confirm"));
      await expect(dialog).toBeHidden();
      await window.waitForTimeout(600);
      await shot(window, "A21-indexing");
      await shot(window.getByTestId("sidebar"), "A21-sidebar-indexing");
    });
    await step(T, "documents settle", ["link a folder"], async () => {
      const states = await documentsSettled(window, 14);
      record("walk.formats.states", states);
      await window.waitForTimeout(1500);
      await shot(window.getByTestId("sidebar"), "A22-sidebar-folders");
      // The Linked folder is a Folder of its own, with its mark, in the one list of Folders.
      const sources = window.getByTestId("sidebar-folder").first();
      await sources.scrollIntoViewIfNeeded();
      await expect(sources).toBeVisible();
      await window.waitForTimeout(300);
      await shot(window.getByTestId("sidebar"), "A23-sidebar-source-locations");
      await scan(window, "A23-sidebar-source-locations");
      record("walk.overflow.sidebar", await overflowProbe(window));
    });
    // All lists every Document: the steps that open a Document by its item start there.
    await step(T, LISTED, ["documents settle"], async () => {
      await showAllDocuments(window);
    });

    await step(T, MIND, ["documents settle"], async () => {
      await click(window, window.getByTestId("plus-menu"));
      await click(window, window.getByTestId("plus-new-mind"));
      await typeLike(window, "# Harbour survey: what the documents say", 50);
      await window.keyboard.press("Enter");
      await typeLike(
        window,
        "Notes for the board meeting. Start with the tides, then the sediment cores.",
        25,
      );
      await window.keyboard.press("Enter");
      const firstDocId = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.listDocuments()).find((d) => d.status === "ready")?.id ?? "";
      });
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "reply",
        entries: [{ docId: firstDocId, text: "Spring tides occur twice a month {{H}}." }],
      });
      const stop = await startFrames(window);
      await askNoteOwnAi(window, "When do spring tides happen?", { openReply: true });
      record("walk.ownAi.frames", await stop());
      await window.waitForTimeout(300);
      await shot(window, "A25-answer-with-citation");
      await scan(window, "A25-answer-with-citation");
    });
    await step(T, "more Questions: many Citations", [MIND], async () => {
      const readyIds = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.listDocuments())
          .filter((d) => d.status === "ready")
          .slice(0, 3)
          .map((d) => d.id);
      });
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "reply",
        entries: readyIds.map((docId, idx) => ({
          docId,
          text: `Document ${idx + 1} harbour finding {{H}}.`,
        })),
      });
      await askNoteOwnAi(window, "What does each document say about tides and the harbour?", {
        openReply: true,
      });
      await window.waitForTimeout(400);
      await shot(window, "A26-answers-many-citations");
      await shot(window, "A26-answers-many-citations-full", true);
      await scan(window, "A26-answers-many-citations");
    });
    await step(T, "the Citation card and its page", [MIND], async () => {
      const chip = window.getByTestId("note-column-reply").first().getByTestId("citation-chip");
      await glide(window, chip);
      const card = window.getByTestId("citation-card");
      await expect(card).toBeVisible();
      await window.waitForTimeout(250);
      await shot(window, "A27-citation-card");
      const open = card.getByTestId("citation-open");
      record("walk.states.citationOpen", await states(window, open));
      await glide(window, chip);
      await expect(card).toBeVisible();
      await click(window, open);
      await expect(window.getByTestId("viewer")).toBeVisible();
      await window.waitForTimeout(1500);
      await shot(window, "A28-viewer-from-citation");
      await scan(window, "A28-viewer-from-citation");
    });
    await step(T, "Escape closes the viewer", ["the Citation card and its page"], async () => {
      await click(window, window.getByTestId("viewer"));
      await window.keyboard.press("Escape");
      await window.waitForTimeout(400);
      record("walk.escape.viewer", { closes: !(await window.getByTestId("viewer").isVisible()) });
      const fold = window.getByTestId("note-ask-fold");
      if (await fold.isVisible()) await click(window, fold);
      if (
        (await window.getByTestId("sidebar-panel").getAttribute("data-hidden")) === "true" &&
        (await window.getByTestId("sidebar-toggle").isVisible())
      ) {
        await click(window, window.getByTestId("sidebar-toggle"));
      }
    });

    const formats: [string, string, string][] = [
      ["pdf", fixtures.names.pdf, "[data-testid=pdf-scroller]"],
      ["pdf-300-pages", fixtures.names.bigPdf, "[data-testid=pdf-scroller]"],
      ["docx", fixtures.names.docx, "[data-testid=viewer-docx]"],
      ["docx-images", fixtures.names.imageDocx, "[data-testid=viewer-docx]"],
      ["xlsx", fixtures.names.xlsx, "[data-testid=viewer-grid]"],
      ["xlsx-50k", fixtures.names.bigXlsx, "[data-testid=viewer-grid]"],
      ["csv", fixtures.names.csv, "[data-testid=viewer-grid]"],
      ["pptx", fixtures.names.pptx, "[data-testid=viewer-slides]"],
      ["markdown", fixtures.names.md, "[data-testid=viewer-text]"],
      ["text", fixtures.names.txt, "[data-testid=viewer-text]"],
      ["chinese", fixtures.names.chinese, "[data-testid=viewer-text]"],
      ["long-name", fixtures.names.long, "[data-testid=viewer-text]"],
    ];
    const viewerOpen: Record<string, number> = {};
    for (const [kind, name, selector] of formats) {
      await step(T, `viewer ${kind}`, [LISTED], async () => {
        const row = await allItemNamed(window, name);
        const start = Date.now();
        await click(window, row.getByTestId("all-open"));
        await expect(window.locator(selector).first()).toBeVisible({ timeout: 20_000 });
        viewerOpen[kind] = Date.now() - start;
        await window.waitForTimeout(kind.startsWith("pdf") || kind.startsWith("docx") ? 1500 : 600);
        await shot(window, `A30-viewer-${kind}`);
        await scan(window, `A30-viewer-${kind}`);
      });
    }
    record("walk.viewerOpenMs", viewerOpen);

    await step(T, "viewer controls: hover and states", ["viewer pdf"], async () => {
      const header = window
        .locator('[data-testid="tab-group"][data-focused] [data-testid="viewer-header"]')
        .first();
      const buttons = header.locator("button");
      const out: unknown[] = [];
      for (let i = 0; i < Math.min(await buttons.count(), 6); i++) {
        const button = buttons.nth(i);
        if (!(await button.isVisible())) continue;
        out.push({
          label: await button.getAttribute("aria-label"),
          ...(await states(window, button)),
        });
      }
      record("walk.states.viewerHeader", out);
      await shot(header, "A31-viewer-header");
    });

    await step(T, "a Document's More menu and Tags", [LISTED], async () => {
      const row = await allItemNamed(window, fixtures.names.md);
      await glide(window, row);
      await window.waitForTimeout(200);
      await shot(window.getByTestId("sidebar"), "A32-sidebar-row-hover");
      await click(window, row.getByTestId("document-file-menu"));
      await window.waitForTimeout(250);
      await shot(window, "A33-document-more-menu");
      await window.keyboard.press("Escape");
      await window.waitForTimeout(200);
      // Close any leftover viewer tabs so the Document opens in a wide pane with its Tags button visible.
      const openDocs = window.getByTestId("document-tab");
      while (await openDocs.count()) {
        await click(window, openDocs.first().locator("..").getByTestId("tab-close"));
      }
      const mdRow = await allItemNamed(window, fixtures.names.md);
      await click(window, mdRow.getByTestId("all-open"));
      const focusedHeader = window
        .locator('[data-testid="tab-group"][data-focused] [data-testid="viewer-header"]')
        .first();
      await click(window, focusedHeader.getByTestId("document-file-menu"));
      await click(window, window.getByTestId("document.tags"));
      await window.waitForTimeout(250);
      await shot(window, "A34-document-tags-popover");
      await scan(window, "A34-document-tags-popover");
      // "Manage Tags…" at the foot of the Document's Tags popover.
      await click(window, window.getByTestId("open-tags-dialog"));
      await expect(window.getByTestId("tags-dialog")).toBeVisible();
      await window.waitForTimeout(300);
      await shot(window, "A35-tags-dialog");
      await scan(window, "A35-tags-dialog");
      await window.keyboard.press("Escape");
    });

    await step(T, "the Library (document sheet)", ["documents settle"], async () => {
      await click(window, window.getByTestId("sidebar-all"));
      await expect(window.getByTestId("all-page")).toBeVisible();
      await window.waitForTimeout(800);
      await shot(window, "A36-library");
      await scan(window, "A36-library");
      record("walk.overflow.library", await overflowProbe(window));
      await click(window, window.getByTestId("library-tab").locator("..").getByTestId("tab-close"));
      await expect(window.getByTestId("all-page")).toBeHidden();
    });

    await step(T, "export dialog", [MIND], async () => {
      const tab = window.getByTestId("mind-tab").filter({ hasText: "Harbour survey" });
      await click(window, tab);
      await click(window, window.getByTestId("export-mind"));
      await click(window, window.getByTestId("export-options"));
      const dialog = window.getByTestId("export-dialog");
      await expect(dialog).toBeVisible();
      await window.waitForTimeout(500);
      await shot(window, "A37-export-dialog");
      await scan(window, "A37-export-dialog");
      await window.keyboard.press("Escape");
      await window.waitForTimeout(300);
      record("walk.escape.export", { closes: !(await dialog.isVisible()) });
    });

    await step(T, "shortcuts", async () => {
      const tabs = window.getByTestId("mind-tab");
      const before = await tabs.count();
      await window.keyboard.press("ControlOrMeta+t");
      await window.waitForTimeout(500);
      const afterNew = await tabs.count();
      await window.keyboard.press("ControlOrMeta+1");
      await window.waitForTimeout(300);
      const firstSelected = await tabs.first().getAttribute("aria-selected");
      await window.keyboard.press("Control+Tab");
      await window.waitForTimeout(300);
      const cycled = await tabs.nth(1).getAttribute("aria-selected");
      await window.keyboard.press("ControlOrMeta+w");
      await window.waitForTimeout(500);
      record("walk.shortcuts", {
        cmdT: { before, after: afterNew },
        cmd1: firstSelected,
        ctrlTab: cycled,
        cmdW: await tabs.count(),
      });
      await shot(window.getByTestId("tab-strip").first(), "A38-tabs");
    });

    // Window sizes: see A6.

    await step(T, "dark mode", async () => {
      await (app as Launched).app.evaluate(({ nativeTheme }) => {
        nativeTheme.themeSource = "dark";
      });
      await window.emulateMedia({ colorScheme: "dark" });
      await window.waitForTimeout(600);
      await shot(window, "A41-dark-mode");
      record("walk.dark", {
        prefersDark: await window.evaluate(
          () => matchMedia("(prefers-color-scheme: dark)").matches,
        ),
        colorScheme: await window.evaluate(
          () => getComputedStyle(document.documentElement).colorScheme,
        ),
        bodyBg: await window.evaluate(() => getComputedStyle(document.body).backgroundColor),
      });
      await click(window, window.getByRole("button", { name: "Settings", exact: true }));
      await window.waitForTimeout(500);
      await shot(window, "A41-dark-mode-settings");
      await window.keyboard.press("Escape");
      await (app as Launched).app.evaluate(({ nativeTheme }) => {
        nativeTheme.themeSource = "system";
      });
      await window.emulateMedia({ colorScheme: "light" });
    });

    await step(T, "Chinese", [LISTED, MIND], async () => {
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateSettings({ user: { language: "zh-CN" } } as never);
      });
      await window.waitForTimeout(1000);
      await shot(window, "A42-zh-main-viewer");
      record("walk.overflow.zh-main", await overflowProbe(window));
      await scan(window, "A42-zh-main-viewer");
      const row = await allItemNamed(window, fixtures.names.chinese);
      await click(window, row.getByTestId("all-open"));
      await window.waitForTimeout(800);
      await shot(window, "A43-zh-viewer-chinese-doc");
      // A Chinese Note: line height of CJK text in the Mind.
      await click(window, window.getByTestId("mind-tab").filter({ hasText: "Harbour survey" }));
      await endOfMind(window);
      await window.keyboard.press("Enter");
      await window.keyboard.insertText(
        "大潮发生在新月和满月时，此时太阳和月球的引力叠加，潮差最大。小潮发生在上弦月和下弦月时，潮差最小。港口每年都会公布高潮和低潮的时间。",
      );
      await window.waitForTimeout(400);
      record(
        "walk.zh.lineHeight",
        await window
          .getByTestId("mind-editor")
          .locator(":scope > p")
          .last()
          .evaluate((el) => {
            const s = getComputedStyle(el);
            return {
              fontFamily: s.fontFamily,
              fontSize: s.fontSize,
              lineHeight: s.lineHeight,
              height: el.getBoundingClientRect().height,
            };
          }),
      );
      await shot(window, "A44-zh-mind-note");
      await click(
        window,
        window.getByTestId("sidebar").getByRole("button", { name: "设置" }).first(),
      );
      await window.waitForTimeout(500);
      const settings = window.getByTestId("settings");
      // Each page Settings lists: Connectors and Skills only once a model is set up (#3537).
      const listed = await settings
        .locator('[data-testid^="settings-nav-"]')
        .evaluateAll((all) =>
          all.map((each) => (each.getAttribute("data-testid") ?? "").replace("settings-nav-", "")),
        );
      for (const page of pagesOffered({ noModel: true, connectorsOn: false }).filter((each) =>
        listed.includes(each),
      )) {
        await click(window, settings.getByTestId(`settings-nav-${page}`));
        await window.waitForTimeout(600);
        await shot(window, `A45-zh-settings-${page}`);
        record(`walk.overflow.zh-settings-${page}`, await overflowProbe(window));
      }
      await window.keyboard.press("Escape");
      await click(window, window.getByTestId("sidebar-all"));
      await window.waitForTimeout(800);
      await shot(window, "A46-zh-library");
      record("walk.overflow.zh-library", await overflowProbe(window));
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateSettings({ user: { language: "en" } } as never);
      });
      await window.waitForTimeout(600);
      await click(window, window.getByTestId("library-tab").locator("..").getByTestId("tab-close"));
    });

    await step(
      T,
      "error states: a Missing Document, an Unavailable folder, a failed action",
      [LISTED],
      async () => {
        rmSync(join(fixtures.formats, "Interview transcript.txt"));
        await window.waitForTimeout(4000);
        await shot(window.getByTestId("sidebar"), "A47-sidebar-missing-document");
        const missing = await allItemNamed(window, fixtures.names.txt);
        if (await missing.count()) {
          await click(window, missing.getByTestId("all-open"));
          await window.waitForTimeout(800);
          await shot(window, "A48-viewer-missing-document");
        }
        const moved = `${fixtures.formats}-moved`;
        renameSync(fixtures.formats, moved);
        await window.waitForTimeout(6000);
        await shot(window, "A49-unavailable-folder");
        renameSync(moved, fixtures.formats);
        await window.evaluate(async () => {
          const hooks = (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks;
          await hooks
            ?.addPaths(["/nonexistent/folder/that-was-removed.pdf"])
            .catch(() => undefined);
        });
        await window.waitForTimeout(1200);
        await shot(window, "A50-action-error-toast");
        const alert = window.getByRole("alert");
        record("walk.toast", { shown: await alert.count(), text: await alert.allTextContents() });
      },
    );

    await step(T, "focus walk in a working Mind", async () => {
      await window.mouse.click(5, 5);
      record("walk.focus.workingMind", await focusWalk(window, 60, "focus/A51"));
    });
  } finally {
    if (app) await close(app);
    removeDir(dataDir);
    removeDir(root);
    removeDir(binDir);
    removeDir(scenarioDir);
  }
});

test("A6 window sizes, the three steps, the / menu, hover states", async () => {
  test.setTimeout(8 * 60_000);
  const T = "A6";
  const dataDir = tempDir("data");
  const root = tempDir("fixtures");
  const binDir = tempDir("bin");
  const scenarioDir = tempDir("scenario");
  const shim = await installOwnAiDriverShim(binDir);
  const fixtures = writeFixtures(root, 0);
  let app: Launched | undefined;
  try {
    app = await launch(dataDir, {
      examples: true,
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    const { window } = app;
    await sealShell(app.app);
    await assertNoBuiltInChatModel(window);
    await step(T, "an empty Mind (Get started showing)", async () => {
      await click(
        window,
        (await allItemNamed(window, "Draft: credit committee paper")).getByTestId("all-open"),
      );
      await expect(window.getByTestId("mind-editor").locator("h1")).toHaveText(
        "Draft: credit committee paper",
        { timeout: 20_000 },
      );
      await click(window, window.getByTestId("new-tab"));
      // No second start guide in an empty note of the User's own (#1940).
      await expect(window.getByTestId("start-guide")).toHaveCount(0);
      await window.mouse.move(700, 600, { steps: 6 });
      await window.waitForTimeout(400);
      await shot(window, "A80-empty-mind");
      await scan(window, "A80-empty-mind");
    });
    await connectOwnAiStandIn(window);
    await window.evaluate(async (folder) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.addLinkedFolder(folder);
    }, fixtures.formats);
    await documentsSettled(window, 16);
    await step(T, "the / menu", async () => {
      await click(window, window.getByTestId("mind-editor"));
      await window.keyboard.type("/", { delay: 80 });
      await window.waitForTimeout(400);
      await shot(window, "A81-slash-menu");
      await window.keyboard.press("Escape");
      await window.keyboard.press("Backspace");
    });
    await step(T, "hover states: tabs, Send, rows", async () => {
      // The Note's own-AI Send button, with something written to ask.
      await window.getByTestId("note-ask-input").fill("When do spring tides happen?");
      const ask = window.getByTestId("note-ask-send");
      record("walk.states.ask", await states(window, ask));
      const tab = window.getByTestId("mind-tab").first();
      record("walk.states.tab", await states(window, tab));
      const row = window.getByTestId("sidebar-all");
      record("walk.states.sidebarRow", await states(window, row));
    });
    await step(T, "a failed action: the toast", async () => {
      // Renaming a Document to a pasted name that is too long fails in the core.
      const row = await allItemNamed(window, fixtures.names.csv);
      await glide(window, row);
      await click(window, row.getByTestId("document-file-menu"));
      await click(window, window.getByRole("menuitem", { name: /Rename/ }).first());
      await window.keyboard.press("ControlOrMeta+a");
      await window.keyboard.insertText("Orders ".repeat(90));
      await window.keyboard.press("Enter");
      const alert = window.getByRole("alert");
      await expect(alert).toBeVisible({ timeout: 5_000 });
      await window.waitForTimeout(300);
      await shot(window, "A84-action-error-toast");
      await scan(window, "A84-action-error-toast");
      record("walk.toast", { text: await alert.allTextContents() });
      await window.waitForTimeout(6000);
      record("walk.toastAfter6s", { stillShown: await alert.isVisible() });
      await click(window, alert.getByRole("button", { name: "Dismiss" }));
    });
    await step(T, "window sizes", async () => {
      await window.keyboard.press("Escape");
      // Back to the example Mind, with a Citation's page open beside it.
      await click(
        window,
        (await allItemNamed(window, "Draft: credit committee paper")).getByTestId("all-open"),
      );
      await expect(window.getByTestId("mind-editor").locator("h1")).toHaveText(
        "Draft: credit committee paper",
      );
      await click(window, window.getByTestId("claim-mark").first());
      await window.waitForTimeout(400);
      const open = window.getByTestId("claim-card").getByTestId("claim-open-quote").first();
      await expect(open).toBeVisible();
      await click(window, open);
      await expect(window.getByTestId("viewer")).toBeVisible();
      const screen = await (app as Launched).app.evaluate(
        ({ screen: s }) => s.getPrimaryDisplay().workAreaSize,
      );
      record("walk.size.screen", screen);
      const sizes = [
        [900, 560],
        [1280, 800],
        [1920, 1200],
      ] as const;
      const resize = async (w: number, h: number) => {
        await setWindowSize((app as Launched).app, w, h);
        await window.waitForTimeout(800);
        const actual = await window.evaluate(() => [innerWidth, innerHeight]);
        const emulated = actual[0] !== w || actual[1] !== h;
        if (emulated) {
          // The screen is smaller than the window asked for: emulate the viewport instead.
          await window.setViewportSize({ width: w, height: h });
          await window.waitForTimeout(800);
        }
        return { actual, emulated };
      };
      // With the viewer open at each size, then without it.
      for (const [w, h] of sizes) {
        const size = await resize(w, h);
        await shot(window, `A83-size-${w}x${h}-viewer`);
        record(`walk.size.${w}x${h}`, {
          ...size,
          overflow: await overflowProbe(window),
          horizontalScroll: await window.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
        });
      }
      // Earlier steps can leave more than one Document open: close them all.
      const documentTabs = window.getByTestId("document-tab");
      while (await documentTabs.count()) {
        await click(window, documentTabs.first().locator("..").getByTestId("tab-close"));
      }
      await expect(window.getByTestId("viewer")).toBeHidden();
      for (const [w, h] of sizes) {
        await resize(w, h);
        await shot(window, `A83-size-${w}x${h}`);
      }
    });
  } finally {
    if (app) await close(app);
    removeDir(dataDir);
    removeDir(root);
    removeDir(binDir);
    removeDir(scenarioDir);
  }
});

test("A7 what the window shows while it starts", async () => {
  const dataDir = tempDir("data");
  let app: Launched | undefined;
  try {
    // A data folder from an earlier run, as on any later start.
    const first = await launch(dataDir, { readyTestId: "plus-menu" });
    await assertNoBuiltInChatModel(first.window);
    await close(first);
    app = await launch(dataDir, { readyTestId: null });
    const frames: { ms: number; blank: boolean }[] = [];
    const started = app.timing.launchMs;
    for (let i = 0; i < 12; i++) {
      const buffer = await app.window.screenshot({ timeout: 5_000 }).catch(() => null);
      if (!buffer) continue;
      const blank = await app.window.evaluate(
        () => document.querySelector("#root")?.childElementCount === 0,
      );
      if (i < 4) await shot(app.window, `A90-startup-${i}`);
      frames.push({ ms: Date.now() - started, blank });
      if (!blank && i > 3) break;
    }
    record("walk.startupFrames", frames);
  } finally {
    if (app) await close(app);
    removeDir(dataDir);
  }
});
