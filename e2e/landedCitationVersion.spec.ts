import { mkdir, readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { formatDate } from "../src/shared/dates";
import { documentInAll, expectDocumentStatus, openAll } from "./all";
import {
  checkCard,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  focusSettled,
  launchApp,
  linkFolderFromSidebar,
  menuCommands,
  motionSettled,
  newMind,
  openDocumentAt,
  openDocumentMenu,
  pointAndClick,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * A reply added to the Note open in the editor, after the Document it cites
 * changed (#1869, #4285): its Citation keeps the version it quotes and needs
 * re-check. Its marker carries ↻, its card shows the cited words as they
 * changed, Keep citing the old version quiets it, and Update the sentence asks
 * the User's own AI in the Note's conversation to rewrite that sentence to the
 * new version (leaving the Citation stale if nothing changed, or reverting the
 * sentence, Citation and re-check state together on Undo). Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const OLD = "For the Supplier, the notice period is sixty (60) days.";
const NEW = "For the Supplier, the notice period is forty-five (45) days.";
const amendment = (clause: string) =>
  ["# Notice", "", clause, "", "# Termination", "", "Either party may end it in writing.", ""].join(
    "\n",
  );
const amendmentWithoutNotice = () =>
  ["# Termination", "", "Either party may end it in writing.", ""].join("\n");
const CHANGED = new Date("2026-10-21T12:00:00Z");
const page = (clause: string) =>
  [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Amendment</title></head><body><article>',
    "<h1>Amendment No. 2</h1>",
    "<p>This amendment changes the supply agreement between the Supplier and the Customer, and it takes effect on the first day of the month after both parties have signed it. Every other clause of the agreement stays as it was.</p>",
    "<h2>Notice</h2>",
    `<p>${clause}</p>`,
    "<p>The Customer may give notice in writing to the Supplier at its registered address, and a notice sent by post is treated as received two working days after it was posted.</p>",
    "<h2>Termination</h2>",
    "<p>Either party may end it in writing. The parties will settle any amounts due within thirty days of the end of the agreement, and the clauses on confidentiality and liability continue after it has ended.</p>",
    "</article></body></html>",
  ].join("");
const QUESTION = "What notice period does the Supplier give?";

const LANGUAGES = {
  en: {
    recheck: "Needs re-check",
    changedOn: (date: string) => `This Document changed on ${date}.`,
    words: "The cited words changed in the new version:",
    update: "Update the sentence",
    standsAlone: "This Citation stands alone, so there’s no sentence to update.",
    updated: "Now citing the new version",
    notUpdated: "The sentence wasn’t updated.",
    gone: "Its quote is no longer in the new version.",
    needsLook: "needs a look",
    needsAi: "Asking needs your AI",
    keep: "Keep citing the old version",
    kept: "Kept citing the old version",
    changedNotice: "The Document changed after this was cited.",
    fetchedAgain: "Fetched again on",
  },
  "zh-CN": {
    recheck: "需重新核对",
    changedOn: (date: string) => `此文档已于 ${date} 更新。`,
    words: "引文在新版本中有改动：",
    update: "更新这句话",
    standsAlone: "这条引用单独成段，没有可更新的句子。",
    updated: "已改为引用新版本",
    notUpdated: "未能更新这句话。",
    gone: "新版本中已找不到这条引文。",
    needsLook: "需要留意",
    needsAi: "提问需要你的 AI",
    keep: "继续引用旧版本",
    kept: "已继续引用旧版本",
    changedNotice: "此文档在被引用后有改动。",
    fetchedAgain: "你引用后于",
  },
} as const;

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
let claudeBin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  binDir = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
  claudeBin = await installOwnAiDriverShim(binDir);
});
test.afterEach(async () => {
  for (const dir of [dataDir, sources, binDir, scenarioDir]) {
    await removeDataFolder(dir);
  }
});

/** The version of its Document each Citation of the Note cites, in order. */
const quotedVersions = (editor: Locator) =>
  editor.evaluate((dom) => {
    const versions: unknown[] = [];
    (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
      if (node.type.name === "citation") versions.push(node.attrs.contentHash);
    });
    return versions;
  });

/** The version of the Document at `path` that is indexed, through the core's bridge. */
const contentHashOf = (window: Page, path: string) =>
  window.evaluate(async (wanted) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const found = (await bridge.listDocuments()).find((each) => each.path === wanted);
    // A version is the Document's once it is read: until then a Citation can't be looked for in it.
    return found?.status === "ready" ? found.contentHash : undefined;
  }, path);

const documentIdOf = (window: Page, path: string) =>
  window.evaluate(async (wanted) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listDocuments()).find((each) => each.path === wanted)?.id;
  }, path);

const documentIdByTitle = (window: Page, title: string) =>
  window.evaluate(async (wanted) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listDocuments()).find((each) => (each.title ?? "").includes(wanted))?.id;
  }, title);

/**
 * Waits until the core reads the Document's current version, so a Citation's quote can be looked
 * for in it: the version is the Document's before its text is.
 */
const untilRead = (window: Page, path: string) =>
  expect
    .poll(
      () =>
        window.evaluate(async (wanted) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const found = (await bridge.listDocuments()).find((each) => each.path === wanted);
          if (found?.status !== "ready") return false;
          const read = await bridge.readDocumentText(found.id);
          return read.contentHash === found.contentHash;
        }, path),
      { timeout: 15_000 },
    )
    .toBe(true);

/** The Citation in the Mind as stored: the version it quotes, its quote, and the version it was kept over. */
const storedCitation = (editor: Locator) =>
  editor.evaluate((dom) => {
    let found: Record<string, unknown> | null = null;
    (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
      if (node.type.name === "citation" && !found) found = { ...node.attrs };
    });
    const { contentHash, quote, keptOver } = (found ?? {}) as Record<string, unknown>;
    return { contentHash, quote, keptOver: keptOver ?? null };
  });

