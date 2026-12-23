import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import {
  type CoreBridge,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ReferencePatch,
} from "../src/core/api";
import { recordProposalRequest, targetHash } from "../src/shared/proposals";
import { buildPdf } from "../tests/helpers/pdf";
import { paragraph, run, tracked, wordFile } from "../tests/helpers/word";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  frontMind,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  openCardMenu,
  pointAndClick,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showEveryCheckResult,
  slideSelect,
} from "./app";
import {
  checkSelectionOnOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";

/*
 * Checking the User's own sentences (#96): select sentences, then Check
 * against Documents in the selection menu. Each sentence
 * gets a mark in the margin, its card says what was found, and the check
 * badge's card counts them. The own-AI stand-in (e2e/stress/noteOwnAiDriver.mjs)
 * finds a sentence supported when it shares three words with a line of a Document,
 * contradicted when it also has a number the line doesn't, and otherwise unsupported.
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const SUPPORTED = "Spring tides happen at new and full moon.";
const UNSUPPORTED = "Penguins nest on the harbour cliffs.";
const CONTRADICTED = "Harbours publish the times of high water every 6 months.";
const BLANK = "This line asks the model for a blank reply.";
const LIGHTHOUSES = "Lighthouses guide ships past rocks at night.";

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

/** Launches with the own-AI stand-in and the Tides PDF to check against. */
async function launchWithTides() {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const claude = await installOwnAiDriverShim(ownBin);
  const running = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(running.window);
  await dismissChatSetup(running.window);
  await connectOwnAiStandIn(running.window);
  return running;
}

/** A new Mind with one paragraph of these sentences, once the Tides PDF is added. */
async function mindWithSentences(window: Page, sentences: readonly string[]) {
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(sentences.join(" "));
  const line = editor.locator(":scope > p").first();
  await expect(line).toHaveText(sentences.join(" "));
  return { editor, line };
}

/** Selects from the line's first words to its last, with the mouse, and runs Check against Documents. */
async function checkAll(
  window: Page,
  line: Locator,
  first: string,
  last: string,
  _action: string,
  language: "en" | "zh-CN" = "en",
) {
  await slideSelect(window, line, first, { line, words: last });
  await checkSelectionOnOwnAi(window, language);
}

const marks = (window: Page) => window.getByTestId("claim-mark");

/** A journal article's record, as its Cite as panel would set it: a paper, so the Mind cites a work. */
const PAPER_RECORD: ReferencePatch = {
  type: "article-journal",
  title: "Tides and the Moon",
  authors: [{ family: "Bowler", given: "Diana E." }],
  issued: "2010",
  containerTitle: "Ocean Review",
};

/** Sets a Document's reference record, as its "Cite as" panel would. */
const setRecord = (window: Page, documentId: string, patch: ReferencePatch) =>
  window.evaluate(
    ([id, fields]) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateReference(
        id,
        fields,
      ),
    [documentId, patch] as const,
  );

test("Check against Documents on two sentences with no Citation: one is supported and its Citation is added, the other is marked unsupported", async () => {
  const { app, window } = await launchWithTides();
  const { editor, line } = await mindWithSentences(window, [SUPPORTED, UNSUPPORTED]);
  await setWindowSize(app, window, 1440, 900);
  // Before any check the card's line under its head counts them (#3840).
  await expect((await checkCard(window)).getByTestId("check-card-line")).toContainText(
    "2 sentences",
  );

  await checkAll(window, line, "Spring tides", "harbour cliffs.", "check-against-documents");

  await expect(marks(window)).toHaveCount(2, { timeout: 30_000 });
  // This test is about where both marks stand: the ✓ shows with every result (#3358).
  await showEveryCheckResult(window);
  const supported = marks(window).and(window.locator('[data-check="supported"]'));
  const unsupported = marks(window).and(window.locator('[data-check="unsupported"]'));
  await expect(supported).toHaveAttribute("data-addable", "true", { timeout: 30_000 });
  await expect(supported).toHaveAccessibleName("Sentence check: Supported");
  await expect(unsupported).toHaveAccessibleName("Sentence check: Needs a look · Not found");
  // Each mark sits in the margin, right of the text. The two sentences start on one line, so
  // their marks stand side by side on it, the second 4px after the first (#2277).
  // A mark's entrance slides it 4px in, so its box holds still only once that ends.
  await window.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running"),
  );
  const lineBox = await line.boundingBox();
  const supportedBox = await supported.boundingBox();
  const unsupportedBox = await unsupported.boundingBox();
  expect(supportedBox?.x ?? 0).toBeGreaterThan((lineBox?.x ?? 0) + (lineBox?.width ?? 0));
  expect(Math.abs((unsupportedBox?.y ?? 0) - (supportedBox?.y ?? 0))).toBeLessThanOrEqual(1);
  expect(unsupportedBox?.x ?? 0).toBeGreaterThan(supportedBox?.x ?? 0);
  const gap = (unsupportedBox?.x ?? 0) - ((supportedBox?.x ?? 0) + (supportedBox?.width ?? 0));
  expect(gap).toBeGreaterThanOrEqual(4 - 1.5);
  expect(gap).toBeLessThanOrEqual(4 + 1.5);
  // The unsupported sentence is washed; the badge's card counts both, each once by its state.
  expect((await line.locator(".claim-wash--unsupported").allInnerTexts()).join("")).toBe(
    UNSUPPORTED,
  );
  await expect((await checkCard(window)).getByTestId("health-look")).toContainText(
    "1 needs a look",
  );
  // The supported one cites nothing yet: it is the one that can be cited (#3358).
  await expect((await checkCard(window)).getByTestId("health-notYetCited")).toContainText(
    "1 can be cited",
  );
  await screenshot(window, "check-results-en");

  // The unsupported sentence's card says where it looked.
  await pointAndClick(window, unsupported);
  const card = window.getByTestId("claim-card");
  await expect(card.getByTestId("claim-badge")).toHaveText("Needs a look · Not found");
  await expect(card.getByTestId("claim-nothing")).toHaveText("No passage found in “All Documents”");
  await window.keyboard.press("Escape");
  await expect(card).toBeHidden();

  // The supported one shows the Passage found, and adds it as the sentence's Citation in one click.
  await markShownFor(window, supported);
  await pointAt(window, supported);
  await expect(card.getByTestId("claim-badge")).toHaveText("Supported");
  await expect(card.getByTestId("claim-quote")).toHaveText(
    "Spring tides happen at new moon and at full moon.",
  );
  await screenshot(window, "check-supported-card-en");
  await pointAndClick(window, card.getByTestId("claim-add-citation"));

  const citation = line.getByTestId("citation");
  await expect(citation).toHaveAttribute("data-check", "found");
  await expect(marks(window)).toHaveCount(1);
  // ⌘Z takes it back in one step: the check's mark returns; ⌘⇧Z adds the Citation again.
  await window.keyboard.press("ControlOrMeta+z");
  await expect(citation).toHaveCount(0);
  await expect(supported).toBeVisible();
  await window.keyboard.press("ControlOrMeta+Shift+z");
  await expect(citation).toHaveAttribute("data-check", "found");
  await expect(line).toHaveText(`${SUPPORTED.slice(0, -1)}1. ${UNSUPPORTED}`);
  await expect(marks(window)).toHaveCount(1);
  // A Citation found is no verdict (#2831): the sentence, now cited, waits for a check of its own,
  // and no row counts its Citation.
  await expect((await checkCard(window)).getByTestId("health-toCheck")).toContainText(
    "1 not checked yet",
  );
  await expect((await checkCard(window)).getByTestId("health-supported")).toHaveCount(0);
  await expect((await checkCard(window)).getByTestId("health-found")).toHaveCount(0);

  // Editing the unsupported sentence makes its check need a re-check; Check again checks it.
  await slideSelect(window, line, "Penguins");
  await window.keyboard.type("Gulls");
  await expect(marks(window)).toHaveAttribute("data-check", "needs-recheck");
  // Its Citation's check stands for the supported sentence, which has no mark now; the edited one is to check too.
  await expect((await checkCard(window)).getByTestId("check-card-changed")).toHaveText(
    "1 sentence changed since its check",
  );
  await expect((await checkCard(window)).getByTestId("health-toCheck")).toContainText(
    "2 not checked yet",
  );
  await screenshot(window, "check-recheck-en");
  // The check card opens down from the badge at the Note's top right, over the Note's first lines (#3677): it closes first.
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("check-card")).toHaveCount(0);
  await pointAndClick(window, marks(window));
  await expect(card.getByTestId("claim-reason")).toHaveText(
    "The sentence has changed since it was checked.",
  );
  await pointAndClick(window, card.getByTestId("claim-check-again"));
  await expect(marks(window)).toHaveAttribute("data-check", "unsupported", { timeout: 30_000 });
  await expect((await checkCard(window)).getByTestId("health-look")).toContainText(
    "1 needs a look",
  );
  await expect(editor).toContainText("Gulls nest on the harbour cliffs.");
});

