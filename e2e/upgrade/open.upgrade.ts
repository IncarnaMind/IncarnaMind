/**
 * Opens the profiles the earlier release left (seed.upgrade.ts) with this build, as a person who
 * updates does: after a clean quit, after a crash while reading, after kills during the storage
 * migration, after a kill while reading Documents again, and (on macOS) with the disk nearly full.
 * Compares what the person had, item by item, and keeps the times and counts in upgrade-report.json.
 */

import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { SKILL_MARKDOWN } from "../../src/core/agents/skill";
import type { Document } from "../../src/core/api";
import { WORD_LOOK_VERSION } from "../../src/core/documents/formats/docxLook";
import { forceQuit, launchApp } from "../app";
import { appendFileCheckMark, askedInNote, openNote, standIns } from "./agents";
import {
  countUnfinishedTaskRuns,
  killDuringMigration,
  killDuringReread,
  measureMigrationWindow,
  readReadingCounts,
  readSchemaVersion,
  readVersions,
  topLevelEntries,
  watchCleanMigration,
} from "./inspect";
import {
  manifestPath,
  PROFILES,
  type ProfileName,
  profileDirs,
  SNAPSHOTS,
  UPGRADE_ROOT,
  viaCore,
} from "./layout";
import { attachCheckpoints, countsOf, type Manifest, takeManifest } from "./manifest";
import { copyTree, restore as restoreTo } from "./restore";
import { migrationKillMoments, needsSeededMigrationWork, seedPendingTaskRuns } from "./walInspect";

const WORK = join(UPGRADE_ROOT, "work");
const REPORT = join(UPGRADE_ROOT, "upgrade-report.json");
const SETTLED = ["ready", "failed", "no-text", "unreadable"];
const NEARLY_FULL_TARGET_BYTES = 8_000_000;
const NEARLY_FULL_MAX_FREE_BYTES = 12_000_000;

let cleanEnPreCommitMs: number | null = null;
let cleanEnPeakUncommittedBytes = 0;
let cleanEnSchemaAfter: number | null = null;

async function sizeOf(path: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(path, { withFileTypes: true, recursive: true }).catch(
    () => [],
  )) {
    if (entry.isFile()) total += (await stat(join(entry.parentPath, entry.name))).size;
  }
  return total;
}

async function report(scenario: string, facts: Record<string, unknown>): Promise<void> {
  const kept = JSON.parse(await readFile(REPORT, "utf8").catch(() => "{}")) as Record<
    string,
    unknown
  >;
  kept[`${process.platform}:${scenario}`] = facts;
  await writeFile(REPORT, JSON.stringify(kept, null, 1));
}

async function readReportEntry(scenario: string): Promise<Record<string, unknown> | null> {
  const kept = JSON.parse(await readFile(REPORT, "utf8").catch(() => "{}")) as Record<
    string,
    unknown
  >;
  const entry = kept[`${process.platform}:${scenario}`];
  return entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
}

function noteReadDifferences(
  label: string,
  before: Manifest["notes"][number]["read"],
  after: Manifest["notes"][number]["read"],
  out: string[],
): void {
  if (after.text !== before.text) out.push(`${label}: text changed`);
  for (const key of ["pictures", "citations", "marks", "comments", "others"] as const) {
    if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) {
      out.push(
        `${label}: ${key} changed (${JSON.stringify(before[key]).length} → ${JSON.stringify(after[key]).length} chars)`,
      );
    }
  }
}