/** Shows the Citation's card by pointing at it, as a person does; it is put away first if it is already up. */
async function showCitationCard(window: Page, chip: Locator): Promise<Locator> {
  const card = window.getByTestId("citation-card");
  await expect(async () => {
    if ((await card.count()) > 0) {
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0, { timeout: 1000 });
    }
    await window.mouse.move(0, 0);
    await pointAt(window, chip);
    await expect(card).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  return card;
}

/** Seeds the Note with a Citation of the Document's current version via the outside stand-in. */
async function seedCitedInNote(window: Page, docId: string): Promise<void> {
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    entries: [
      {
        docId,
        quoteMatch: OLD,
        text: `${OLD} {{H}} Either party may end it in writing.`,
      },
    ],
  });
  await askNoteOwnAi(window, QUESTION);
  const chip = window.getByTestId("mind-editor").getByTestId("citation-chip");
  await expect(chip).toHaveAttribute("data-check", "found");
}

/** Waits for the Note's own-AI conversation to finish the latest turn. */
async function waitForLatestNoteTurn(window: Page, previousCount: number): Promise<string> {
  const mindId = await window.evaluate(
    () =>
      document.querySelector<HTMLElement>("[data-mind-id]")?.getAttribute("data-mind-id") ?? null,
  );
  let outcome = "none";
  await expect
    .poll(
      async () => {
        const res = await window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const convId = id ? await bridge.latestNoteConversation(id) : null;
          if (!convId) return { count: 0, outcome: "none" as string };
          const turns = await bridge.noteConversation(convId);
          return { count: turns.length, outcome: turns.at(-1)?.outcome ?? "none" };
        }, mindId);
        outcome = res.outcome;
        return res.count > previousCount && res.outcome !== "working" ? res.outcome : "pending";
      },
      { timeout: 30_000 },
    )
    .not.toBe("pending");
  await expect(window.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
  return outcome;
}

const noteTurnCount = (window: Page) =>
  window.evaluate(async () => {
    const mindId =
      document.querySelector<HTMLElement>("[data-mind-id]")?.getAttribute("data-mind-id") ?? null;
    if (!mindId) return 0;
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const convId = await bridge.latestNoteConversation(mindId);
    if (!convId) return 0;
    return (await bridge.noteConversation(convId)).length;
  });

