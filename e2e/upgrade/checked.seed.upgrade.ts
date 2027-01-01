/**
 * Fills a profile as a person who has pressed Check for a month leaves it (see upgrade.yml): run in
 * the earlier release's checkout, with its build and its own Check, on a scripted AI. What the
 * window says of each result is kept beside the profile, for checked.open.upgrade.ts to compare.
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { Citation } from "../../src/core/api";
import {
  acceptPlainTextKeys,
  dismissChatSetup,
  forceQuit,
  launchApp,
  pointAndClick,
  setLanguage,
  setWindowSize,
} from "../app";
import { callTool, connectCanvasAgent } from "../canvases";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "../ownAiStandIn";
import { openNote, threeMeetings } from "./agents";
import {
  CHECKED_PROFILES,
  type CheckedLanguage,
  claimsOf,
  deckOf,
  drawnLines,
  reportFiles,
  reportPage,
  scanScript,
  sourceFiles,
  truthOf,
  WORDS,
  webPage,
} from "./checkedLibrary";
import { type CorpusFile, writeCorpus } from "./corpus";
import { manifestPath, profileDirs, SNAPSHOTS, UPGRADE_ROOT, viaCore } from "./layout";
import { takeManifest } from "./manifest";
import { noteUpdate, type PlannedBlock } from "./notes";
import { copyTree } from "./restore";
import { checkInFront, openFile, type ShownItem, seeAll, seeHome, seeItem } from "./shownChecks";

const WORK = join(UPGRADE_ROOT, "work");
const STILLS = process.env.INCARNAMIND_SCREENSHOTS;

const settled = async (window: Page, count: number) => {
  let waiting: string[] = [];
  await expect
    .poll(
      async () => {
        const documents = await viaCore(window, (core) => core.listDocuments(), null);
        waiting = documents
          .filter((each) => !["ready", "failed", "no-text", "unreadable"].includes(each.status))
          .map((each) => `${each.name}: ${each.status}`);
        if (documents.length < count) waiting.push(`${documents.length} of ${count} listed`);
        return waiting;
      },
      { timeout: 120_000, intervals: [500] },
    )
    .toEqual([]);
};

const idOf = (window: Page, name: string) =>
  viaCore(
    window,
    async (core, wanted) =>
      (await core.listDocuments()).find((each) => each.name === wanted)?.id ?? "",
    name,
  );

/** What the Check button says, in either language, of sentences a check hasn't read. */
const WAITING = /not checked yet|未核对/;

/**
 * Presses the Check in front and waits until the run has ended. Since alpha.10 a file read again
 * keeps what stands of its results, and its card checks the rest.
 */
async function pressCheck(window: Page, kind: "note" | "file"): Promise<void> {
  const button = checkInFront(window, kind);
  await expect(button).toHaveAttribute("data-state", kind === "file" ? /^(check|look)$/ : "check", {
    timeout: 30_000,
  });
  const kept = (await button.getAttribute("data-state")) === "look";
  await pointAndClick(window, button);
  if (kept) {
    await expect(button).toHaveAttribute("title", WAITING);
    await pointAndClick(
      window,
      window.getByTestId("file-check-card").getByTestId("file-check-again"),
    );
    await expect(button).not.toHaveAttribute("title", WAITING, { timeout: 60_000 });
  }
  await expect(button).not.toHaveAttribute("data-state", "check", { timeout: 60_000 });
  await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 120_000 });
  await expect(button).not.toHaveAttribute("data-state", "checking");
  await window.keyboard.press("Escape");
}

async function printed(app: ElectronApplication, html: string): Promise<Buffer> {
  const bytes = await app.evaluate(async ({ BrowserWindow }, page) => {
    const hidden = new BrowserWindow({ show: false });
    try {
      await hidden.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
      return (await hidden.webContents.printToPDF({})).toString("base64");
    } finally {
      hidden.destroy();
    }
  }, html);
  return Buffer.from(bytes, "base64");
}