test("a mark draws a result only as its margin shows it: a Supported one never shows while every result is hidden, and one that needs a look comes in with its entrance", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithSentences(window, [SUPPORTED, UNSUPPORTED]);
  await setWindowSize(app, window, 1440, 900);
  await expect(window.locator("html")).toHaveAttribute("data-motion", "on");
  // Every state each mark is drawn in, from before the check to its result.
  await window.evaluate(() => {
    const drawn: { check?: string; quiet: boolean; entering: boolean }[] = [];
    (globalThis as unknown as { marksDrawn: typeof drawn }).marksDrawn = drawn;
    new MutationObserver(() => {
      for (const mark of document.querySelectorAll<HTMLElement>('[data-testid="claim-mark"]'))
        drawn.push({
          check: mark.dataset.check,
          quiet: mark.dataset.quiet !== undefined,
          entering: mark.classList.contains("margin-check--reveal"),
        });
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-check", "data-quiet", "class", "aria-label"],
    });
  });

  await checkAll(window, line, "Spring tides", "harbour cliffs.", "check-against-documents");

  await expect(marks(window).and(window.locator('[data-check="supported"]'))).toHaveAttribute(
    "data-quiet",
    "true",
    { timeout: 30_000 },
  );
  await expect(
    marks(window).and(window.locator('[data-check="unsupported"]')),
  ).toHaveAccessibleName("Sentence check: Needs a look · Not found");
  const drawn = await window.evaluate(
    () =>
      (
        globalThis as unknown as {
          marksDrawn: { check?: string; quiet: boolean; entering: boolean }[];
        }
      ).marksDrawn,
  );
  expect(drawn.filter((mark) => mark.check === "supported" && !mark.quiet)).toEqual([]);
  expect(drawn.find((mark) => mark.check === "unsupported")).toEqual({
    check: "unsupported",
    quiet: false,
    entering: true,
  });
});