/** What differs between the earlier version's record and what this version shows, in words. */
function differences(
  before: Manifest,
  after: Manifest,
  options: { allowedExtraDocumentIds?: ReadonlySet<string> } = {},
): string[] {
  const out: string[] = [];
  const byId = <T extends { id: string }>(items: T[]) =>
    new Map(items.map((item) => [item.id, item]));

  const beforeDocumentIds = new Set(before.documents.map((document) => document.id));
  const afterDocuments = byId(after.documents);
  for (const document of before.documents) {
    const now = afterDocuments.get(document.id);
    if (!now) {
      out.push(`Document gone: ${document.name}`);
      continue;
    }
    for (const key of [
      "name",
      "kind",
      "contentHash",
      "fileStatus",
      "linked",
      "folderId",
    ] as const) {
      if (now[key] !== document[key])
        out.push(`Document ${document.name}: ${key} ${document[key]} → ${now[key]}`);
    }
    if (JSON.stringify(now.tags) !== JSON.stringify(document.tags))
      out.push(`Document ${document.name}: tags changed`);
    if (now.status !== document.status)
      out.push(`Document ${document.name}: status ${document.status} → ${now.status}`);
    if (now.failureReason !== document.failureReason)
      out.push(
        `Document ${document.name}: failureReason ${document.failureReason} → ${now.failureReason}`,
      );
  }
  for (const document of after.documents) {
    if (beforeDocumentIds.has(document.id)) continue;
    if (options.allowedExtraDocumentIds?.has(document.id)) continue;
    out.push(`Extra Document: ${document.name} (${document.id})`);
  }

  const beforeNoteIds = new Set(before.notes.map((note) => note.id));
  const afterNotes = byId(after.notes);
  for (const note of before.notes) {
    const now = afterNotes.get(note.id);
    if (!now) {
      out.push(`Note gone: ${note.title}`);
      continue;
    }
    if (now.title !== note.title) out.push(`Note ${note.title}: title → ${now.title}`);
    if (now.folderId !== note.folderId)
      out.push(`Note ${note.title}: folderId ${note.folderId} → ${now.folderId}`);
    noteReadDifferences(`Note ${note.title}`, note.read, now.read, out);

    const afterCheckpoints = byId(now.checkpoints);
    const beforeCheckpointIds = new Set(note.checkpoints.map((cp) => cp.id));
    for (const cp of note.checkpoints) {
      const cpNow = afterCheckpoints.get(cp.id);
      if (!cpNow) {
        out.push(`Note ${note.title}: History checkpoint gone (${cp.id}, ${cp.reason})`);
        continue;
      }
      if (cpNow.reason !== cp.reason) {
        out.push(`Note ${note.title}: History ${cp.id} reason ${cp.reason} → ${cpNow.reason}`);
      }
      if (cpNow.current !== cp.current) {
        out.push(`Note ${note.title}: History ${cp.id} current ${cp.current} → ${cpNow.current}`);
      }
      if (!cp.read || !cpNow.read) {
        out.push(`Note ${note.title}: History ${cp.id} content missing from database`);
      } else {
        noteReadDifferences(`Note ${note.title} History ${cp.id}`, cp.read, cpNow.read, out);
      }
    }
    for (const cp of now.checkpoints) {
      if (!beforeCheckpointIds.has(cp.id)) {
        out.push(`Note ${note.title}: extra History checkpoint (${cp.id}, ${cp.reason})`);
      }
    }
  }
  for (const note of after.notes) {
    if (!beforeNoteIds.has(note.id)) out.push(`Extra Note: ${note.title} (${note.id})`);
  }

  const beforeFileChecks = new Map(before.fileChecks.map((check) => [check.documentId, check]));
  const afterFileChecks = new Map(after.fileChecks.map((check) => [check.documentId, check]));
  for (const check of before.fileChecks) {
    const now = afterFileChecks.get(check.documentId);
    if (!now) {
      out.push(`File check gone: ${check.documentId} (${check.targetId})`);
      continue;
    }
    if (now.contentHash !== check.contentHash) {
      out.push(
        `File check ${check.documentId}: contentHash ${check.contentHash} → ${now.contentHash}`,
      );
    }
    if (now.targetId !== check.targetId) {
      out.push(`File check ${check.documentId}: targetId ${check.targetId} → ${now.targetId}`);
    }
    noteReadDifferences(`File check ${check.documentId}`, check.read, now.read, out);
  }
  for (const check of after.fileChecks) {
    if (!beforeFileChecks.has(check.documentId)) {
      out.push(`Extra file check: ${check.documentId} (${check.targetId})`);
    }
  }

  for (const key of [
    "tags",
    "folders",
    "deleted",
    "linkedFolders",
    "settings",
    "meetings",
    "conversations",
    "skills",
    "canvases",
    "annotations",
  ] as const) {
    if (JSON.stringify(after[key]) !== JSON.stringify(before[key]))
      out.push(`${key}: ${JSON.stringify(before[key])} → ${JSON.stringify(after[key])}`);
  }
  return out;
}

