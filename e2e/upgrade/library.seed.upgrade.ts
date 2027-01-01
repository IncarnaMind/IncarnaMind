/**
 * Fills three more profiles with the earlier release (see upgrade.yml): a large Library, for what
 * the first start after the update takes, and one per language with what that release's assistant
 * made, which this version only shows: a conversation and a Comparison table. From alpha.10 on there
 * is no assistant to make them: those profiles hold the Documents and the Note alone.
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  acceptPlainTextKeys,
  addDocuments,
  useLocalChatModel as connectLocalChatModel,
  dismissChatSetup,
  forceQuit,
  launchApp,
  newMind,
  setLanguage,
  setWindowSize,
} from "../app";
import { writeCorpus } from "./corpus";
import {
  LARGE,
  manifestPath,
  OLD_WORK,
  profileDirs,
  SNAPSHOTS,
  UPGRADE_ROOT,
  viaCore,
} from "./layout";
import { noteUpdate } from "./notes";
import { copyTree } from "./restore";

const WORK = join(UPGRADE_ROOT, "work");
const SETTLED = ["ready", "failed", "no-text", "unreadable"];

const unread = (window: Page) =>
  viaCore(
    window,
    async (core, settled) => {
      const documents = await core.listDocuments();
      return {
        documents: documents.length,
        reading: documents.filter(({ status }) => !settled.includes(status)).length,
      };
    },
    SETTLED,
  );

test("a large Library", async () => {
  test.setTimeout(90 * 60_000);
  const dirs = profileDirs(WORK, "large");
  await rm(join(WORK, "large"), { recursive: true, force: true });
  await mkdir(dirs.data, { recursive: true });
  await mkdir(dirs.home, { recursive: true });
  const added = await writeCorpus(dirs.added, {
    first: 20_000,
    count: LARGE.documents - LARGE.linked,
    lines: LARGE.lines,
  });
  await writeCorpus(dirs.linked[0], {
    first: 30_000,
    count: LARGE.linked,
    subfolders: 40,
    lines: LARGE.lines,
  });
  const { app, window } = await launchApp(dirs.data, { home: dirs.home });
  try {
    for (let at = 0; at < added.length; at += 50)
      await viaCore(
        window,
        (core, paths) => core.addDocuments(paths),
        added.slice(at, at + 50).map((file) => join(dirs.added, file.path)),
      );
    await viaCore(window, (core, folder) => core.addLinkedFolder(folder), dirs.linked[0]);
    await expect
      .poll(() => unread(window), { timeout: 80 * 60_000, intervals: [2_000] })
      .toEqual({ documents: LARGE.documents, reading: 0 });
    for (let at = 0; at < LARGE.notes; at++)
      await viaCore(
        window,
        async (core, [title, change]) => {
          const mind = await core.createMind({ title });
          await core.applyMindUpdate(mind.id, new Uint8Array(change));
          await core.closeMind(mind.id);
        },
        [
          `Weekly report ${at + 1}`,
          Array.from(
            noteUpdate(
              Array.from({ length: 12 }, (_, line) => ({
                runs: [{ text: `Week ${at + 1}, point ${line + 1}: the board asked for figures.` }],
              })),
            ),
          ),
        ] as const,
      );
    await app.close();
  } catch (error) {
    await forceQuit(app).catch(() => undefined);
    throw error;
  }
  await copyTree(join(WORK, "large"), join(SNAPSHOTS, "large"));
});

const SUPPLIERS: Record<string, string> = {
  "Corvane Agreement.txt":
    "Corvane Agreement.\nTermination notice: 90 days.\nLiability cap: 12 months of fees.\n",
  "Halvard MSA.txt":
    "Halvard MSA.\nTermination notice: 6 months.\nLiability cap: twice the annual fees.\n",
};

for (const language of ["en", "zh-CN"] as const) {
  const { profile, question, note } = OLD_WORK[language];
  test(`the old assistant's conversation and Comparison table, ${language}`, async () => {
    test.setTimeout(10 * 60_000);
    const dirs = profileDirs(WORK, profile);
    await rm(join(WORK, profile), { recursive: true, force: true });
    for (const folder of [dirs.data, dirs.home, dirs.added])
      await mkdir(folder, { recursive: true });
    const paths = [];
    for (const [name, text] of Object.entries(SUPPLIERS)) {
      paths.push(join(dirs.added, name));
      await writeFile(join(dirs.added, name), text);
    }
    const { app, window } = await launchApp(dirs.data, {
      home: dirs.home,
      // The earlier release's own options for its assistant, which this version's helper lacks.
      extraEnv: { INCARNAMIND_FAKE_CHAT: "1" },
      extraArgs: ["--incarnamind-test-assistant-panel"],
    });
    try {
      await setWindowSize(app, window, 1440, 860);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await connectLocalChatModel(window);
      await addDocuments(window, paths);
      await setLanguage(window, language);

      if (!(await viaCore(window, async (core) => "askInConversation" in core, null))) {
        await newMind(window, { title: true });
        await window.keyboard.type(note);
        await expect
          .poll(() => viaCore(window, async (core) => (await core.listMinds())[0]?.autoTitle, null))
          .toBe(note);
        await writeFile(manifestPath(profile), JSON.stringify({ cells: [], conversations: [] }));
        await app.close();
        await copyTree(join(WORK, profile), join(SNAPSHOTS, profile));
        return;
      }

      await window.keyboard.press("ControlOrMeta+j");
      await expect(window.getByTestId("composer-input")).toBeFocused();
      await window.keyboard.type(question);
      await window.keyboard.press("Enter");
      const answer = window.getByTestId("assistant-answer").last();
      await expect(answer).toHaveAttribute("data-status", "done", { timeout: 60_000 });

      await newMind(window, { title: true });
      await window.keyboard.type(note);
      await window.keyboard.press("Enter");
      await window.keyboard.type("/compare");
      await expect(window.getByTestId("slash-item-compare")).toBeVisible();
      await window.keyboard.press("Enter");
      const sheet = window.getByTestId("compare-sheet");
      await expect(sheet.getByTestId("compare-sheet-question").first()).toBeFocused();
      await window.keyboard.type("Termination notice");
      await window.keyboard.press("Enter");
      await window.keyboard.type("Liability cap");
      await sheet.getByTestId("compare-sheet-make").click();
      const table = window.getByTestId("comparison-table");
      const filled = table.locator('[data-testid="comparison-cell"][data-status="done"]');
      await expect(filled).toHaveCount(4, { timeout: 60_000 });
      await expect(table.getByTestId("comparison-progress")).toHaveCount(0, { timeout: 60_000 });
      await table.getByTestId("comparison-accept-all").click();
      await expect(table).not.toHaveAttribute("data-pending", "true");
      const cells = await filled.allInnerTexts();
      const conversations = await viaCore(
        window,
        async (core) =>
          Promise.all(
            (await core.listConversations()).map(async ({ id, title }) => ({
              id,
              title,
              messages: (await core.getConversation(id)).messages.length,
            })),
          ),
        null,
      );
      await writeFile(manifestPath(profile), JSON.stringify({ cells, conversations }, null, 1));
      await app.close();
    } catch (error) {
      await window
        .screenshot({ path: test.info().outputPath("failed.png") })
        .catch(() => undefined);
      await forceQuit(app).catch(() => undefined);
      throw error;
    }
    await copyTree(join(WORK, profile), join(SNAPSHOTS, profile));
  });
}