test("Find sources… waits in the card's one ⋯, once, whether or not the Mind cites a paper or book", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithSentences(window, [SUPPORTED, UNSUPPORTED]);
  await setRecord(window, await documentIdOf(window, "Tides"), PAPER_RECORD);
  await setWindowSize(app, window, 1440, 900);
  await checkAll(window, line, "Spring tides", "harbour cliffs.", "check-against-documents");
  await expect(marks(window)).toHaveCount(2);
  const supported = marks(window).and(window.locator('[data-check="supported"]'));
  const unsupported = marks(window).and(window.locator('[data-check="unsupported"]'));
  const card = window.getByTestId("claim-card");

  // Before the Mind cites the paper, Find sources is in the ⋯ and on no button.
  await pointAndClick(window, unsupported);
  await expect(card.getByTestId("check.findSources")).toHaveCount(0);
  const before = await openCardMenu(window, card);
  await expect(before.getByTestId("check.findSources")).toHaveCount(1);
  await expect(before.getByTestId("check.findSources")).toHaveText("Find sources…");
  await window.keyboard.press("Escape");
  await window.keyboard.press("Escape");
  await expect(card).toBeHidden();

  // A Citation of the paper makes the Mind one that cites a work: still once, in the ⋯ (#2869).
  await markShownFor(window, supported);
  await pointAndClick(window, supported);
  await pointAndClick(window, card.getByTestId("claim-add-citation"));
  await expect(line.getByTestId("citation")).toHaveAttribute("data-check", "found");
  await pointAndClick(window, unsupported);
  await expect(card.locator(".citation-card-actions").getByText("Find sources")).toHaveCount(0);
  const after = await openCardMenu(window, card);
  await expect(after.getByTestId("check.findSources")).toHaveCount(1);
  await app.close();
});

