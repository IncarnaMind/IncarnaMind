/**
 * Opens the profiles checked.seed.upgrade.ts left with this build, as a person who has pressed
 * Check for a month does after the update: what the window says of every result, before and after.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { drawnAlike } from "../../src/shared/drawnRadicals";
import { foldRadicals } from "../../src/shared/text";
import { forceQuit, launchApp, releaseReading, setWindowSize } from "../app";
import {
  askNoteOwnAi,
  ensureReplyOpen,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { openNote } from "./agents";
import { betterScanScript, CHECKED_PROFILES, drawnLines, truthOf, WORDS } from "./checkedLibrary";
import { manifestPath, profileDirs, SNAPSHOTS, UPGRADE_ROOT, viaCore } from "./layout";
import { type Manifest, takeManifest } from "./manifest";
import { pendingRereads } from "./pendingWork";
import { copyTree, restore } from "./restore";
import { type ShownChecks, type ShownItem, seeAll, seeHome, seeItem } from "./shownChecks";

const WORK = join(UPGRADE_ROOT, "work");
const REPORT = join(UPGRADE_ROOT, "upgrade-report.json");
const STILLS = process.env.INCARNAMIND_SCREENSHOTS;

async function reportChecked(profile: string, facts: Record<string, unknown>): Promise<void> {
  const kept = JSON.parse(await readFile(REPORT, "utf8").catch(() => "{}")) as Record<
    string,
    unknown
  >;
  kept[`${process.platform}:${profile}`] = facts;
  await writeFile(REPORT, JSON.stringify(kept, null, 1));
}

const unread = (window: Page) =>
  viaCore(
    window,
    async (core) =>
      (await core.listDocuments())
        .filter((each) => !["ready", "failed", "no-text", "unreadable"].includes(each.status))
        .map((each) => `${each.name}: ${each.status}`),
    null,
  );

/** The names of the Documents whose Passages say these words. */
const saying = (window: Page, words: string) =>
  viaCore(
    window,
    async (core, said) =>
      (await core.searchPassages(said))
        .filter(({ text }) => text.includes(said))
        .map(({ documentName }) => documentName),
    words,
  );

const alike = (text: string) => drawnAlike(foldRadicals(text));

/** The words the User left in a Note's box. */
const boxOf = (window: Page) => window.locator('[data-testid="note-ask-input"]:visible').first();

/** Whether a file still says these words as a sentence of their own, not run into the line above. */
function stands(on: string, said: string): boolean {
  for (let at = said.indexOf(on); at >= 0; at = said.indexOf(on, at + 1))
    if (/(^|[\s.!?。！？；;:：])$/u.test(said.slice(0, at))) return true;
  return false;
}

/** The results of a file's earlier check that aren't on it, of what it still says. */
function lostOf(before: ShownItem, after: ShownItem): string[] {
  const said = alike(after.read?.text ?? "");
  const kept = new Set(
    after.read?.marks.map((mark) => `${mark.id} ${mark.state} ${alike(String(mark.on))}`),
  );
  return (before.read?.marks ?? [])
    .filter((mark) => mark.name === "claimCheck")
    .map((mark) => ({ id: `${mark.id} ${mark.state}`, on: alike(String(mark.on)) }))
    .filter(
      ({ id, on }) =>
        // A bare "4." or "Total" isn't taken for a sentence any more.
        on.length > 8 && stands(on, said) && !kept.has(`${id} ${on}`),
    )
    .map(({ on }) => on);
}

/** Whether an item is checked, its check is stored, and any result of it shows. */
const checkSeen = ({ state, read, marks }: ShownItem) => ({
  kind: state?.kind,
  stored: read !== null,
  shown: marks.length > 0,
});