/** Every Citation's quote, on the pages it names in the Document version it names. */
async function citationsMissing(window: Page, manifest: Manifest): Promise<string[]> {
  const citations = manifest.notes.flatMap((note) => note.read.citations);
  return viaCore(
    window,
    async (core, given) => {
      const texts = new Map<string, Awaited<ReturnType<typeof core.readDocumentText>> | null>();
      const flat = (text: string) => text.replace(/\s+/g, " ").trim();
      const missing: string[] = [];
      for (const citation of given) {
        const id = String(citation.documentId);
        if (!texts.has(id)) texts.set(id, await core.readDocumentText(id).catch(() => null));
        const text = texts.get(id);
        if (!text) {
          missing.push(`${id}: Document can't be read`);
          continue;
        }
        if (text.contentHash !== citation.contentHash) missing.push(`${id}: another version`);
        const from = (citation.pageFrom as number | null) ?? -Infinity;
        const to = (citation.pageTo as number | null) ?? Infinity;
        const pages = text.pages.filter((page) => page.page >= from && page.page <= to);
        if (!flat(pages.map((page) => page.text).join(" ")).includes(flat(String(citation.quote))))
          missing.push(`${id}: quote not on page ${from}–${to}: ${String(citation.quote)}`);
      }
      return missing;
    },
    citations,
  );
}

/** Opens Citations of the longest Note as a person does, and sees each quote in its Document. */
async function openSomeCitations(window: Page, manifest: Manifest): Promise<number> {
  const long = manifest.notes.reduce((a, b) =>
    b.read.citations.length > a.read.citations.length ? b : a,
  );
  await openNote(window, long.title);
  let opened = 0;
  for (const at of [0, 1, 2]) {
    const quote = String(long.read.citations[at]?.quote ?? "");
    const chip = window.locator('[data-testid="citation"]').nth(at).getByTestId("citation-chip");
    await chip.scrollIntoViewIfNeeded();
    await chip.hover();
    const card = window.getByTestId("citation-card");
    await expect(card).toBeVisible();
    await card.getByTestId("citation-open").click();
    await expect(
      window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
    ).toContainText(quote.slice(0, 40));
    await window.keyboard.press("Escape");
    opened += 1;
  }
  return opened;
}

const readIfThere = (path: string) => readFile(path, "utf8").catch(() => null);

/**
 * Each conversation goes on where it was, the Meeting whose audio was kept plays, and the AI
 * programs' files in the home folder are this version's: their connection, and the skill as it
 * is now, as an untouched copy is brought up to date.
 */
async function agentsGoOn(window: Page, home: string, manifest: Manifest) {
  const conversations = [];
  for (const conversation of manifest.conversations) {
    const title = manifest.notes.find((note) => note.id === conversation.mindId)?.title ?? "";
    const expectedClient = conversation.client ?? conversation.turns.at(-1)?.client ?? null;
    const turn = await askedInNote(window, conversation.mindId, title, "And the rail spur?", {
      conversationId: conversation.conversationId,
      pairingId: conversation.pairingId,
    });
    const now = await viaCore(window, (core) => core.noteConversations(), null);
    conversations.push({
      title,
      client: turn?.client ?? null,
      expectedClient,
      outcome: turn?.outcome ?? null,
      sameConversation: now.some((c) => c.id === conversation.conversationId),
    });
  }
  const playing = [];
  for (const meeting of manifest.meetings.filter((m) => m.audioKept))
    playing.push(
      await viaCore(
        window,
        async (core, meetingId) =>
          (await core.readMeetingAudio({ meetingId, fromMs: 0, toMs: 2_000 })).samples.length,
        meeting.id,
      ),
    );
  const skillPaths = [
    join(home, ".claude", "skills", "incarnamind", "SKILL.md"),
    join(home, ".agents", "skills", "incarnamind", "SKILL.md"),
  ];
  await expect
    .poll(
      async () =>
        (await Promise.all(skillPaths.map(readIfThere))).every(
          (text) => text?.trim() === SKILL_MARKDOWN.trim(),
        ),
      { timeout: 10_000, intervals: [250] },
    )
    .toBe(true)
    .catch(() => undefined);
  const skills = [];
  for (const path of skillPaths) {
    const text = await readIfThere(path);
    skills.push({
      path: path.slice(home.length),
      current: text?.trim() === SKILL_MARKDOWN.trim(),
      there: text !== null,
    });
  }
  const claude = JSON.parse((await readIfThere(join(home, ".claude.json"))) ?? "{}") as {
    mcpServers?: Record<string, unknown>;
  };
  const codex = (await readIfThere(join(home, ".codex", "config.toml"))) ?? "";
  const firstFileCheck = manifest.fileChecks[0];
  const fileCheckAppend = firstFileCheck
    ? await appendFileCheckMark(window, firstFileCheck.documentId, firstFileCheck.targetId)
    : null;
  return {
    conversations,
    audioSamples: playing,
    skills,
    claudeServers: Object.keys(claude.mcpServers ?? {}),
    codexNamesIncarnaMind: /incarnamind/i.test(codex),
    fileCheckAppend,
  };
}