test("On the own-AI path, the selection menu formats and comments only, and ⌘K has Check against Documents and no Find support", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithSentences(window, [SUPPORTED, UNSUPPORTED]);
  await setWindowSize(app, window, 1440, 900);

  await slideSelect(window, line, "Spring tides", { line, words: "harbour cliffs." });

  const menu = window.getByTestId("selection-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("selection-action-find-support")).toHaveCount(0);
  await expect(menu.getByTestId("selection-action-check-against-documents")).toHaveCount(0);

  await window.getByTestId("sidebar-search").click();
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("Check against Documents");
  const palette = window.getByTestId("palette");
  await expect(palette.locator('[data-key="command:check.againstDocuments"]')).toContainText(
    "Check against Documents",
  );
  await expect(palette.getByText("Find support", { exact: true })).toHaveCount(0);
  await window.keyboard.press("Escape");
  await app.close();
});

test("a card opened while its sentence is still checking stays open when the result arrives, until Esc, and a click after it opens it again", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithSentences(window, [UNSUPPORTED]);
  await setWindowSize(app, window, 1440, 900);
  const holdFile = join(scenarioDir, "hold-checking-card");
  const readyFile = join(scenarioDir, "ready-checking-card");
  await writeFile(holdFile, "hold");
  await writeOwnAiCheckConfig(scenarioDir, { holdFile, readyFile });
  await checkAll(window, line, "Penguins", "harbour cliffs.", "check-against-documents");

  // Clicked while it checks, its card opens.
  await expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true);
  const checking = marks(window).and(window.locator('[data-check="checking"]'));
  await expect(checking).toHaveCount(1);
  await pointAndClick(window, checking);
  const card = window.getByTestId("claim-card");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-check", "checking");
  await rm(holdFile, { force: true });

  // The result arriving keeps the card open, showing it.
  const unsupported = marks(window).and(window.locator('[data-check="unsupported"]'));
  await expect(unsupported).toHaveCount(1, { timeout: 30_000 });
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-check", "unsupported");
  await expect(card.getByTestId("claim-badge")).toHaveText("Needs a look · Not found");
  await expect(card.getByTestId("claim-nothing")).toHaveText("No passage found in “All Documents”");

  // Esc closes it; a click after the check opens it again, and Esc closes that too.
  await window.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await pointAndClick(window, unsupported);
  await expect(card).toHaveAttribute("data-check", "unsupported");
  await expect(card.getByTestId("claim-badge")).toHaveText("Needs a look · Not found");
  await window.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await app.close();
});

