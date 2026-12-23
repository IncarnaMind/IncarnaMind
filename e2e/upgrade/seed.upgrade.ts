/**
 * Fills profiles as a person who used the earlier release for a month leaves them (see
 * upgrade.yml): run in that release's checkout, with its build. Each profile is kept under
 * UPGRADE_ROOT with what it held, for the newer version to open.
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import type { Citation, Document } from "../../src/core/api";
import { wordImportProgressOf } from "../../src/shared/wordFiles";
import { wordLookOf } from "../../src/shared/wordLook";
import { gradientPng } from "../../tests/helpers/png";
import { contractFile } from "../../tests/helpers/wordLookFiles";
import {
  acceptPlainTextKeys,
  claudeCodeInHome,
  dismissChatSetup,
  forceQuit,
  launchApp,
  setLanguage,
} from "../app";
import {
  askedInNote,
  seedSavedFileCheck,
  setUpAgents,
  setUpCodex,
  standIns,
  threeMeetings,
  waitingChangeAndCanvas,
} from "./agents";
import { type CorpusFile, writeCorpus } from "./corpus";
import {
  LANGUAGES,
  manifestPath,
  PROFILES,
  type ProfileName,
  type ProfileSize,
  profileDirs,
  SNAPSHOTS,
  UPGRADE_ROOT,
  viaCore,
} from "./layout";
import { attachCheckpoints, SETTINGS_CHANGED, takeManifest } from "./manifest";
import { CHECK_STATES, noteUpdate, type PlannedBlock, type Run } from "./notes";
import { copyTree } from "./restore";

const WORK = join(UPGRADE_ROOT, "work");

/** A Note made from the User's Word file, with a version saved once it was all in. */
async function noteFromWord(window: Page, folder: string, name: string): Promise<void> {
  const path = join(folder, name);
  await writeFile(path, contractFile());
  const mindId = await viaCore(
    window,
    async (core, given) => {
      const result = await core.importWordFile({ path: given, origin: "own" });
      if (!result.ok) throw new Error(`Refused: ${result.refusal}`);
      return result.mind.id;
    },
    path,
  );
  await expect
    .poll(async () => {
      const state = await viaCore(
        window,
        async (core, id) => {
          const opened = await core.openMind(id);
          await core.closeMind(id);
          return Array.from(opened.state);
        },
        mindId,
      );
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(state));
      return wordLookOf(doc) !== null && wordImportProgressOf(doc) === null;
    })
    .toBe(true);
  await viaCore(
    window,
    async (core, id) => {
      await core.openMind(id);
      await core.saveCheckpoint(id, "export");
      await core.closeMind(id);
    },
    mindId,
  );
}

async function documentsSettled(window: Page, count: number, minutes = 20): Promise<Document[]> {
  let documents: Document[] = [];
  await expect
    .poll(
      async () => {
        documents = await viaCore(window, (core) => core.listDocuments(), null);
        const settled = documents.filter((document) =>
          ["ready", "failed", "no-text", "unreadable"].includes(document.status),
        );
        return documents.length >= count && settled.length === documents.length;
      },
      { timeout: minutes * 60_000, intervals: [2_000] },
    )
    .toBe(true);
  return documents;
}

/** Citations of the corpus's own lines, each found as a person's search finds it and cited. */
async function citationsOf(
  window: Page,
  files: readonly CorpusFile[],
  documents: readonly Document[],
  wanted: number,
): Promise<Citation[]> {
  const quotable = files.filter((file) => file.lines.length > 0);
  const perFile = Math.ceil(wanted / quotable.length);
  const asked: { name: string; line: string }[] = [];
  for (const file of quotable) {
    const name =
      file.path
        .split("/")
        .at(-1)
        ?.replace(/\.[^.]+$/, "") ?? "";
    for (const line of file.lines.slice(0, perFile)) asked.push({ name, line });
  }
  const names = new Map(documents.map((document) => [document.id, document.name]));
  const found = await viaCore(
    window,
    async (core, given) => {
      const out = [];
      for (const { line } of given) {
        const results = await core.searchPassages(line);
        const hit = results.find((result) => result.text.includes(line));
        if (!hit) continue;
        const citation = await core.citePassage({ passageId: hit.passageId, text: line });
        if (citation) out.push(citation);
      }
      return out;
    },
    asked,
  );
  expect(found.length, `Citations made of ${asked.length} lines asked`).toBeGreaterThan(
    asked.length * 0.9,
  );
  for (const citation of found) expect(names.has(citation.documentId)).toBe(true);
  return found.slice(0, wanted);
}