interface Opened {
  app: ElectronApplication;
  window: Page;
  usableMs: number;
  readyMs: number;
  statuses: { ms: number; reading: number }[];
}

async function openAndSettle(data: string, home: string, scenario: string): Promise<Opened> {
  const agents = await standIns(join(WORK, "bin-now"));
  const started = Date.now();
  const { app, window } = await launchApp(data, { home, citationNumbers: true, ...agents.launch });
  try {
    const usableMs = Date.now() - started;
    await window.screenshot({ path: test.info().outputPath(`${scenario}-first-look.png`) });
    const statuses: { ms: number; reading: number }[] = [];
    let shotDuring = false;
    await expect
      .poll(
        async () => {
          // Folders first: one done being compared may have added Documents still to read.
          const folders = await viaCore(window, (core) => core.listLinkedFolders(), null);
          const documents: Document[] = await viaCore(window, (core) => core.listDocuments(), null);
          const reading =
            documents.filter((document) => !SETTLED.includes(document.status)).length +
            folders.filter((folder) => folder.status === "scanning").length;
          statuses.push({ ms: Date.now() - started, reading });
          if (reading > 0 && !shotDuring) {
            shotDuring = true;
            await window.screenshot({
              path: test.info().outputPath(`${scenario}-while-reading.png`),
            });
          }
          return reading;
        },
        { timeout: 30 * 60_000, intervals: [500] },
      )
      .toBe(0);
    const readyMs = Date.now() - started;
    await window.screenshot({ path: test.info().outputPath(`${scenario}-ready.png`) });
    return { app, window, usableMs, readyMs, statuses };
  } catch (error) {
    await forceQuit(app).catch(() => undefined);
    throw error;
  }
}

async function standInEnv(): Promise<Record<string, string>> {
  const agents = await standIns(join(WORK, "bin-now"));
  return {
    ...(agents.launch.ownAi ? { INCARNAMIND_TEST_OWN_AI: agents.launch.ownAi } : {}),
    ...(agents.launch.ownCodex ? { INCARNAMIND_TEST_OWN_CODEX: agents.launch.ownCodex } : {}),
    ...agents.launch.extraEnv,
  };
}

/** What the profile holds once the Notes made from Word files have this version's look. */
async function redrawnManifest(window: Page): Promise<Manifest> {
  await expect
    .poll(
      async () =>
        (await takeManifest(window)).notes
          .map((note) => note.read.wordLook)
          .filter((version) => version !== null && version !== WORD_LOOK_VERSION),
      { timeout: 5 * 60_000, intervals: [1_000] },
    )
    .toEqual([]);
  return takeManifest(window);
}

const restore = (snapshot: string, to: string) => restoreTo(join(SNAPSHOTS, snapshot), to);

/** Opens a profile already in `WORK/<profile>`, checks every item, and writes its report entry. */
async function upgradeInPlace(
  profile: ProfileName,
  scenario: string,
  options: { runAgents?: boolean } = {},
) {
  const base = join(WORK, profile);
  const dirs = profileDirs(WORK, profile);
  const topLevelDataBefore = await topLevelEntries(dirs.data);
  const schemaBefore = await readSchemaVersion(dirs.data);
  const versions = await readVersions(dirs.data);
  const sizeBefore = { data: await sizeOf(dirs.data), home: await sizeOf(dirs.home) };
  const manifest = JSON.parse(await readFile(manifestPath(`clean-${profile}`), "utf8")) as Manifest;
  const migrationWatch = watchCleanMigration(dirs.data);
  let opened: Opened;
  try {
    opened = await openAndSettle(dirs.data, dirs.home, scenario);
  } catch (error) {
    await migrationWatch.finish().catch(() => undefined);
    throw error;
  }
  let now: Manifest;
  let missing: string[];
  let shown: number;
  let agents: Awaited<ReturnType<typeof agentsGoOn>> | null = null;
  try {
    now = await redrawnManifest(opened.window);
    missing = await citationsMissing(opened.window, now);
    shown = await openSomeCitations(opened.window, now);
    if (options.runAgents !== false && manifest.conversations.length)
      agents = await agentsGoOn(opened.window, dirs.home, manifest);
  } finally {
    await opened.app.close().catch(() => undefined);
  }
  const migrationTiming = await migrationWatch.finish();
  await attachCheckpoints(now, dirs.data);
  const changed = differences(manifest, now);
  const schemaAfter = await readSchemaVersion(dirs.data);
  const after = await readVersions(dirs.data);
  const reRead: Record<string, number> = {};
  for (const [id, { kind, version }] of versions) {
    const later = after.get(id);
    if (later && later.version !== version) reRead[kind] = (reRead[kind] ?? 0) + 1;
  }
  await report(scenario, {
    documents: manifest.documents.length,
    notes: manifest.notes.length,
    citations: manifest.notes.reduce((sum, note) => sum + note.read.citations.length, 0),
    topLevelDataBefore,
    schemaBefore: schemaBefore.schemaVersion,
    schemaAfter: schemaAfter.schemaVersion,
    preCommitWalMs: migrationTiming.preCommitWalMs,
    cleanMigrationMs: migrationTiming.walWindowMs,
    migratedOffThreadMs: migrationTiming.migratedOffThreadMs,
    sawWalBytes: migrationTiming.sawWalBytes,
    peakUncommittedWalBytes: migrationTiming.peakUncommittedWalBytes,
    countsBefore: countsOf(manifest),
    countsAfter: countsOf(now),
    usableMs: opened.usableMs,
    readyMs: opened.readyMs,
    reRead,
    readingPeak: Math.max(0, ...opened.statuses.map((s) => s.reading)),
    sizeBefore,
    sizeAfter: { data: await sizeOf(dirs.data), home: await sizeOf(dirs.home) },
    differences: changed,
    citationsMissing: missing.length,
    citationsMissingFirst: missing.slice(0, 10),
    citationsOpenedInWindow: shown,
    agents,
  });
  return {
    changed,
    missing,
    base,
    agents,
    migrationTiming,
    schemaAfter: schemaAfter.schemaVersion,
  };
}