test("In Chinese and a narrow window: Check against Documents marks a contradiction and a sentence it couldn't check", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithSentences(window, [CONTRADICTED, BLANK]);
  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 900, 720);
  await expect((await checkCard(window)).getByTestId("check-card-line")).toContainText("共 2 句");

  // Check the contradicted sentence first so it lands as Contradicted, then check BLANK under an
  // own-AI failure so the second sentence lands as Not checked (couldn't complete the check).
  await slideSelect(window, line, "Harbours publish", { line, words: "6 months." });
  await screenshot(window, "check-menu-zh-narrow");
  await checkSelectionOnOwnAi(window, "zh-CN");

  const contradicted = marks(window).and(window.locator('[data-check="contradicted"]'));
  await expect(contradicted).toBeVisible({ timeout: 30_000 });

  await writeOwnAiCheckConfig(scenarioDir, { mode: "error" });
  await slideSelect(window, line, "This line", { line, words: "blank reply." });
  await checkSelectionOnOwnAi(window, "zh-CN");

  const notChecked = marks(window).and(window.locator('[data-check="not-checked"]'));
  // A sentence not checked keeps its quiet grey ring (#3358).
  await expect(notChecked).toBeVisible({ timeout: 30_000 });
  // In a narrow Mind the mark moves into the text, at its sentence's end.
  const lineBox = await line.boundingBox();
  const markBox = await contradicted.boundingBox();
  expect(markBox?.x ?? 0).toBeGreaterThanOrEqual(lineBox?.x ?? 0);
  expect((markBox?.x ?? 0) + (markBox?.width ?? 0)).toBeLessThanOrEqual(
    (lineBox?.x ?? 0) + (lineBox?.width ?? 0),
  );
  expect((await line.locator(".claim-wash--contradicted").allInnerTexts()).join("")).toBe(
    CONTRADICTED,
  );
  await expect((await checkCard(window)).getByTestId("health-look")).toContainText("1 句需要留意");
  await expect((await checkCard(window)).getByTestId("health-toCheck")).toContainText("1 句未核对");
  await screenshot(window, "check-results-zh-narrow");
  // In a narrow window the card covers the margin: Esc puts it away.
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("check-card")).toHaveCount(0);

  await pointAndClick(window, contradicted);
  const card = window.getByTestId("claim-card");
  await expect(card.getByTestId("claim-badge")).toHaveText("需要留意：与文档矛盾");
  await expect(card.getByTestId("claim-says")).toContainText(
    "Harbours publish the times of high water every 12 months.",
  );
  await expect(card.getByTestId("claim-quote")).toHaveText(
    "Harbours publish the times of high water every 12 months.",
  );
  await screenshot(window, "check-contradicted-card-zh-narrow");
  await window.keyboard.press("Escape");

  await pointAndClick(window, (await checkCard(window)).getByTestId("health-toCheck"));
  await expect(card.getByTestId("claim-reason")).toHaveText("无法完成核对，请稍后重新核对。");
  await expect(card.getByTestId("claim-check-again")).toHaveText("重新核对");

  // Each row of the badge's card moves to its sentence.
  await window.keyboard.press("Escape");
  await pointAndClick(window, (await checkCard(window)).getByTestId("health-toCheck"));
  await expect(window.getByTestId("mind-editor")).toBeFocused();
});

test("A supported sentence's card names the Document as it is named now, after a rename in IncarnaMind", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithSentences(window, [SUPPORTED]);
  await setWindowSize(app, window, 1440, 900);
  await checkAll(window, line, "Spring tides", "full moon.", "check-against-documents");
  const supported = marks(window).and(window.locator('[data-check="supported"]'));
  await expect(supported).toHaveCount(1, { timeout: 30_000 });
  const card = window.getByTestId("claim-card");
  await markShownFor(window, supported);
  await pointAt(window, supported);
  await expect(card.getByTestId("claim-where")).toHaveText(/^Tides · /);

  // The quote opens the Document at it, whose header renames it.
  await pointAndClick(window, card.getByTestId("claim-open-quote"));
  const viewerTitle = window.getByTestId("viewer-title");
  await expect(viewerTitle).toHaveText("Tides");
  await expect(window.getByTestId("pdf-page-number")).toHaveValue("2");
  await viewerTitle.dblclick();
  const field = window.getByTestId("viewer-title-rename");
  await expect(field).toBeFocused();
  await field.fill("Tides of the coast");
  await window.keyboard.press("Enter");
  await expect(viewerTitle).toHaveText("Tides of the coast");

  await markShownFor(window, supported);
  await pointAt(window, supported);
  await expect(card.getByTestId("claim-where")).toHaveText(/^Tides of the coast · /);
});