function plannedNotes(size: ProfileSize, citations: readonly Citation[], zh: boolean) {
  const notes: { title: string; blocks: PlannedBlock[] }[] = [];
  let next = 0;
  const cite = (): Citation => {
    const citation = citations[next % citations.length];
    next += 1;
    if (!citation) throw new Error("No Citation to give.");
    return citation;
  };
  const longShare = Math.floor(citations.length / 5);
  const restShare = Math.ceil((citations.length - longShare) / Math.max(1, size.notes - 1));
  const lead = zh ? "根据记录，" : "As the log shows, ";
  const filler = zh
    ? "港口委员会在会上再次讨论了这一点，并要求在下次会议前提交更完整的数字。"
    : "The harbour board went over this again at its meeting and asked for fuller figures before the next one.";
  for (let at = 0; at < size.notes; at++) {
    const long = at === 0;
    const paragraphs = long ? size.longParagraphs : 6 + (at % 5) * 3;
    const share = long ? longShare : restShare;
    const blocks: PlannedBlock[] = [];
    let cited = 0;
    for (let p = 0; p < paragraphs; p++) {
      if (p % 12 === 0) blocks.push({ heading: `${zh ? "部分" : "Part"} ${p / 12 + 1}` });
      const runs: Run[] = [{ text: `${lead}${filler} ` }];
      const due = Math.round(((p + 1) * share) / paragraphs) - cited;
      for (let c = 0; c < due && next < citations.length; c++) {
        const citation = cite();
        runs.push({ text: `${citation.quote} ` }, { citation });
        cited += 1;
      }
      blocks.push({ runs });
    }
    const evidence = citations[(at * 7) % citations.length] ?? null;
    for (const [index, state] of CHECK_STATES.entries())
      blocks.push({
        runs: [
          {
            check: {
              id: `check-${at}-${index}`,
              state,
              text:
                state === "supported" && evidence
                  ? evidence.quote
                  : `${zh ? "据说" : "Reportedly"} the quay had ${40 + index} berths in week ${at + 1}.`,
              evidence,
            },
          },
        ],
      });
    if (at < 10)
      blocks.push({
        runs: [
          { text: zh ? "需要再核对的地方：" : "To look at again: " },
          {
            comment: {
              id: `comment-${at}-a`,
              on: zh ? "泊位数量" : "the berth count",
              said: zh ? "请对照二月的报告。" : "Compare with February's report.",
            },
          },
          { text: zh ? "，以及" : " and " },
          {
            comment: {
              id: `comment-${at}-b`,
              on: zh ? "访客人数" : "the visitor numbers",
              said: zh ? "这一周的数字偏高。" : "This week's number looks high.",
            },
          },
          { text: "." },
        ],
      });
    notes.push({
      title: long
        ? zh
          ? "港口规划全稿"
          : "Harbour plan, full draft"
        : `${zh ? "笔记" : "Note"} ${at + 1}: ${zh ? "访客记录" : "visitor log"}`,
      blocks,
    });
  }
  return notes;
}

/** Claude Code and Codex in conversations, a waiting change, a canvas, a picture, a Skill and Meetings. */
async function withAgents(
  window: Page,
  home: string,
  notes: { title: string }[],
  mindIds: string[],
  citations: Citation[],
  documents: readonly Document[],
): Promise<void> {
  await setUpAgents(window, home);
  const [, first, second, third] = mindIds;
  if (!first || !second || !third) throw new Error("Too few Notes for the conversations.");
  for (const words of ["What does the log say about the ferry?", "And the market hall?"])
    expect(await askedInNote(window, first, notes[1]?.title ?? "", words)).toMatchObject({
      outcome: "landed",
      client: "claude-code",
    });
  const codexPairingId = await setUpCodex(window);
  expect(
    await askedInNote(window, second, notes[2]?.title ?? "", "Sum up the visits for me.", {
      pairingId: codexPairingId,
    }),
  ).toMatchObject({ outcome: "landed", client: "codex" });
  const citedIds = new Set(citations.map((citation) => citation.documentId));
  const evidenceDocumentId = citations[0]?.documentId;
  const checkedDoc = documents.find(
    (doc) =>
      doc.status === "ready" &&
      citedIds.has(doc.id) &&
      doc.id !== evidenceDocumentId &&
      (doc.kind === "pdf" || doc.kind === "markdown" || doc.kind === "text"),
  );
  if (!checkedDoc) throw new Error("No suitable Document for a saved file check.");
  await waitingChangeAndCanvas(window, citations[0]?.quote ?? "");
  await seedSavedFileCheck(window, checkedDoc.id, citations[0]?.quote ?? "");
  const picture = Array.from(
    noteUpdate([
      {
        picture: {
          src: `data:image/png;base64,${gradientPng(96, 40).toString("base64")}`,
          alt: "Quay sketch",
        },
      },
    ]),
  );
  await viaCore(
    window,
    async (core, [id, change]) => {
      await core.openMind(id);
      await core.applyMindUpdate(id, new Uint8Array(change));
      await core.closeMind(id);
      await core.createSkill({
        name: "Weekly harbour summary",
        description: "Sums up a week of harbour logs.",
        steps: "1. Read the week's logs.\n2. Write the visits by place.",
      });
    },
    [third, picture] as const,
  );
  await threeMeetings(window);
}