/** Restores a clean profile, checks it, and returns what was found. */
async function cleanUpgrade(
  profile: ProfileName,
  scenario: string,
  options: { runAgents?: boolean } = {},
) {
  await restore(`clean-${profile}`, join(WORK, profile));
  return upgradeInPlace(profile, scenario, options);
}

test.describe.configure({ mode: "serial" });

for (const profile of Object.keys(PROFILES) as ProfileName[]) {
  test(`after a clean quit, ${profile}`, async () => {
    test.setTimeout(60 * 60_000);
    const { changed, missing, base, agents, migrationTiming, schemaAfter } = await cleanUpgrade(
      profile,
      `clean-${profile}`,
    );
    if (profile === "en") {
      cleanEnPreCommitMs = migrationTiming.preCommitWalMs;
      cleanEnPeakUncommittedBytes = migrationTiming.peakUncommittedWalBytes;
      cleanEnSchemaAfter = schemaAfter;
    }
    await copyTree(base, join(SNAPSHOTS, `migrated-${profile}`));
    expect(changed).toEqual([]);
    expect(missing).toEqual([]);
    if (agents) {
      for (const conversation of agents.conversations)
        expect(conversation).toMatchObject({
          outcome: "landed",
          sameConversation: true,
          client: conversation.expectedClient,
        });
      for (const samples of agents.audioSamples) expect(samples).toBeGreaterThan(0);
      for (const skill of agents.skills)
        expect(skill).toMatchObject({ there: true, current: true });
      expect(agents.claudeServers.length).toBeGreaterThan(0);
      expect(agents.codexNamesIncarnaMind).toBe(true);
      if (profile === "en") {
        expect(agents.fileCheckAppend).not.toBeNull();
        expect(agents.fileCheckAppend?.beforeMarks).toBeGreaterThanOrEqual(2);
        expect(agents.fileCheckAppend?.afterMarks).toBe(
          (agents.fileCheckAppend?.beforeMarks ?? 0) + 1,
        );
      }
    }
  });
}