/** A Note holding a Citation of a Document that changed before the reply was added: needs re-check. */
async function noteWithChangedSource(
  language: "en" | "zh-CN",
  size: [number, number],
  files: { library: string; file: string; make?: (clause: string) => string },
) {
  const make = files.make ?? amendment;
  await mkdir(files.library, { recursive: true });
  await writeFile(files.file, make(OLD));
  const { app, window } = await launchApp(dataDir, {
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await setWindowSize(app, window, size[0], size[1]);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setLanguage(window, language);
  await linkFolderFromSidebar(app, window, files.library);
  await expectReadyDocuments(window, 1);
  const allTab = window.getByTestId("library-tab");
  if ((await allTab.count()) > 0) {
    await allTab.hover();
    await allTab.locator("..").getByTestId("tab-close").click();
    await expect(allTab).toHaveCount(0);
  }
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor);
  const docId = await documentIdOf(window, files.file);
  if (!docId) throw new Error("The Document isn't indexed.");
  await seedCitedInNote(window, docId);
  const cited = await contentHashOf(window, files.file);
  if (cited === undefined) throw new Error("The Document has no contentHash.");
  await writeFile(files.file, make(NEW));
  await utimes(files.file, CHANGED, CHANGED);
  await expect.poll(() => contentHashOf(window, files.file), { timeout: 15_000 }).not.toBe(cited);
  await untilRead(window, files.file);
  const chip = editor.getByTestId("citation-chip");
  await expect(chip).toHaveAttribute("data-recheck", "true");
  return { app, window, editor, chip, cited, docId };
}

for (const language of ["en", "zh-CN"] as const) {
  const words = LANGUAGES[language];

  test(`a reply added after its Document changed keeps the version it quotes, needs re-check, and the User chooses (${language})`, async () => {
    test.setTimeout(180_000);
    const library = join(sources, "Library");
    await mkdir(library, { recursive: true });
    const file = join(library, "Amendment.md");
    await writeFile(file, amendment(OLD));
    const { app, window } = await launchApp(dataDir, {
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, language);
    try {
      await linkFolderFromSidebar(app, window, library);
      await expectReadyDocuments(window, 1);
      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await pointAndClick(window, editor);

      const docId = await documentIdOf(window, file);
      if (!docId) throw new Error("The Document isn't indexed.");
      await seedCitedInNote(window, docId);
      const cited = await contentHashOf(window, file);
      if (cited === undefined) throw new Error("The Document isn't indexed.");
      await screenshot(window, `1-answer-${language}`);

      // The file changes on disk: the clause now says forty-five days.
      await writeFile(file, amendment(NEW));
      await utimes(file, CHANGED, CHANGED);
      await expect.poll(() => contentHashOf(window, file), { timeout: 15_000 }).not.toBe(cited);
      await untilRead(window, file);
      const current = await contentHashOf(window, file);

      const chip = editor.getByTestId("citation-chip");
      await expect(chip).toHaveAttribute("data-check", "found");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await screenshot(window, `2-landed-${language}`);

      const card = window.getByTestId("citation-card");
      const showCard = async () => {
        if ((await card.count()) > 0) {
          await window.keyboard.press("Escape");
          await expect(card).toHaveCount(0);
        }
        await window.mouse.move(0, 0);
        await pointAt(window, chip);
        await expect(card).toBeVisible();
      };
      const undo = async () => {
        await focusSettled(window, editor);
        await window.keyboard.press("ControlOrMeta+z");
      };
      const undoLine = window.getByTestId("undo-line");

      // The card says it needs re-check, when the Document changed, and the cited words as they changed.
      await showCard();
      await expect(card.getByTestId("citation-badge")).toHaveText(words.recheck);
      // The day as this computer's time zone has it, as the app shows it.
      await expect(card.getByTestId("citation-changed-date")).toHaveText(
        words.changedOn(formatDate(CHANGED, language)),
      );
      await expect(card.getByTestId("citation-changed")).toContainText(words.words);
      const changed = card.getByTestId("citation-changed-words");
      await expect(changed.locator("del")).toHaveText("sixty (60)");
      await expect(changed.locator("ins")).toHaveText("forty-five (45)");
      await expect(card.getByTestId("citation-update")).toHaveText(words.update);
      await expect(card.getByTestId("citation-keep-old")).toHaveText(words.keep);
      await expect(card.getByTestId("citation-stands-alone")).toHaveCount(0);
      await screenshot(window, `3-card-${language}`);
      await test.info().attach(`citation-changed-1440-${language}`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
      // The card holds at a narrow window.
      await setWindowSize(app, window, 900, 820);
      await showCard();
      await expect(card.getByTestId("citation-update")).toBeVisible();
      await expect(card.getByTestId("citation-keep-old")).toBeVisible();
      await screenshot(window, `card-narrow-${language}`);
      await test.info().attach(`citation-changed-900-${language}`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
      await setWindowSize(app, window, 1440, 900);
      await showCard();

      // Keep citing the old version: quiet over this version, still citing the old one; Undo asks again.
      await pointAndClick(window, card.getByTestId("citation-keep-old"));
      await expect(card).toHaveCount(0);
      await expect(chip).not.toHaveAttribute("data-recheck", "true");
      await expect(undoLine).toContainText(words.kept);
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: current,
      });
      await screenshot(window, `4-kept-old-${language}`);
      await undo();
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect((await storedCitation(editor)).keptOver).toBeNull();
      await screenshot(window, `5-kept-undone-${language}`);

      // The Citation's right-click menu offers both choices too; Keep from it does the same.
      await window.mouse.move(0, 0);
      await pointAt(window, chip);
      await chip.click({ button: "right" });
      const menu = editor.getByTestId("citation").getByTestId("citation-actions");
      expect(await menuCommands(menu)).toEqual([
        "citation.open",
        "—",
        "citation.update",
        "citation.keepOld",
        "—",
        "citation.signOff",
        "—",
        "citation.remove",
      ]);
      await expect(menu.getByTestId("citation.keepOld")).toHaveText(words.keep);
      await pointAndClick(window, menu.getByTestId("citation.keepOld"));
      await expect(chip).not.toHaveAttribute("data-recheck", "true");
      expect((await storedCitation(editor)).keptOver).toBe(current);
      await undo();
      await expect(chip).toHaveAttribute("data-recheck", "true");

      // Update the sentence: asks the User's own AI in the Note's conversation; the sentence and
      // Citation update together to the new version, the Document opens beside at the new words,
      // and one Undo restores the old sentence, old Citation and re-check state together (#4285).
      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "update" });
      const turnsBefore = await noteTurnCount(window);
      await showCard();
      await pointAndClick(window, card.getByTestId("citation-update"));
      await expect(card).toHaveCount(0);
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(editor).toContainText("forty-five (45)");
      await expect(chip).toHaveCount(0);
      await screenshot(window, `6-updated-${language}`);

      // One Undo brings back the old sentence, the old version's Citation and the re-check state.
      await undo();
      await expect(editor).not.toContainText("forty-five (45)");
      await expect(editor).toContainText("sixty (60)");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await screenshot(window, `7-updated-undone-${language}`);

      // Update from the Citation's right-click menu asks the same way.
      const turnsAgain = await noteTurnCount(window);
      await window.mouse.move(0, 0);
      await pointAndClick(window, chip, { button: "right" });
      await pointAndClick(window, menu.getByTestId("citation.update"));
      expect(await waitForLatestNoteTurn(window, turnsAgain)).toBe("landed");
      await expect(editor).toContainText("forty-five (45)");
      await undo();
      await expect(chip).toHaveAttribute("data-recheck", "true");

      // A Citation alone in its paragraph offers no Update and says why, beside Keep old (#4637).
      await editor.evaluate((dom) => {
        const ed = (dom as unknown as { editor: Editor }).editor;
        const found: Record<string, unknown>[] = [];
        ed.state.doc.descendants((node) => {
          if (node.type.name === "citation" && found.length === 0) found.push({ ...node.attrs });
        });
        const [attrs] = found;
        if (!attrs) throw new Error("Missing stale Citation.");
        ed.commands.insertContentAt(0, {
          type: "paragraph",
          content: [{ type: "citation", attrs: { ...attrs, id: "c-stands-alone" } }],
        });
        const first = ed.state.doc.firstChild;
        if (
          first?.type.name !== "paragraph" ||
          first.textContent !== "" ||
          first.childCount !== 1
        ) {
          throw new Error(`Expected standalone Citation paragraph, got ${first?.toString()}`);
        }
      });
      await expect(editor.getByTestId("citation-chip")).toHaveCount(2);
      const aloneChip = editor.getByTestId("citation-chip").first();
      await expect(aloneChip).toHaveAttribute("data-recheck", "true");
      const aloneCard = await showCitationCard(window, aloneChip);
      await expect(aloneCard.getByTestId("citation-update")).toHaveCount(0);
      await expect(aloneCard.getByTestId("citation-keep-old")).toHaveText(words.keep);
      await expect(aloneCard.getByTestId("citation-stands-alone")).toHaveText(words.standsAlone);
    } finally {
      await app.close();
    }
  });

  test(`the check card counts a sentence whose Citation changed once, and the sentence's card shows the change (${language})`, async () => {
    test.setTimeout(180_000);
    const library = join(sources, "Library");
    const { app, window, editor, chip } = await noteWithChangedSource(language, [1440, 900], {
      library,
      file: join(library, "Amendment.md"),
    });
    try {
      // The reply's two sentences, the one under the changed Citation among them, are each counted once,
      // in the part that has the claims to check; there is no row of its own for the Citation.
      const card = await checkCard(window);
      const row = card.getByTestId("health-toCheck");
      await expect(row).toHaveAttribute("data-count", "2");
      await expect(card.getByTestId("health-changedSource")).toHaveCount(0);
      await pointAndClick(window, row);
      await expect(editor).toBeFocused();
      await window.keyboard.press("Escape");

      // Checked, the sentence's own card says the Document changed after it was cited.
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: [
          {
            match: "sixty (60)",
            verdict: "not found",
            explanation: "The Document now states forty-five (45) days.",
          },
        ],
      });
      await checkNote(window);
      const mark = window.getByTestId("claim-mark").first();
      await expect(mark).toHaveAttribute("data-check", "unsupported", { timeout: 60_000 });
      await expect(mark).toBeVisible();
      // The press opens no card: the check card opens down from the Note's top right, over the Note's first lines (#3677, #3794).
      await expect(window.getByTestId("check-card")).toHaveCount(0);
      await window.mouse.move(0, 0);
      await pointAt(window, mark);
      const claimCard = window.getByTestId("claim-card");
      await expect(claimCard).toBeVisible();
      await expect(claimCard.getByTestId("citation-changed-notice")).toContainText(
        words.changedNotice,
      );
      await window.keyboard.press("Escape");

      // Update the sentence, then take the rewrite back: the sentence that had a check shows its state.
      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "update" });
      const turnsBefore = await noteTurnCount(window);
      const citationCard = await showCitationCard(window, chip);
      await pointAndClick(window, citationCard.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(editor).toContainText("forty-five (45)");
      await focusSettled(window, editor);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).not.toContainText("forty-five (45)");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      // Checked against the new version already, its verdict stands over the old words: Unsupported.
      await expect(window.getByTestId("claim-mark").first()).toHaveAttribute(
        "data-check",
        "unsupported",
      );
    } finally {
      await app.close();
    }
  });

  test(`Update the sentence… on a quote that only moved switches the Citation and asks no model (${language})`, async () => {
    test.setTimeout(120_000);
    const library = join(sources, "Library");
    const file = join(library, "Amendment.txt");
    const make = (clause: string) =>
      ["Amendment No. 2", "", clause, "", "Either party may end it in writing.", ""].join("\n");
    const { app, window, editor, chip } = await noteWithChangedSource(language, [1440, 900], {
      library,
      file,
      make,
    });
    try {
      // The clause is back as it was, two lines further down: the quote moved and its words did not change.
      const current = await contentHashOf(window, file);
      await writeFile(file, ["Added above.", "", make(OLD)].join("\n"));
      await utimes(file, CHANGED, CHANGED);
      await expect.poll(() => contentHashOf(window, file), { timeout: 15_000 }).not.toBe(current);
      await untilRead(window, file);
      const before = await editor.locator("p").allTextContents();
      const turnsBefore = await noteTurnCount(window);
      const stale = await editor.evaluate((dom) => {
        const found: Record<string, unknown>[] = [];
        (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
          if (node.type.name === "citation") found.push({ ...node.attrs });
        });
        return found[0];
      });
      let card = await showCitationCard(window, chip);
      // Wait for useQuoteLook to settle on the moved quote before checking NoteHealth (not while pending).
      await expect(card.getByTestId("citation-changed-quote")).toBeVisible();
      await expect(card.getByTestId("citation-changed-words")).toHaveCount(0);
      // Force and await a full NoteHealth recount after useQuoteLook settled, then restore the text.
      await window.keyboard.press("Escape");
      const badge = window.getByTestId("note-head-badge").getByTestId("note-check");
      const baseCount = Number(((await badge.getAttribute("title")) ?? "").match(/^\d+/)?.[0] ?? 0);
      expect(baseCount).toBeGreaterThan(0);
      await editor.evaluate((dom) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(
          1,
          "The delivery schedule starts on Monday morning. ",
        );
      });
      await expect(badge).toHaveAttribute("title", new RegExp(`^${baseCount + 1}\\b`));
      // A quote that only moved is not counted as needing a look (#4285 B2).
      await expect(badge).not.toHaveAttribute("title", new RegExp(words.needsLook));
      await editor.evaluate((dom) => {
        (dom as unknown as { editor: Editor }).editor.commands.undo();
      });
      await expect(badge).toHaveAttribute("title", new RegExp(`^${baseCount}\\b`));
      await expect(badge).not.toHaveAttribute("title", new RegExp(words.needsLook));
      expect(await editor.locator("p").allTextContents()).toEqual(before);
      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      await expect(chip).not.toHaveAttribute("data-recheck", "true");
      // No rewrite was asked: the text is as it was, no turn started, and the line that stays is the switch's own.
      expect(await editor.locator("p").allTextContents()).toEqual(before);
      expect(await noteTurnCount(window)).toBe(turnsBefore);
      await expect(window.getByTestId("undo-message")).toContainText(words.updated);

      // Two quotes of that place side by side, both citing the old version: the one card they
      // share offers Update on each quote, and it switches that quote alone.
      await editor.evaluate((dom, attrs) => {
        const ed = (dom as unknown as { editor: Editor }).editor;
        const { tr, schema } = ed.state;
        tr.doc.descendants((node, pos) => {
          if (node.type.name !== "citation") return;
          const beside = { ...attrs, id: "c-same-place", quote: "period is sixty (60) days" };
          tr.setNodeMarkup(pos, undefined, attrs);
          tr.insert(pos + node.nodeSize, schema.nodes.citation?.create(beside) ?? []);
        });
        ed.view.dispatch(tr);
      }, stale);
      const shared = editor.getByTestId("citation-chip").filter({ visible: true });
      await expect(shared).toHaveCount(1);
      await expect(shared).toHaveAttribute("data-recheck", "true");
      await window.mouse.move(0, 0);
      await pointAt(window, shared);
      const group = window.getByTestId("citation-group-card");
      const waiting = group.locator('[data-testid="citation-group-quote"][data-recheck="true"]');
      await expect(waiting).toHaveCount(2);
      await screenshot(window, `moved-group-${language}`);
      const changed = await quotedVersions(editor);
      await pointAndClick(window, waiting.first().getByRole("button", { name: words.update }));
      await expect
        .poll(async () => {
          const now = await quotedVersions(editor);
          return now.map((each, at) => each === changed[at]);
        })
        .toEqual([false, true]);
      expect(await noteTurnCount(window)).toBe(turnsBefore);
    } finally {
      await app.close();
    }
  });

  test(`Update the sentence… in a window of one group keeps the Note in front, the new words one tab away (${language})`, async () => {
    test.setTimeout(180_000);
    const library = join(sources, "Library");
    const { app, window, editor, chip } = await noteWithChangedSource(language, [960, 760], {
      library,
      file: join(library, "Amendment.md"),
    });
    try {
      await expect(window.getByTestId("tab-groups")).toHaveAttribute("data-merged", "true");
      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "update" });
      const turnsBefore = await noteTurnCount(window);
      const card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(chip).toHaveCount(0);

      // The Note stays in front and its sentence follows the new words.
      await expect(editor).toBeVisible();
      await expect(editor).toContainText("forty-five (45)");
    } finally {
      await app.close();
    }
  });

  test(`a saved web page fetched again after it was cited says so, on the card and in the viewer, and the copy cited is kept (${language})`, async () => {
    test.setTimeout(180_000);
    let body = page(OLD);
    const server: Server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const home = await createDataFolder();
    const { app, window } = await launchApp(dataDir, {
      home,
      web: port,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await window.getByTestId("plus-menu").click();
      await window.getByTestId("plus-more").click();
      await window.getByTestId("plus-add-web-page").click();
      const dialog = window.getByTestId("add-web-page-dialog");
      await dialog.getByTestId("add-web-page-addresses").fill(`http://127.0.0.1:${port}/notice`);
      await dialog.getByTestId("add-web-page-confirm").click();
      await expect(dialog).toBeHidden();
      await expectDocumentStatus(window, "Amendment");

      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await pointAndClick(window, editor);
      const docId = await documentIdByTitle(window, "Amendment");
      if (!docId) throw new Error("The web page isn't indexed.");
      await seedCitedInNote(window, docId);
      const chip = editor.getByTestId("citation-chip");

      body = page(NEW);
      // Fetched again from its ⋯ in All, then close All to return to the Note.
      await openAll(window);
      const row = documentInAll(window, "Amendment");
      await openDocumentMenu(row);
      await pointAndClick(window, row.getByTestId("document.fetchAgain"));
      await window.getByTestId("library-tab").locator("..").getByTestId("tab-close").click();
      await expect(chip).toHaveAttribute("data-recheck", "true");

      const card = await showCitationCard(window, chip);
      await expect(card.getByTestId("citation-changed-date")).toContainText(words.fetchedAgain);
      await screenshot(window, `web-card-${language}`);
      await window.keyboard.press("Escape");

      // The card offers Update and Keep in place of Open; a click on the Citation opens the page
      // as it was cited, and one action there shows the copy fetched since (#2159).
      await pointAndClick(window, chip);
      const viewer = window.getByTestId("viewer");
      await expect(viewer.getByTestId("viewer-as-cited")).toContainText(
        language === "zh-CN" ? "引用时，" : "As cited,",
      );
      await expect(viewer.getByTestId("viewer-cited")).toContainText(OLD);
      await expect(viewer.getByTestId("viewer-cited")).not.toContainText(NEW);
      await screenshot(window, `web-viewer-${language}`);
      await pointAndClick(window, viewer.getByTestId("viewer-open-current"));
      await expect(viewer.getByTestId("viewer-as-cited")).toHaveCount(0);
      await expect(viewer.getByTestId("viewer-web-article")).toContainText(NEW);
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await removeDataFolder(home);
    }
  });

  // protects=#4392: where the AI reads Documents as files, Update the sentence on the User's words never shows the rewritten sentence as supported by the old version; fails_when=the request is refused for want of a new Citation, the sentence shows a check mark or an unflagged old Citation, or the Document beside it marks the new words with the old Citation
  test(`Update the sentence… where Documents are files leaves the rewritten sentence uncited and not checked (${language})`, async () => {
    test.setTimeout(240_000);
    const library = join(sources, "Library");
    const first = await noteWithChangedSource(language, [1440, 900], {
      library,
      file: join(library, "Amendment.md"),
    });
    await first.app.close();
    const { app, window } = await launchApp(dataDir, {
      ownAi: claudeBin,
      extraEnv: {
        INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir,
      },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      const editor = window.getByTestId("mind-editor");
      const chip = editor.getByTestId("citation-chip");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "update" });
      const turnsBefore = await noteTurnCount(window);
      const card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(editor).toContainText("forty-five (45)");
      await motionSettled(window);
      const shown = await chip.evaluateAll((chips) =>
        chips.map((each) => ({
          recheck: each.getAttribute("data-recheck"),
          check: each.getAttribute("data-check"),
          removing: each.closest("[data-proposal-kind], .proposal-delete") !== null,
        })),
      );
      const marks = await editor.locator("[data-claim-check]").count();
      test
        .info()
        .annotations.push({ type: "shown", description: JSON.stringify({ shown, marks }) });
      for (const each of shown) expect(each.recheck === "true" || each.removing).toBe(true);
      expect(marks).toBe(0);
      // The Document opened beside the Note shows the new words with no Citation's mark (#4392).
      await expect(window.getByTestId("viewer-quote-mark")).toHaveCount(0);
      await window.screenshot({ path: test.info().outputPath(`files-update-${language}.png`) });
    } finally {
      await app.close();
    }
  });

  test(`Update the sentence… keeps the Note in view beside the new words when the Document was open first (${language})`, async () => {
    test.setTimeout(180_000);
    const library = join(sources, "Library");
    await mkdir(library, { recursive: true });
    const file = join(library, "Amendment.md");
    await writeFile(file, amendment(OLD));
    const { app, window } = await launchApp(dataDir, {
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    await setWindowSize(app, window, 2560, 1440);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, language);
    try {
      await linkFolderFromSidebar(app, window, library);
      await expectReadyDocuments(window, 1);
      const documentId = await documentIdOf(window, file);
      if (documentId === undefined) throw new Error("The Document isn't indexed.");
      await openDocumentAt(window, { documentId });
      await expect(window.getByTestId("viewer")).toBeVisible();
      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await expect(editor).toBeVisible();
      await seedCitedInNote(window, documentId);
      const cited = await contentHashOf(window, file);
      if (cited === undefined) throw new Error("The Document isn't indexed.");
      await writeFile(file, amendment(NEW));
      await utimes(file, CHANGED, CHANGED);
      await expect.poll(() => contentHashOf(window, file), { timeout: 15_000 }).not.toBe(cited);
      await untilRead(window, file);
      const chip = editor.getByTestId("citation-chip");
      await expect(chip).toHaveAttribute("data-recheck", "true");

      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "update" });
      const turnsBefore = await noteTurnCount(window);
      const card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(chip).toHaveCount(0);

      // The Note and the Document are both in view, side by side.
      const viewer = window.getByTestId("viewer");
      await expect(editor).toBeVisible();
      await expect(viewer).toBeVisible();
      const [note, source] = await Promise.all([editor.boundingBox(), viewer.boundingBox()]);
      expect(
        note &&
          source &&
          (note.x + note.width <= source.x + 1 || source.x + source.width <= note.x + 1),
      ).toBe(true);
      await expect(editor).toContainText("forty-five (45)");
      await expect(editor.getByTestId("citation-chip")).toHaveCount(0);
      // Exact sentence text: no stray space before the full stop (#4285).
      const rewritten = await editor.evaluate((dom) => {
        const first = (dom as unknown as { editor: Editor }).editor.state.doc.firstChild;
        return first ? first.textBetween(0, first.content.size, " ", "").trim() : null;
      });
      expect(rewritten).toBe(`${NEW} Either party may end it in writing.`);

      // Undo restores the old sentence + old Citation + re-check state together.
      await focusSettled(window, editor);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).toContainText("sixty (60)");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });

      // Pipe + non-numeric bracket ("[sic] |") on the same line before the cited sentence:
      // core's echo adds U+2060 after "[" on pipe lines; Update still lands cleanly (#4285 B1).
      await editor.evaluate((dom) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(
          1,
          "He wrote [sic] | and so on. ",
        );
      });
      await expect(editor).toContainText("He wrote [sic] | and so on.");
      const turnsBeforePipe = await noteTurnCount(window);
      const pipeCard = await showCitationCard(window, chip);
      await pointAndClick(window, pipeCard.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBeforePipe)).toBe("landed");
      await expect(chip).toHaveCount(0);
      const rewrittenPipe = await editor.evaluate((dom) => {
        const first = (dom as unknown as { editor: Editor }).editor.state.doc.firstChild;
        return first
          ? first.textBetween(0, first.content.size, " ", "").replaceAll("\u2060", "").trim()
          : null;
      });
      expect(rewrittenPipe).toBe(
        `He wrote [sic] | and so on. ${NEW} Either party may end it in writing.`,
      );
    } finally {
      await app.close();
    }
  });

  test(`Update the sentence leaves the Citation stale and says so when own AI changes nothing, fails, or is stopped, and handles a removed clause (${language})`, async () => {
    test.setTimeout(180_000);
    const library = join(sources, "Library");
    const file = join(library, "Amendment.md");
    const { app, window, editor, chip, cited } = await noteWithChangedSource(
      language,
      [1440, 900],
      { library, file },
    );
    try {
      const notice = window.getByTestId("undo-message");

      // 1. AI changes nothing: Citation stays stale and plain notice says sentence was not updated.
      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "noop" });
      let turnsBefore = await noteTurnCount(window);
      let card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      await expect(editor).toContainText("sixty (60)");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await expect(notice).toContainText(words.notUpdated);

      // 2. Request fails: Citation stays stale and plain notice says sentence was not updated.
      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "fail" });
      turnsBefore = await noteTurnCount(window);
      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("failed");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await expect(notice).toContainText(words.notUpdated);

      // 3. Request stopped mid-run: Citation stays stale and plain notice says sentence was not updated.
      await writeOwnAiScenario(scenarioDir, {
        mode: "update-citation",
        updateMode: "gate",
        key: "stop-update",
      });
      turnsBefore = await noteTurnCount(window);
      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      await expect
        .poll(
          async () => {
            try {
              return (await readFile(join(scenarioDir, "stage.stop-update"), "utf8")).trim();
            } catch {
              return "";
            }
          },
          { timeout: 15_000 },
        )
        .toBe("update-waiting");
      // While the update request for this Citation is running, Update the sentence is not offered.
      const busyCard = await showCitationCard(window, chip);
      await expect(busyCard.getByTestId("citation-update")).toHaveCount(0);
      await pointAndClick(window, window.getByTestId("note-ask-stop"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("stopped");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await expect(notice).toContainText(words.notUpdated);

      // 4. AI attempts to delete the sentence via propose_changes: core refuses it, the sentence
      // and Citation stay untouched, and the plain notice says the sentence was not updated.
      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "delete" });
      turnsBefore = await noteTurnCount(window);
      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      const deleteReply = await window.evaluate(async () => {
        const mindId =
          document.querySelector<HTMLElement>("[data-mind-id]")?.getAttribute("data-mind-id") ??
          null;
        if (!mindId) return "";
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const convId = await bridge.latestNoteConversation(mindId);
        if (!convId) return "";
        return (await bridge.noteConversation(convId)).at(-1)?.reply ?? "";
      });
      expect(deleteReply).toMatch(/can’t delete the sentence|不能删去原句/);
      await expect(chip).toHaveAttribute("data-recheck", "true");
      await expect(editor).toContainText("sixty (60)");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await expect(notice).toContainText(words.notUpdated);

      // 4b. AI re-cites the new version without changing the sentence words: refused by core (#4285 B1).
      await writeOwnAiScenario(scenarioDir, { mode: "update-citation", updateMode: "recite-only" });
      turnsBefore = await noteTurnCount(window);
      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      await expect(editor).toContainText("sixty (60)");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await expect(notice).toContainText(words.notUpdated);

      // 4c. AI rewrites the neighbouring sentence as well: refused by core (#4285 B1).
      await writeOwnAiScenario(scenarioDir, {
        mode: "update-citation",
        updateMode: "neighbor-rewrite",
      });
      turnsBefore = await noteTurnCount(window);
      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      await expect(editor).toContainText("sixty (60)");
      await expect(editor).toContainText("Either party may end it in writing.");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await expect(notice).toContainText(words.notUpdated);

      // 4d. Person edits inside the cited sentence while Update waits, then AI re-cites only:
      // refused by core so the Citation never settles on the new version over the old number (#4285 B1).
      await writeOwnAiScenario(scenarioDir, {
        mode: "update-citation",
        updateMode: "gate-recite-only",
        key: "race-recite",
      });
      turnsBefore = await noteTurnCount(window);
      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      await expect
        .poll(
          async () => {
            try {
              return (await readFile(join(scenarioDir, "stage.race-recite"), "utf8")).trim();
            } catch {
              return "";
            }
          },
          { timeout: 15_000 },
        )
        .toBe("update-waiting");
      await focusSettled(window, editor);
      await editor.evaluate((dom) => {
        const ed = (dom as unknown as { editor: Editor }).editor;
        const text = ed.state.doc.textBetween(0, ed.state.doc.content.size, "\n", "\uFFFC");
        const idx = text.indexOf("days");
        if (idx >= 0) ed.commands.insertContentAt(idx + 1, "calendar ");
      });
      await expect(editor).toContainText("sixty (60) calendar days");
      await writeFile(join(scenarioDir, "step.race-recite"), "1");
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      await expect(editor).toContainText("sixty (60) calendar days");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await expect(notice).toContainText(words.notUpdated);

      // 5. Clause removed from the new version: Update the sentence is NOT offered (never deletes
      // the sentence, zero AI requests); the sentence stays as written, the Citation stays on the
      // old version saying the quote is no longer in the new version, and the Note counts it as
      // needing a look.
      const prevHash = await contentHashOf(window, file);
      await writeFile(file, amendmentWithoutNotice());
      await utimes(file, CHANGED, CHANGED);
      await expect.poll(() => contentHashOf(window, file), { timeout: 15_000 }).not.toBe(prevHash);
      await untilRead(window, file);
      turnsBefore = await noteTurnCount(window);
      card = await showCitationCard(window, chip);
      await expect(card.getByTestId("citation-update")).toHaveCount(0);
      await expect(card.getByTestId("citation-changed-quote")).toHaveText(words.gone);
      await expect(editor).toContainText("sixty (60)");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      expect(await noteTurnCount(window)).toBe(turnsBefore);
      const badge = window.getByTestId("note-head-badge").getByTestId("note-check");
      await expect(badge).toHaveAttribute("title", new RegExp(words.needsLook));

      // Put a second healthy Citation in a paragraph ABOVE the stale Citation and type/split
      // there: typing above shifts the stale Citation's position without re-rendering its own
      // paragraph, so a render-time position bug loses the count (#4285 B2).
      await window.keyboard.press("Escape");
      const feesFile = join(library, "Fees.md");
      const feesQuote = "The Supplier pays a 5% early-termination fee.";
      await writeFile(feesFile, `# Fees\n\n${feesQuote}\n`);
      await expectReadyDocuments(window, 2);
      await untilRead(window, feesFile);
      const feesDocId = await documentIdOf(window, feesFile);
      if (!feesDocId) throw new Error("Fees.md isn't indexed.");
      const countBeforeFees = Number(
        ((await badge.getAttribute("title")) ?? "").match(/^\d+/)?.[0] ?? 0,
      );
      expect(countBeforeFees).toBeGreaterThan(0);
      await editor.evaluate(
        async (dom, payload) => {
          const ed = (dom as unknown as { editor: Editor }).editor;
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const passages = await bridge.findPassages({
            text: payload.quote,
            mindId: null,
            scope: null,
          });
          const passage = passages.find((p) => p.documentId === payload.docId);
          if (!passage) throw new Error("Missing Fees passage.");
          const citedAttrs = await bridge.citePassage({
            passageId: passage.passageId,
            text: payload.quote,
          });
          if (!citedAttrs) throw new Error("Could not cite Fees passage.");
          ed.commands.insertContentAt(0, {
            type: "paragraph",
            content: [
              { type: "text", text: payload.quote },
              { type: "citation", attrs: { ...citedAttrs } },
            ],
          });
        },
        { docId: feesDocId, quote: feesQuote },
      );
      await expect(editor.getByTestId("citation-chip")).toHaveCount(2);
      const baseCount = countBeforeFees + 1;
      await expect(badge).toHaveAttribute("title", new RegExp(`^${baseCount}\\b`));
      await expect(badge).toHaveAttribute("title", new RegExp(words.needsLook));

      // Wait on NoteHealth's recounted sentence count (not time) so a slow recount cannot mask a bug.
      await editor.evaluate((dom) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(
          1,
          "The delivery schedule starts on Monday morning. ",
        );
      });
      await expect(badge).toHaveAttribute("title", new RegExp(`^${baseCount + 1}\\b`));
      await expect(badge).toHaveAttribute("title", new RegExp(words.needsLook));
      await editor.evaluate((dom) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, {
          type: "paragraph",
          content: [{ type: "text", text: "The billing cycle runs every thirty calendar days." }],
        });
      });
      await expect(badge).toHaveAttribute("title", new RegExp(`^${baseCount + 2}\\b`));
      await expect(badge).toHaveAttribute("title", new RegExp(words.needsLook));
      await editor.evaluate((dom) => {
        const ed = (dom as unknown as { editor: Editor }).editor;
        ed.commands.undo();
        ed.commands.undo();
      });
      await expect(badge).toHaveAttribute("title", new RegExp(`^${baseCount}\\b`));
      await expect(badge).toHaveAttribute("title", new RegExp(words.needsLook));
    } finally {
      await app.close();
    }
  });

  test(`Update the sentence refuses writes to another Note, recovers after discarding a queued Update, and keeps a rewrite committed before Stop (${language})`, async () => {
    test.setTimeout(240_000);
    const library = join(sources, "Library");
    const file = join(library, "Amendment.md");
    const { app, window, editor, chip, cited } = await noteWithChangedSource(
      language,
      [1440, 900],
      { library, file },
    );
    try {
      const notice = window.getByTestId("undo-message");

      // 1. M5: AI tries propose_changes on another shared Note during update-citation: refused.
      const { otherMindId, otherBytesBefore } = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const minds = await bridge.listMinds();
        const folderId = minds[0]?.folderId ?? null;
        const created = await bridge.createMind({ title: "Other Note", folderId });
        const [snap] = await bridge.readMindContents([created.id]);
        return { otherMindId: created.id, otherBytesBefore: snap?.state.length ?? 0 };
      });
      await writeOwnAiScenario(scenarioDir, {
        mode: "update-citation",
        updateMode: "other-note",
        otherMindId,
      });
      let turnsBefore = await noteTurnCount(window);
      let card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");
      const otherReply = await window.evaluate(async () => {
        const mindId =
          document.querySelector<HTMLElement>("[data-mind-id]")?.getAttribute("data-mind-id") ??
          null;
        if (!mindId) return "";
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const convId = await bridge.latestNoteConversation(mindId);
        if (!convId) return "";
        return (await bridge.noteConversation(convId)).at(-1)?.reply ?? "";
      });
      expect(otherReply).toMatch(
        /This request can only update the note whose citation was pressed|这次更新只能修改点击了引用的那篇笔记/,
      );
      const otherStateAfter = await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const [snap] = await bridge.readMindContents([id]);
        const bytes = new Uint8Array(snap?.state ?? []);
        return { length: bytes.length, ascii: new TextDecoder("latin1").decode(bytes) };
      }, otherMindId);
      expect(otherStateAfter.length).toBe(otherBytesBefore);
      expect(otherStateAfter.ascii).not.toContain("Hijacked other Note");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      await expect(notice).toContainText(words.notUpdated);

      // 2. M3: Press Update while another turn is running, discard the queued held Update,
      // then press Update again after the running turn finishes: key is released and Update runs.
      await writeOwnAiScenario(scenarioDir, {
        mode: "gate-before-first-word",
        key: "m3-hold",
      });
      turnsBefore = await noteTurnCount(window);
      const input = window.getByTestId("note-ask-input");
      await input.click();
      await input.fill("Hold conversation busy.");
      await window.keyboard.press("Enter");
      await expect
        .poll(
          async () => {
            try {
              return (await readFile(join(scenarioDir, "stage.m3-hold"), "utf8")).trim();
            } catch {
              return "";
            }
          },
          { timeout: 15_000 },
        )
        .toBe("before-first-word");

      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      const heldDiscard = window.getByTestId("note-column-discard").last();
      await expect(heldDiscard).toBeVisible({ timeout: 15_000 });
      await pointAndClick(window, heldDiscard);
      await expect(window.getByTestId("note-column-held")).toHaveCount(0);
      await writeFile(join(scenarioDir, "step.m3-hold"), "1");
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("landed");

      // 3. M4: Press Update again (proving M3 released the key), stop AFTER propose_changes
      // committed a valid rewrite: per ADR-0034 the rewrite stays applied, Citation settles on v2,
      // no false "The sentence wasn't updated." notice shows, and Undo reverts it cleanly.
      await writeOwnAiScenario(scenarioDir, {
        mode: "update-citation",
        updateMode: "gate-after-propose",
        key: "m4-stop",
      });
      turnsBefore = await noteTurnCount(window);
      card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      await expect
        .poll(
          async () => {
            try {
              return (await readFile(join(scenarioDir, "stage.m4-stop"), "utf8")).trim();
            } catch {
              return "";
            }
          },
          { timeout: 15_000 },
        )
        .toBe("after-propose");
      const stopButton = window.getByTestId("note-ask-stop");
      await expect(stopButton).toBeVisible();
      await pointAndClick(window, stopButton);
      expect(await waitForLatestNoteTurn(window, turnsBefore)).toBe("stopped");
      await expect(editor).toContainText("forty-five (45)");
      await expect(chip).toHaveCount(0);
      // The no-notice rule when a stopped turn already changed the sentence (`changed > 0`)
      // is pinned in tests/renderer/citationUpdate.test.ts.

      // Undo reverts the rewrite in one step back to sixty (60) and stale Citation.
      await editor.click();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).not.toContainText("forty-five (45)");
      await expect(editor).toContainText("sixty (60)");
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
    } finally {
      await app.close();
    }
  });

  test(`Update the sentence with no AI connected shows the connect line and does not switch the Citation (${language})`, async () => {
    test.setTimeout(180_000);
    const library = join(sources, "Library");
    const file = join(library, "Amendment.md");
    const { app, window, editor, chip, cited } = await noteWithChangedSource(
      language,
      [1440, 900],
      { library, file },
    );
    try {
      // Remove the connected own AI so no AI and no built-in model are set up.
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const { pairings } = await bridge.getAgents();
        for (const p of pairings) await bridge.disconnectAgent(p.id);
      });
      // Close any open viewer so we verify pressing Update opens nothing.
      const viewerTab = window.getByRole("tab").filter({ hasText: "Amendment" });
      if ((await viewerTab.count()) > 0) {
        await viewerTab.hover();
        await viewerTab.locator("..").getByTestId("tab-close").click();
      }

      const card = await showCitationCard(window, chip);
      await pointAndClick(window, card.getByTestId("citation-update"));
      await expect(card).toHaveCount(0);
      await expect(window.getByRole("alert")).toContainText(words.needsAi);
      await expect(chip).toHaveAttribute("data-recheck", "true");
      expect(await storedCitation(editor)).toEqual({
        contentHash: cited,
        quote: OLD,
        keptOver: null,
      });
      await expect(window.getByTestId("viewer")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