for (const language of ["en", "zh-CN"] as const) {
  const profile = CHECKED_PROFILES[language];
  test(`the morning after, ${profile}`, async () => {
    test.setTimeout(20 * 60_000);
    await restore(join(SNAPSHOTS, profile, profile), join(WORK, profile));
    const base = join(WORK, profile);
    const dirs = profileDirs(WORK, profile);
    const scenario = join(base, "scenario");
    const { shown: before } = JSON.parse(await readFile(manifestPath(profile), "utf8")) as {
      shown: ShownChecks;
      manifest: Manifest;
    };
    const claude = await installOwnAiDriverShim(join(base, "bin"));
    await writeOwnAiCheckConfig(scenario, { truth: truthOf(language) });
    await writeFile(join(base, "better.json"), JSON.stringify(betterScanScript(language)));
    const reread = await pendingRereads(dirs.data);
    const w = WORDS[language];
    const launch = {
      home: dirs.home,
      scans: join(base, "better.json"),
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    };
    const started = Date.now();
    let { app, window } = await launchApp(dirs.data, { ...launch, holdReading: true });
    const still = async (name: string) => {
      if (!STILLS) return;
      await mkdir(STILLS, { recursive: true });
      await window.screenshot({ path: join(STILLS, `after-${profile}-${name}.png`) });
    };
    try {
      await expect(window.getByTestId("sidebar-home")).toBeVisible();
      const usableMs = Date.now() - started;
      await setWindowSize(app, window, 1440, 900);
      const atFirst = await unread(window);
      await still("first");

      // Asked while files are read again (when a re-read is due): the reply comes on what was read before.
      if (reread.due) expect(atFirst.length).toBeGreaterThan(0);
      const [claim = ""] = w.market.lines;
      await writeOwnAiScenario(scenario, {
        mode: "cite-script",
        target: "reply",
        entries: [{ text: claim }],
      });
      await openNote(window, w.notes.cited);
      await askNoteOwnAi(window, w.unsent, { forceConversation: true, timeout: 60_000 });
      await ensureReplyOpen(window);
      await expect(window.getByTestId("note-column-reply").last()).toContainText(claim);
      await still("asked-while-reading");
      expect(await unread(window)).toEqual(atFirst);
      const releasedAt = Date.now();
      await releaseReading(app);
      await expect
        .poll(() => unread(window), { timeout: 5 * 60_000, intervals: [250] })
        .toEqual([]);
      const readMs = Date.now() - releasedAt;
      if (reread.due) {
        // The pictures on pages of text are read after it (#5038), and what is below stands all the same.
        await expect
          .poll(() => saying(window, w.pictured), { timeout: 60_000, intervals: [250] })
          .toEqual(expect.arrayContaining([w.contract.name, w.files.drawn]));
      }
      await still("read");
      const items: ShownItem[] = [];
      for (const { name, kind, id } of before.items)
        items.push(await seeItem(window, { name, kind, id }, still));
      const all = await seeAll(window);
      await still("all");
      const home = await seeHome(window);
      await still("home");
      const manifest = await takeManifest(window);
      const rereadNote = reread.due
        ? null
        : `no Documents due for re-read (snapshot processing versions ${reread.snapshotMinProcessingVersion}..${reread.snapshotMaxProcessingVersion}, target ${reread.targetProcessingVersion}); skipped re-read-only assertions and compared every checked item`;
      await writeFile(
        manifestPath(`after-${profile}`),
        JSON.stringify(
          {
            usableMs,
            readMs,
            atFirst,
            reread,
            ...(rereadNote && { rereadNote }),
            manifest,
            shown: { home, all, items },
          },
          null,
          1,
        ),
      );
      await reportChecked(profile, {
        usableMs,
        readMs,
        atFirstCount: atFirst.length,
        rereadDue: reread.due,
        rereadDueCount: reread.count,
        targetProcessingVersion: reread.targetProcessingVersion,
        snapshotProcessingVersions: `${reread.snapshotMinProcessingVersion}..${reread.snapshotMaxProcessingVersion}`,
        ...(rereadNote && { note: rereadNote }),
        itemsCompared: items.length,
      });

      for (const item of before.items) {
        const after = items.find(({ id }) => id === item.id);
        if (!after) throw new Error(`${item.name} wasn't looked at.`);
        // Without its check, the comparison below would have nothing to miss.
        expect(checkSeen(after), item.name).toEqual(checkSeen(item));
        if (item.kind === "note") expect(after.read, item.name).toEqual(item.read);
        else expect(lostOf(item, after), item.name).toEqual([]);
        if (item.name === w.notes.late)
          expect(after.state?.outdated ?? 0, "a result out of date by the update alone").toBe(0);
      }
      const mac = items.find(({ name }) => name === w.files.pdf);
      expect(mac?.state).toMatchObject({ kind: "checked" });
      expect(mac?.state?.partly ?? false).toBe(false);

      // What an update reads of a deck for the first time waits; the rest stands as it was (#5099).
      const beforeDrawn = before.items.find(({ name }) => name === w.files.drawn);
      const drawn = items.find(({ name }) => name === w.files.drawn);
      const said = drawn?.read?.text ?? "";
      const added = [w.drawn.equation.join("2^22"), w.drawn.diagram];
      for (const line of [...drawnLines(language, true), ...added]) expect(said).toContain(line);
      const drawnGainedLines = added.some(
        (line) => !(beforeDrawn?.read?.text ?? "").includes(line),
      );
      if (drawnGainedLines) {
        const judged = drawn?.read?.marks.map((mark) => String(mark.on)) ?? [];
        for (const line of added) expect(judged.join("\n")).not.toContain(line);
        expect(drawn?.state).toMatchObject({ partly: true });
      } else {
        expect(drawn?.state?.partly ?? false).toBe(beforeDrawn?.state?.partly ?? false);
      }
      await openNote(window, w.notes.cited);
      await window
        .getByTestId("mind-pane")
        .locator(`[data-testid="citation-chip"][aria-label*="${w.files.drawn}"]`)
        .click();
      await expect(
        window.getByTestId("viewer").locator('[data-slide="1"] [data-quote-highlight]').first(),
      ).toHaveText(w.drawn.cited);
      await still("drawn-cited");

      // What is typed and not sent is there after the next start (#5047).
      await openNote(window, w.notes.late);
      await boxOf(window).fill(w.unsent);
      await app.close();
      ({ app, window } = await launchApp(dirs.data, launch));
      await expect(boxOf(window)).toHaveValue(w.unsent);
      await still("unsent");
      await app.close();
      await copyTree(base, join(SNAPSHOTS, `migrated-${profile}`));
    } catch (error) {
      await still("failed").catch(() => undefined);
      await forceQuit(app).catch(() => undefined);
      throw error;
    }
  });
}