test("after the earlier version was killed while reading", async () => {
  test.setTimeout(60 * 60_000);
  const base = join(WORK, "killed");
  await restore("killed-en", base);
  const dirs = profileDirs(base, "en");
  const killed = JSON.parse(await readFile(manifestPath("killed-en"), "utf8")) as {
    added: string[];
    addedIds: string[];
    unreadAtKill: number;
  };
  const manifest = JSON.parse(await readFile(manifestPath("clean-en"), "utf8")) as Manifest;
  const opened = await openAndSettle(dirs.data, dirs.home, "killed-en");
  let now: Manifest;
  let missing: string[];
  try {
    now = await takeManifest(opened.window);
    missing = await citationsMissing(opened.window, now);
  } finally {
    await opened.app.close().catch(() => undefined);
  }
  await attachCheckpoints(now, dirs.data);
  const allowedExtraDocumentIds = new Set(killed.addedIds);
  const added = now.documents.filter((d) => allowedExtraDocumentIds.has(d.id));
  const addedByKind: Record<string, number> = {};
  for (const doc of added) addedByKind[doc.kind] = (addedByKind[doc.kind] ?? 0) + 1;
  // A Document extracting at SIGKILL is read again by itself (#5195); only one stopped a second time
  // says `app-stopped`, so a poison file can't crash-loop the app (`src/core/documents/index.ts`).
  const appStopped = added
    .filter((d) => d.status === "failed" && d.failureReason === "app-stopped")
    .map((d) => d.name);
  const addedNotReady = added
    .filter(
      (d) =>
        d.status !== (d.kind === "image" ? "no-text" : "ready") &&
        !(d.status === "failed" && d.failureReason === "app-stopped"),
    )
    .map((d) => `${d.name}: ${d.status}${d.failureReason ? ` (${d.failureReason})` : ""}`);
  const changed = differences(manifest, now, { allowedExtraDocumentIds });
  await report("killed-en", {
    usableMs: opened.usableMs,
    readyMs: opened.readyMs,
    unreadAtKill: killed.unreadAtKill,
    given: killed.added.length,
    addedNow: added.length,
    addedByKind,
    appStopped,
    addedNotReady,
    countsBefore: countsOf(manifest),
    countsAfter: countsOf(now),
    differences: changed,
    citationsMissing: missing.length,
  });
  expect(killed.addedIds.length).toBe(killed.added.length);
  expect(added.length).toBe(killed.added.length);
  expect(addedNotReady).toEqual([]);
  expect(appStopped.length).toBeLessThanOrEqual(4);
  expect(changed).toEqual([]);
  expect(missing).toEqual([]);
});