async function fillProfile(profile: ProfileName): Promise<void> {
  const size = PROFILES[profile];
  const dirs = profileDirs(WORK, profile);
  await rm(join(WORK, profile), { recursive: true, force: true });
  await mkdir(dirs.home, { recursive: true });
  await mkdir(dirs.data, { recursive: true });
  const zh = profile === "zh";
  const addedCount = size.documents - size.linked[0] - size.linked[1];
  const offset = zh ? 5000 : 0;
  const added = await writeCorpus(dirs.added, { first: offset, count: addedCount });
  const linkedA = await writeCorpus(dirs.linked[0], {
    first: offset + addedCount,
    count: size.linked[0],
    subfolders: 3,
  });
  const linkedB = await writeCorpus(dirs.linked[1], {
    first: offset + addedCount + size.linked[0],
    count: size.linked[1],
  });

  const agents = await standIns(join(WORK, "bin"));
  await claudeCodeInHome(dirs.home);
  const { app, window } = await launchApp(dirs.data, { home: dirs.home, ...agents.launch });
  let manifest: Awaited<ReturnType<typeof takeManifest>>;
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    if (zh) await setLanguage(window, LANGUAGES[profile]);
    for (let at = 0; at < added.length; at += 50) {
      const paths = added.slice(at, at + 50).map((file) => join(dirs.added, file.path));
      await viaCore(window, (core, given) => core.addDocuments(given), paths);
    }
    for (const folder of dirs.linked)
      await viaCore(window, (core, given) => core.addLinkedFolder(given), folder);
    const documents = await documentsSettled(window, size.documents);

    const citations = await citationsOf(
      window,
      [...added.slice(0, -3), ...linkedA, ...linkedB],
      documents,
      size.citations,
    );
    const notes = plannedNotes(size, citations, zh);
    const mindIds: string[] = [];
    for (const note of notes) {
      const update = Array.from(noteUpdate(note.blocks));
      mindIds.push(
        await viaCore(
          window,
          async (core, [title, change]) => {
            const mind = await core.createMind({ title });
            await core.applyMindUpdate(mind.id, new Uint8Array(change));
            await core.saveCheckpoint(mind.id, "idle");
            await core.closeMind(mind.id);
            return mind.id;
          },
          [note.title, update] as const,
        ),
      );
    }
    // History: a second version of every other Note, kept as its own Checkpoint.
    for (const [index, mindId] of mindIds.entries()) {
      if (index % 2) continue;
      const more = Array.from(
        noteUpdate([
          { runs: [{ text: zh ? "第二天补充的一段。" : "A paragraph added the next day." }] },
        ]),
      );
      await viaCore(
        window,
        async (core, [id, change]) => {
          await core.openMind(id);
          await core.applyMindUpdate(id, new Uint8Array(change));
          await core.saveCheckpoint(id, "export");
          await core.closeMind(id);
        },
        [mindId, more] as const,
      );
    }

    await noteFromWord(window, dirs.home, zh ? "供货合同.docx" : "Supply agreement.docx");

    if (!zh) await withAgents(window, dirs.home, notes, mindIds, citations, documents);

    // Tags, Folders and highlights a month of use leaves.
    await viaCore(
      window,
      async (core, given) => {
        const legacy = core as typeof core & {
          createTag?: (input: { name: string }) => Promise<{ id: string }>;
          addDocumentTag?: (documentId: string, tagId: string) => Promise<unknown>;
        };
        const documents = (await core.listDocuments()).filter(
          (d) => d.meetingMindId === null && d.kind !== "transcript",
        );
        if (typeof legacy.createTag === "function" && typeof legacy.addDocumentTag === "function") {
          const tags = [];
          for (const name of given.tags) tags.push(await legacy.createTag({ name }));
          for (const [index, document] of documents.entries()) {
            const tag = tags[index % tags.length];
            if (tag && index % 3 === 0) await legacy.addDocumentTag(document.id, tag.id);
          }
        }
        const folder = await core.createLibraryGroup({ name: given.folder, description: "" });
        const unfiled = documents.filter((d) => d.linkedFolderId === null);
        for (const document of unfiled.slice(0, Math.min(8, Math.max(0, unfiled.length - 3))))
          await core.assignDocumentGroup(document.id, folder.id);
        for (const document of documents.filter((d) => d.kind === "markdown").slice(0, 5)) {
          const text = await core.readDocumentText(document.id);
          const words = text.pages[0]?.text.split("\n").find((line) => line.startsWith("Record"));
          if (words)
            await core.createAnnotation({
              documentId: document.id,
              parts: [{ unit: text.pages[0]?.page ?? null, text: words }],
              colour: "yellow",
              note: given.note,
            });
        }
      },
      {
        tags: zh ? ["港口", "预算", "待办"] : ["Harbour", "Budget", "To do", "Rail", "Ferry"],
        folder: zh ? "港口项目" : "Harbour project",
        note: zh ? "这个数字要核对。" : "Check this number.",
      },
    );

    // Deleted, and still in Recently deleted.
    await viaCore(
      window,
      async (core, [ids, cited]) => {
        for (const id of ids) await core.deleteMind(id);
        const documents = (await core.listDocuments()).filter(
          (d) => d.linkedFolderId === null && !cited.includes(d.id) && d.kind !== "transcript",
        );
        for (const document of documents.slice(-3)) await core.deleteDocument(document.id);
      },
      [mindIds.slice(-2), [...new Set(citations.map((citation) => citation.documentId))]] as const,
    );
    await viaCore(window, (core, patch) => core.updateSettings(patch), SETTINGS_CHANGED);

    manifest = await takeManifest(window);
    expect(manifest.notes.length).toBeGreaterThanOrEqual(size.notes - 2);
    expect(manifest.deleted.length).toBe(5);
    if (!zh) {
      expect(manifest.conversations.length).toBe(2);
      expect(manifest.meetings.length).toBe(3);
      expect(manifest.canvases.length).toBe(1);
      expect(manifest.fileChecks.length).toBeGreaterThanOrEqual(1);
      expect(
        manifest.fileChecks[0]?.read.marks.filter((m) => m.name === "claimCheck").length,
      ).toBeGreaterThanOrEqual(2);
    }
    await app.close();
  } catch (error) {
    await forceQuit(app).catch(() => undefined);
    throw error;
  }
  await attachCheckpoints(manifest, dirs.data);
  for (const note of manifest.notes) {
    for (const checkpoint of note.checkpoints) {
      expect(checkpoint.read, `Checkpoint ${checkpoint.id} on ${note.title}`).not.toBeNull();
    }
  }
  await writeFile(manifestPath(`clean-${profile}`), JSON.stringify(manifest, null, 1));
  await copyTree(join(WORK, profile), join(SNAPSHOTS, `clean-${profile}`));
}