async function makeNote(
  window: Page,
  title: string,
  blocks: readonly PlannedBlock[],
): Promise<string> {
  return viaCore(
    window,
    async (core, [named, change]) => {
      const mind = await core.createMind({ title: named });
      await core.applyMindUpdate(mind.id, new Uint8Array(change));
      await core.saveCheckpoint(mind.id, "idle");
      await core.closeMind(mind.id);
      return mind.id;
    },
    [title, Array.from(noteUpdate(blocks))] as const,
  );
}

async function citationsFor(window: Page, lines: readonly string[]): Promise<Citation[]> {
  return viaCore(
    window,
    async (core, given) => {
      const out = [];
      for (const line of given) {
        const hit = (await core.searchPassages(line)).find((each) => each.text.includes(line));
        const citation = hit && (await core.citePassage({ passageId: hit.passageId, text: line }));
        if (citation) out.push(citation);
      }
      return out;
    },
    lines,
  );
}

for (const language of ["en", "zh-CN"] as const satisfies readonly CheckedLanguage[]) {
  const profile = CHECKED_PROFILES[language];
  test(`a month of pressing Check, ${profile}`, async () => {
    test.setTimeout(30 * 60_000);
    const w = WORDS[language];
    const base = join(WORK, profile);
    const dirs = profileDirs(WORK, profile);
    const scenario = join(base, "scenario");
    await rm(base, { recursive: true, force: true });
    for (const dir of [
      dirs.home,
      dirs.data,
      dirs.added,
      ...dirs.linked,
      scenario,
      join(base, "bin"),
    ])
      await mkdir(dir, { recursive: true });
    const scans = join(base, "scans.json");
    await writeFile(scans, JSON.stringify(scanScript(language)));
    const first = language === "en" ? 20_000 : 30_000;
    const added = await writeCorpus(dirs.added, { first, count: 34 });
    const linkedA = await writeCorpus(dirs.linked[0], {
      first: first + 40,
      count: 8,
      subfolders: 2,
    });
    const linkedB = await writeCorpus(dirs.linked[1], { first: first + 60, count: 5 });
    const sources = sourceFiles(language);
    const reports = reportFiles(language);
    const write = async (folder: string, files: Record<string, Uint8Array | string>) => {
      for (const [name, bytes] of Object.entries(files)) await writeFile(join(folder, name), bytes);
      return Object.keys(files).map((name) => join(folder, name));
    };
    const { [`${w.contract.name}.docx`]: contract = "", ...ownSources } = sources;
    const { [`${w.files.word}.docx`]: boardPaper = "", ...ownReports } = reports;
    // One source and one checked file are in a Linked folder, as work kept on a shared disk is.
    await write(dirs.linked[1], {
      [`${w.contract.name}.docx`]: contract,
      [`${w.files.word}.docx`]: boardPaper,
    });
    const report = join(dirs.added, `${w.files.pdf}.pdf`);
    const given = [
      report,
      ...added.map((file) => join(dirs.added, file.path)),
      ...(await write(dirs.added, ownSources)),
      ...(await write(dirs.added, ownReports)),
    ];
    const claude = await installOwnAiDriverShim(join(base, "bin"));
    const { app, window } = await launchApp(dirs.data, {
      home: dirs.home,
      scans,
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    const still = async (name: string) => {
      if (!STILLS) return;
      await mkdir(STILLS, { recursive: true });
      await window.screenshot({ path: join(STILLS, `before-${profile}-${name}.png`) });
    };
    try {
      await writeFile(report, await printed(app, reportPage(language)));
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      for (let at = 0; at < given.length; at += 25)
        await viaCore(window, (core, paths) => core.addDocuments(paths), given.slice(at, at + 25));
      for (const folder of dirs.linked)
        await viaCore(window, (core, path) => core.addLinkedFolder(path), folder);
      for (const page of w.web) {
        const saved = await viaCore(window, (core, given) => core.saveWebPage(given), {
          address: page.address,
          html: webPage(page),
        });
        expect(saved.outcome, page.title).toBe("saved");
      }
      await settled(window, given.length + linkedA.length + linkedB.length + 2 + w.web.length);

      await writeOwnAiCheckConfig(scenario, { truth: truthOf(language) });
      const items: { name: string; kind: "note" | "file"; id: string }[] = [];
      for (const name of [
        w.files.pdf,
        w.files.word,
        w.files.deck,
        w.files.workbook,
        w.contract.name,
        w.scan.name,
      ]) {
        await openFile(window, name);
        await pressCheck(window, "file");
        items.push({ name, kind: "file", id: await idOf(window, name) });
      }

      // A deck checked, its wrong line put right by hand on the slide, and checked again.
      await openFile(window, w.files.drawn);
      await pressCheck(window, "file");
      const drawn = await idOf(window, w.files.drawn);
      await viaCore(
        window,
        async (core, { documentId, lines, retry }) => {
          const now = (await core.listDocuments()).find(({ id }) => id === documentId);
          const edit = () =>
            core.editDeck({
              documentId,
              sittingId: null,
              shown: now?.contentHash ?? "",
              edits: [
                {
                  kind: "text",
                  slide: 1,
                  shape: "3",
                  paragraphs: lines.map((text, paragraph) => ({
                    source: paragraph,
                    runs: [{ source: { paragraph, run: 0 }, text }],
                  })),
                },
              ],
            });
          // Before 22338a79a7, Windows refused a deck's first edit and took the next (#1741).
          const { sittingId } = await edit().catch((error) => {
            if (!retry) throw error;
            return edit();
          });
          await core.closeDeckSitting(sittingId);
        },
        {
          documentId: drawn,
          lines: drawnLines(language, true),
          retry: process.platform === "win32",
        },
      );
      await settled(window, 1);
      await openFile(window, w.files.drawn);
      await pressCheck(window, "file");
      items.push({ name: w.files.drawn, kind: "file", id: drawn });

      const claims = claimsOf(language).map((text) => ({ runs: [{ text }] }));
      const corpus = [...added, ...linkedA, ...linkedB].filter(
        (file: CorpusFile) => file.lines.length > 0,
      );
      const linesOf = (from: number, count: number) =>
        corpus.slice(from, from + count).flatMap((file) => file.lines.slice(0, 2));
      for (const [title, extra] of [
        [w.notes.checked, linesOf(0, 6)],
        [w.notes.corrected, linesOf(6, 4)],
      ] as const) {
        const id = await makeNote(window, title, [
          ...claims,
          ...extra.map((text) => ({ runs: [{ text }] })),
        ]);
        await openNote(window, title);
        await pressCheck(window, "note");
        items.push({ name: title, kind: "note", id });
      }
      // The second Note's contradiction is put right from its card, and checked again.
      await openNote(window, w.notes.corrected);
      const contradicted = window
        .getByTestId("mind-pane")
        .locator('[data-testid="claim-mark"][data-check="contradicted"]')
        .first();
      await pointAndClick(window, contradicted);
      await pointAndClick(window, window.getByTestId("claim-accept-change").first());
      await window.waitForTimeout(3_000);
      await still("corrected");

      // Stopped halfway: a Note and a long file.
      await writeOwnAiCheckConfig(scenario, { truth: truthOf(language), batchDelayMs: 3_000 });
      const long = Array.from({ length: 60 }, (_, at) => ({
        runs: [{ text: w.longLine(at + 1) }],
      }));
      const stopped = await makeNote(window, w.notes.stopped, long);
      for (const [kind, name, id] of [
        ["note", w.notes.stopped, stopped],
        ["file", w.files.long, await idOf(window, w.files.long)],
      ] as const) {
        if (kind === "note") await openNote(window, name);
        else await openFile(window, name);
        const button = checkInFront(window, kind);
        await expect(button).toHaveAttribute("data-state", "check", { timeout: 30_000 });
        await pointAndClick(window, button);
        await expect
          .poll(
            async () =>
              (
                await viaCore(
                  window,
                  (core, item) => core.checkStates([item]),
                  kind === "note"
                    ? ({ kind, mindId: id } as const)
                    : ({ kind, documentId: id } as const),
                )
              )[0]?.done ?? 0,
            { timeout: 90_000 },
          )
          .toBeGreaterThan(0);
        await pointAndClick(window, window.getByTestId("note-check-stop").first());
        await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
        await still(`stopped-${kind}`);
        items.push({ name, kind, id });
      }
      await writeOwnAiCheckConfig(scenario, { truth: truthOf(language) });

      // A deck an AI made, handed over twice, each version checked.
      const agent = await connectCanvasAgent(window, "Codex");
      const handed = join(base, `${w.files.handed}.pptx`);
      for (const corrected of [false, true]) {
        await writeFile(handed, deckOf(language, corrected));
        await callTool(agent, "hand_over_file", { path: handed });
        await settled(window, 1);
        await openFile(window, w.files.handed);
        await pressCheck(window, "file");
      }
      await agent.close();
      items.push({ name: w.files.handed, kind: "file", id: await idOf(window, w.files.handed) });

      // Notes with Citations, some of them checked by the person; the rest of the ten.
      const cited = await citationsFor(window, [
        w.tides.lines[0] ?? "",
        w.web[0]?.line ?? "",
        w.market.lines[0] ?? "",
        w.contract.clauses[1]?.[1][0] ?? "",
        w.drawn.cited,
        ...linesOf(10, 12),
      ]);
      expect(cited.length).toBeGreaterThan(14);
      const citedNote = await makeNote(
        window,
        w.notes.cited,
        cited
          .slice(0, 8)
          .map((citation) => ({ runs: [{ text: `${citation.quote} ` }, { citation }] })),
      );
      items.push({ name: w.notes.cited, kind: "note", id: citedNote });
      await openNote(window, w.notes.cited);
      for (const at of [0, 3]) {
        const chip = window.getByTestId("mind-pane").getByTestId("citation-chip").nth(at);
        await chip.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await pointAndClick(window, chip);
        await pointAndClick(
          window,
          window.getByTestId("citation-card").getByTestId("sign-off-toggle"),
        );
        await window.keyboard.press("Escape");
      }
      for (let at = 1; at <= 6; at++)
        await makeNote(
          window,
          `${w.notes.plain} ${at}`,
          cited.slice(at, at + 6).map((citation) => ({
            runs: [{ text: `${citation.quote} ` }, { citation }],
          })),
        );
      await threeMeetings(window);

      // Checked last of all, so nothing came to the Library after its results.
      const late = await makeNote(window, w.notes.late, claims);
      await openNote(window, w.notes.late);
      await pressCheck(window, "note");
      items.push({ name: w.notes.late, kind: "note", id: late });

      const shown: ShownItem[] = [];
      for (const item of items) shown.push(await seeItem(window, item, still));
      const all = await seeAll(window);
      await still("all");
      const home = await seeHome(window);
      await still("home");

      // Typed to the person's AI, not sent, in a Note there is: a new one would be one more to count.
      await openNote(window, w.notes.late);
      const input = window.locator('[data-testid="note-ask-input"]:visible').first();
      await input.click();
      await input.fill(w.unsent);
      await window.waitForTimeout(1_500);
      await still("unsent");

      const manifest = await takeManifest(window);
      await writeFile(
        manifestPath(profile),
        JSON.stringify({ manifest, shown: { home, all, items: shown } }, null, 1),
      );
      await app.close();
    } catch (error) {
      await still("failed").catch(() => undefined);
      await forceQuit(app).catch(() => undefined);
      throw error;
    }
    await copyTree(base, join(SNAPSHOTS, profile, profile));
  });
}