test("killed while bringing the data up to date, then opened again", async () => {
  test.setTimeout(60 * 60_000);
  const base = join(WORK, "en");
  const migrationBase = join(WORK, "en-migration-base");
  const dirs = profileDirs(WORK, "en");
  const manifest = JSON.parse(await readFile(manifestPath("clean-en"), "utf8")) as Manifest;
  const cleanEntry = await readReportEntry("clean-en");
  const targetSchemaVersion =
    cleanEnSchemaAfter ??
    (typeof cleanEntry?.schemaAfter === "number" ? cleanEntry.schemaAfter : 0);
  const cleanPreCommit =
    cleanEnPreCommitMs ??
    (typeof cleanEntry?.preCommitWalMs === "number" ? cleanEntry.preCommitWalMs : null);
  const cleanPeakUncommitted =
    cleanEnPreCommitMs !== null
      ? cleanEnPeakUncommittedBytes
      : typeof cleanEntry?.peakUncommittedWalBytes === "number"
        ? cleanEntry.peakUncommittedWalBytes
        : 0;
  const extraEnv = await standInEnv();
  const kills: {
    moment: string;
    delayMs: number;
    elapsedAfterFirstWriteMs: number;
    triggeredBy: "wal" | "db";
    before: number;
    atKill: number;
    userVersionAtKill: number;
    walBytesAtKill: number;
    walBytesAfterKill: number;
    interrupted: boolean;
    afterReopen: number;
    unfinishedRunsAfterReopen: number;
    usableMs: number;
    readyMs: number;
    differences: string[];
    citationsMissing: number;
  }[] = [];
  let lastNow: Manifest | null = null;
  let spanMs = cleanPreCommit ?? 0;
  let seededMigrationWork: {
    table: "runs";
    rows: number;
    preCommitWalMs: number;
    peakUncommittedWalBytes: number;
    peakWalBytes: number;
  } | null = null;

  try {
    await restore("clean-en", migrationBase);
    if (needsSeededMigrationWork(cleanPreCommit, cleanPeakUncommitted)) {
      const seeded = seedPendingTaskRuns(join(migrationBase, "data"), targetSchemaVersion);
      if (seeded !== null) {
        await restoreTo(migrationBase, base);
        const measureStderr = join(UPGRADE_ROOT, "kill-migration-measure.stderr.log");
        await rm(measureStderr, { force: true });
        const measured = await measureMigrationWindow(
          dirs.data,
          dirs.home,
          extraEnv,
          measureStderr,
        );
        seededMigrationWork = {
          ...seeded,
          preCommitWalMs: measured.preCommitWalMs,
          peakUncommittedWalBytes: measured.peakUncommittedWalBytes,
          peakWalBytes: measured.peakWalBytes,
        };
        spanMs = measured.preCommitWalMs;
      }
    }

    const moments = migrationKillMoments(spanMs);
    for (const moment of moments) {
      await restoreTo(migrationBase, base);
      const before = await readSchemaVersion(dirs.data);
      const stderrLog = join(UPGRADE_ROOT, `kill-migration-${moment.name}.stderr.log`);
      await rm(stderrLog, { force: true });
      const kill = await killDuringMigration(
        dirs.data,
        dirs.home,
        extraEnv,
        moment.delayMs,
        stderrLog,
      );
      const atKill = await readSchemaVersion(dirs.data);
      const interrupted =
        atKill.schemaVersion === before.schemaVersion && kill.walBytesAfterKill > 0;
      const opened = await openAndSettle(dirs.data, dirs.home, `killed-migration-${moment.name}`);
      let now: Manifest;
      let missing: string[];
      try {
        now = await takeManifest(opened.window);
        missing = await citationsMissing(opened.window, now);
      } finally {
        await opened.app.close().catch(() => undefined);
      }
      await attachCheckpoints(now, dirs.data);
      const changed = differences(manifest, now);
      const afterReopen = await readSchemaVersion(dirs.data);
      const unfinishedRunsAfterReopen = seededMigrationWork
        ? await countUnfinishedTaskRuns(dirs.data)
        : 0;
      lastNow = now;
      kills.push({
        moment: moment.name,
        delayMs: moment.delayMs,
        elapsedAfterFirstWriteMs: kill.elapsedAfterFirstWriteMs,
        triggeredBy: kill.triggeredBy,
        before: before.schemaVersion,
        atKill: atKill.schemaVersion,
        userVersionAtKill: atKill.userVersion,
        walBytesAtKill: kill.walBytesAtKill,
        walBytesAfterKill: kill.walBytesAfterKill,
        interrupted,
        afterReopen: afterReopen.schemaVersion,
        unfinishedRunsAfterReopen,
        usableMs: opened.usableMs,
        readyMs: opened.readyMs,
        differences: changed,
        citationsMissing: missing.length,
      });
    }
  } finally {
    await rm(migrationBase, { recursive: true, force: true }).catch(() => undefined);
  }

  const interruptedCount = kills.filter((kill) => kill.interrupted).length;
  await report("killed-migration", {
    cleanMigrationSpanMs: spanMs,
    seededMigrationWork,
    interruptedCount,
    kills,
    countsBefore: countsOf(manifest),
    countsAfter: lastNow ? countsOf(lastNow) : null,
    differences: kills.flatMap((kill) =>
      kill.differences.map((diff) => `[${kill.moment}] ${diff}`),
    ),
    citationsMissing: kills.reduce((sum, kill) => sum + kill.citationsMissing, 0),
  });
  if (interruptedCount === 0) {
    throw new Error("migration was not interrupted");
  }
  for (const kill of kills) {
    expect(kill.differences, `Differences after ${kill.moment}`).toEqual([]);
    expect(kill.citationsMissing, `Missing Citations after ${kill.moment}`).toBe(0);
    expect(kill.afterReopen, `Schema version after reopening ${kill.moment}`).toBeGreaterThan(
      kill.before,
    );
    expect(kill.unfinishedRunsAfterReopen, `Unfinished runs after ${kill.moment}`).toBe(0);
  }
});

test("killed while reading Documents again, then opened again", async () => {
  test.setTimeout(60 * 60_000);
  const base = join(WORK, "en");
  await restore("clean-en", base);
  const dirs = profileDirs(WORK, "en");
  const manifest = JSON.parse(await readFile(manifestPath("clean-en"), "utf8")) as Manifest;
  const versionsBefore = await readVersions(dirs.data);
  const extraEnv = await standInEnv();
  const stderrLog = join(UPGRADE_ROOT, "kill-reread.stderr.log");
  await rm(stderrLog, { force: true });
  const kill = await killDuringReread(dirs.data, dirs.home, extraEnv, stderrLog);
  const readingAtKill = await readReadingCounts(dirs.data);
  if (readingAtKill.reading === 0) {
    await report("killed-reread", {
      sawExtractingLog: kill.sawExtractingLog,
      elapsedMs: kill.elapsedMs,
      readingAtKill,
      error: "nothing was reading again",
    });
    throw new Error("nothing was reading again");
  }
  const opened = await openAndSettle(dirs.data, dirs.home, "killed-reread");
  let now: Manifest;
  let missing: string[];
  try {
    now = await takeManifest(opened.window);
    missing = await citationsMissing(opened.window, now);
  } finally {
    await opened.app.close().catch(() => undefined);
  }
  await attachCheckpoints(now, dirs.data);
  const changed = differences(manifest, now);
  const versionsAfter = await readVersions(dirs.data);
  const reRead: Record<string, number> = {};
  for (const [id, { kind, version }] of versionsBefore) {
    const later = versionsAfter.get(id);
    if (later && later.version !== version) reRead[kind] = (reRead[kind] ?? 0) + 1;
  }
  await report("killed-reread", {
    sawExtractingLog: kill.sawExtractingLog,
    killElapsedMs: kill.elapsedMs,
    readingAtKill,
    usableMs: opened.usableMs,
    readyMs: opened.readyMs,
    reRead,
    countsBefore: countsOf(manifest),
    countsAfter: countsOf(now),
    differences: changed,
    citationsMissing: missing.length,
  });
  expect(Object.keys(reRead).length).toBeGreaterThan(0);
  expect(changed).toEqual([]);
  expect(missing).toEqual([]);
});