const PENGUINS_A = "Penguins nest on a harbour cliffs.";
const HARBOURS_A = "Harbours publish a times of high water every 6 months.";

/** A Note with "the" changed to "a" in each sentence that has it, by an AI, waiting for the User. */
async function mindWithWaitingChanges(window: Page, sentences: readonly string[]) {
  const { line } = await mindWithSentences(window, sentences);
  const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
  const doc = new Y.Doc();
  const firstLine = () => {
    const block = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
    const text = block instanceof Y.XmlElement ? block.get(0) : null;
    return text instanceof Y.XmlText ? text : null;
  };
  await expect
    .poll(async () => {
      const state = await window.evaluate(
        async (id) =>
          Array.from(
            (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.openMind(id))
              .state,
          ),
        mindId,
      );
      Y.applyUpdate(doc, Uint8Array.from(state));
      return firstLine()?.toString();
    })
    .toBe(sentences.join(" "));
  const text = firstLine();
  if (!text) throw new Error("The Note's first line has no text.");
  const before = Y.encodeStateVector(doc);
  doc.transact(() => {
    const words = text.toString();
    const at = [...words.matchAll(/ the /g)].map(({ index }) => index + 1);
    for (const from of at.reverse()) {
      const change = {
        id: `change-${from}`,
        request: `request-${from}`,
        target: targetHash("the"),
      };
      text.insert(from + "the".length, "a", { [PROPOSAL_INSERT_MARK]: change });
      text.format(from, "the".length, { [PROPOSAL_DELETE_MARK]: change });
      recordProposalRequest(doc, change.request, {
        source: "outside-agent",
        agent: "Research assistant",
        pairingId: "research-assistant",
        createdAt: "2026-12-22T00:00:00.000Z",
      });
    }
  });
  const update = Array.from(Y.encodeStateAsUpdate(doc, before));
  doc.destroy();
  await window.evaluate(
    ({ id, bytes }) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
        id,
        Uint8Array.from(bytes),
      ),
    { id: mindId, bytes: update },
  );
  await expect(line.locator("ins.proposal-insert")).toHaveText(["a", "a"]);
  return { line };
}

/** The same changes tracked by someone in a Word file, opened as a Note. */
async function mindWithTheirChanges(
  app: ElectronApplication,
  window: Page,
  sentences: readonly string[],
) {
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  let id = 0;
  const runs = sentences.map((sentence, index) => {
    const space = index < sentences.length - 1 ? " " : "";
    const [before, after] = sentence.split(" the ");
    if (after === undefined) return run(`${sentence}${space}`);
    id += 2;
    return `${run(`${before} `)}${tracked("del", id - 1, "Dana Kim", "the")}${tracked("ins", id, "Dana Kim", "a")}${run(` ${after}${space}`)}`;
  });
  const path = join(sources, "Tide notes.docx");
  await writeFile(path, wordFile({ body: paragraph(runs.join("")) }));
  await interceptOpenDialog(app, path);
  const dialog = await importWordFromMenu(window);
  await dialog.getByTestId("word-import-add-original").uncheck();
  await dialog.getByTestId("word-import-confirm").click();
  await expect(dialog).toBeHidden();
  const line = window.getByTestId("mind-editor").locator(":scope > p").first();
  await expect(line.locator("ins.proposal-insert")).toHaveText(["a", "a"]);
  return { line };
}