test.describe.configure({ mode: "serial" });

for (const profile of Object.keys(PROFILES) as ProfileName[]) {
  test(`a month of use, ${profile}`, async () => {
    test.setTimeout(90 * 60_000);
    await fillProfile(profile);
  });
}

/**
 * The same English profile, with more Documents given just before the app was killed while it
 * read them, as a crash or a forced quit leaves it.
 */
test("killed while reading Documents", async () => {
  test.setTimeout(30 * 60_000);
  const base = join(WORK, "killed");
  await rm(base, { recursive: true, force: true });
  await copyTree(join(SNAPSHOTS, "clean-en"), join(base, "en"));
  const dirs = profileDirs(base, "en");
  const more = join(base, "more");
  const files = await writeCorpus(more, { first: 9000, count: 40 });
  const { app, window } = await launchApp(dirs.data, { home: dirs.home });
  let addedIds: string[];
  let left: number;
  try {
    const beforeDocs = await viaCore(window, (core) => core.listDocuments(), null);
    const beforeIds = new Set(beforeDocs.map((d) => d.id));
    await viaCore(
      window,
      (core, paths) => core.addDocuments(paths),
      files.map((file) => join(more, file.path)),
    );
    await expect
      .poll(
        async () => {
          const documents = await viaCore(window, (core) => core.listDocuments(), null);
          const reading = documents.filter(
            (d) => !["ready", "failed", "no-text", "unreadable"].includes(d.status),
          );
          return (
            documents.length - beforeDocs.length >= files.length &&
            reading.length > 0 &&
            reading.length < files.length
          );
        },
        { timeout: 5 * 60_000, intervals: [100] },
      )
      .toBe(true);
    const atKillDocs = await viaCore(window, (core) => core.listDocuments(), null);
    addedIds = atKillDocs.filter((d) => !beforeIds.has(d.id)).map((d) => d.id);
    left = atKillDocs.filter(
      (d) => !["ready", "failed", "no-text", "unreadable"].includes(d.status),
    ).length;
  } finally {
    await forceQuit(app).catch(() => undefined);
  }
  expect(addedIds.length).toBe(files.length);
  await writeFile(
    manifestPath("killed-en"),
    JSON.stringify(
      { added: files.map((file) => file.path), addedIds, unreadAtKill: left },
      null,
      1,
    ),
  );
  await copyTree(base, join(SNAPSHOTS, "killed-en"));
});