test("with the disk nearly full", async () => {
  test.skip(
    process.platform !== "darwin",
    "A disk of a chosen size is made with hdiutil, on a Mac.",
  );
  test.setTimeout(60 * 60_000);
  const base = join(WORK, "en");
  const image = join(UPGRADE_ROOT, "nearly-full.dmg");
  await rm(base, { recursive: true, force: true });
  await mkdir(base, { recursive: true });
  const needed = await sizeOf(join(SNAPSHOTS, "clean-en"));
  const megabytes = Math.ceil(needed / 1_000_000) + 120;
  const run = (command: string, args: string[]) => {
    const done = spawnSync(command, args, { encoding: "utf8" });
    if (done.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${done.stderr}`);
  };
  run("hdiutil", [
    "create",
    "-size",
    `${megabytes}m`,
    "-fs",
    "HFS+",
    "-volname",
    "Upgrade",
    "-ov",
    image,
  ]);
  run("hdiutil", ["attach", "-nobrowse", "-mountpoint", base, image]);
  try {
    const free = (): number => {
      const done = spawnSync("df", ["-k", base], { encoding: "utf8" });
      if (done.status !== 0) {
        throw new Error(`not exercised: df failed (${done.stderr.trim() || done.status})`);
      }
      const availKb = Number(done.stdout.trim().split("\n").at(-1)?.split(/\s+/)[3]);
      if (!Number.isFinite(availKb) || availKb < 0) {
        throw new Error(`not exercised: could not parse free space from df output`);
      }
      return availKb * 1024;
    };

    await restore("clean-en", base);
    const room = free() - NEARLY_FULL_TARGET_BYTES;
    if (room > 0) {
      try {
        await writeFile(join(base, "filler"), Buffer.alloc(room));
      } catch (error) {
        throw new Error(`not exercised: failed to write filler (${String(error)})`);
      }
    }
    const freeAtStart = free();
    if (freeAtStart > NEARLY_FULL_MAX_FREE_BYTES) {
      await report("nearly-full-facts", {
        targetBytes: NEARLY_FULL_TARGET_BYTES,
        maxFreeBytes: NEARLY_FULL_MAX_FREE_BYTES,
        freeAtStart,
        result: "not exercised",
      });
      throw new Error(
        `not exercised: free space at launch (${freeAtStart} bytes) exceeds bound (${NEARLY_FULL_MAX_FREE_BYTES} bytes)`,
      );
    }

    const result = await upgradeInPlace("en", "nearly-full", { runAgents: false }).catch(
      (error: unknown) => ({ error: String(error) }),
    );
    const freeAtEnd = free();
    await report("nearly-full-facts", {
      targetBytes: NEARLY_FULL_TARGET_BYTES,
      maxFreeBytes: NEARLY_FULL_MAX_FREE_BYTES,
      freeAtStart,
      freeAtEnd,
      result: "error" in result ? result.error : "opened",
    });
    await rm(join(base, "filler"), { force: true });
    if ("error" in result) {
      // With room again, everything is still there and opens.
      const reopened = await upgradeInPlace("en", "nearly-full-then-room", { runAgents: false });
      expect(reopened.changed).toEqual([]);
      expect(reopened.missing).toEqual([]);
    } else {
      expect(result.changed).toEqual([]);
      expect(result.missing).toEqual([]);
    }
  } finally {
    spawnSync("hdiutil", ["detach", "-force", base]);
    await rm(image, { force: true }).catch(() => undefined);
  }
});