// protects=a check reads a Word file's tracked changes as if accepted, and asks for no decision on them first (#4978); fails_when=a sentence someone changed gets no result, or the card asks the User to decide the changes before checking
test("A check reads someone's tracked changes in a Word file as accepted", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithTheirChanges(app, window, [SUPPORTED, UNSUPPORTED, CONTRADICTED]);
  await setWindowSize(app, window, 1440, 900);

  await checkAll(window, line, "Spring tides", "6 months.", "check-against-documents");

  await expect(marks(window)).toHaveCount(3, { timeout: 30_000 });
  for (const result of ["supported", "unsupported", "contradicted"])
    await expect(marks(window).and(window.locator(`[data-check="${result}"]`))).toHaveCount(1, {
      timeout: 30_000,
    });
  await expect(window.getByTestId("checks-waiting")).toHaveCount(0);
  await expect(line.locator("ins.proposal-insert")).toHaveText(["a", "a"]);
  await screenshot(window, "check-their-changes-en");
});

test("A check reads the text as it stands and guides the User to decide waiting changes first, with no Accept all and check, in English and Chinese", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithWaitingChanges(window, [SUPPORTED, UNSUPPORTED, CONTRADICTED]);
  await setWindowSize(app, window, 1440, 900);

  await checkAll(window, line, "Spring tides", "6 months.", "check-against-documents");

  const waiting = window.getByTestId("checks-waiting");
  await expect(waiting).toContainText("Decide the waiting changes before checking.");
  await expect(waiting.getByTestId("checks-accept-and-check")).toHaveCount(0);
  const goTo = waiting.getByTestId("checks-go-to-waiting");
  await expect(goTo).toHaveText("Go to first change");
  await expect(marks(window)).toHaveCount(1);
  await expect(marks(window)).toHaveAttribute("data-check", "supported");
  await screenshot(window, "check-waiting-en");
  await setLanguage(window, "zh-CN");
  await expect(waiting).toContainText("请先处理待处理的修订，再进行核对。");
  await expect(goTo).toHaveText("前往第一处修订");
  await screenshot(window, "check-waiting-zh");

  await motionSettled(window);
  await pointAndClick(window, goTo);
  await expect(window.getByTestId("check-card")).toHaveCount(0);
  await expect(window.getByTestId("change-bar").getByTestId("change-accept")).toBeVisible();
});

/**
 * Starts noting, every frame, where the element with this test id is, once the
 * card it is in has grown from the badge; the reader gives back each place seen.
 */
async function notePlaces(window: Page, testId: string) {
  await window.evaluate((id) => {
    const seen: { x: number; y: number }[] = [];
    (globalThis as { placesSeen?: typeof seen }).placesSeen = seen;
    const hooks = (globalThis as { incarnamindTestHooks?: { motionRunning(): number } })
      .incarnamindTestHooks;
    const look = () => {
      const box = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
      if (box && !hooks?.motionRunning()) seen.push({ x: box.x, y: box.y });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, testId);
  return () =>
    window.evaluate(
      () => (globalThis as { placesSeen?: { x: number; y: number }[] }).placesSeen ?? [],
    );
}

for (const [language, width] of [
  ["en", 1100],
  ["en", 1440],
  ["zh-CN", 1100],
  ["zh-CN", 1440],
] as const) {
  test(`Go to first change stays where it first showed while the counts fill in after the check (${language}, ${width}px)`, async () => {
    const { app, window } = await launchWithTides();
    if (language === "zh-CN") await setLanguage(window, language);
    const { line } = await mindWithWaitingChanges(window, [
      SUPPORTED,
      UNSUPPORTED,
      CONTRADICTED,
      LIGHTHOUSES,
    ]);
    await setWindowSize(app, window, width, 900);
    const places = await notePlaces(window, "checks-go-to-waiting");

    await checkAll(window, line, "Spring tides", "at night.", "check-against-documents", language);
    await expect(window.getByTestId("checks-go-to-waiting")).toBeVisible();
    await expect(window.getByTestId("check-card").getByTestId("health-look")).toBeVisible();
    await motionSettled(window);

    await expect.poll(async () => (await places()).length).toBeGreaterThan(0);
    const seen = await places();
    expect(seen.every(({ x, y }) => x === seen[0]?.x && y === seen[0]?.y)).toBe(true);
  });
}

test("Check against Documents on sentences that all have changes waiting sends nothing and guides to the first change; deciding them in the Note lets the check run", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithWaitingChanges(window, [UNSUPPORTED, CONTRADICTED]);
  await setWindowSize(app, window, 1440, 900);

  await checkAll(window, line, "Penguins", "6 months.", "check-against-documents");

  const waiting = window.getByTestId("checks-waiting");
  await expect(waiting).toContainText("Decide the waiting changes before checking.");
  await expect(waiting.getByTestId("checks-accept-and-check")).toHaveCount(0);
  await expect(marks(window)).toHaveCount(0);
  await expect(window.getByTestId("checks-problem")).toHaveCount(0);

  await motionSettled(window);
  await pointAndClick(window, waiting.getByTestId("checks-go-to-waiting"));
  await expect(window.getByTestId("check-card")).toHaveCount(0);
  await pointAndClick(window, window.getByTestId("change-bar").getByTestId("change-accept"));
  await pointAndClick(window, line.locator("del.proposal-delete").first());
  await pointAndClick(window, window.getByTestId("change-bar").getByTestId("change-accept"));
  await expect(line).toHaveText(`${PENGUINS_A} ${HARBOURS_A}`);

  await checkAll(window, line, "Penguins", "6 months.", "check-against-documents");
  await expect(marks(window)).toHaveCount(2, { timeout: 30_000 });
  await expect(marks(window).and(window.locator('[data-check="contradicted"]'))).toBeVisible({
    timeout: 30_000,
  });
  await expect(marks(window).and(window.locator('[data-check="unsupported"]'))).toBeVisible({
    timeout: 30_000,
  });
});

test("After the User accepts one change by hand and goes to another tab and back, Go to first change moves to the remaining waiting change", async () => {
  const { app, window } = await launchWithTides();
  const { line } = await mindWithWaitingChanges(window, [SUPPORTED, UNSUPPORTED, CONTRADICTED]);
  await setWindowSize(app, window, 1440, 900);
  await checkAll(window, line, "Spring tides", "6 months.", "check-against-documents");
  const waiting = window.getByTestId("checks-waiting");
  await expect(waiting).toContainText("Decide the waiting changes before checking.");
  // The check card opens down from the badge at the Note's top right, over the Note's first lines (#3677): it closes first.
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("check-card")).toHaveCount(0);

  await pointAndClick(window, line.locator("del.proposal-delete").first());
  await pointAndClick(window, window.getByTestId("change-bar").getByTestId("change-accept"));
  await expect(line.locator("ins.proposal-insert")).toHaveText(["a"]);
  await checkCard(window);
  await expect(waiting).toBeVisible();

  const tabs = window.getByTestId("tab-strip").getByRole("tab");
  await newMind(window);
  await expect(tabs).toHaveCount(2);
  await expect(waiting).toHaveCount(0);
  await pointAndClick(window, tabs.first());
  await expect(line).toContainText(PENGUINS_A);
  await expect(waiting).toContainText("Decide the waiting changes before checking.");

  await motionSettled(window);
  await pointAndClick(window, waiting.getByTestId("checks-go-to-waiting"));
  await expect(window.getByTestId("check-card")).toHaveCount(0);
  await pointAndClick(window, window.getByTestId("change-bar").getByTestId("change-accept"));
  await expect(line).toHaveText(`${SUPPORTED} ${PENGUINS_A} ${HARBOURS_A}`);
  await checkAll(window, line, "Spring tides", "6 months.", "check-against-documents");
  await expect(marks(window)).toHaveCount(3, { timeout: 30_000 });
  await expect(waiting).toHaveCount(0);
});
