/**
 * Runs a seeded random walk on the earlier release (v0.1.0-alpha.14, built from its tag), writes
 * down everything the User sees in a Manifest, ends by clean quit (even seeds) or SIGKILL kill
 * (odd seeds), and keeps a snapshot for `walk.open.upgrade.ts` to open with this build.
 */

import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { COMMENT_MARK, MIND_COMMENTS_FIELD, MIND_CONTENT_FIELD } from "../../src/core/api";
import { markKeyOf } from "../../src/shared/markKeys";
import { wordImportProgressOf } from "../../src/shared/wordFiles";
import { wordLookOf } from "../../src/shared/wordLook";
import { createFakeCalendars } from "../../tests/helpers/fakeCalendars";
import { buildPdf } from "../../tests/helpers/pdf";
import { contractFile } from "../../tests/helpers/wordLookFiles";
import { openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  firstTranscriptLine,
  forceQuit,
  mindNode,
  recordMeeting,
  setLanguage,
  stopMeeting,
  transcriptSaved,
} from "../app";
import { askNoteOwnAi, connectOwnAiStandIn, seedCitedNoteFromOutside } from "../ownAiStandIn";
import {
  CONTENT,
  calendarsOf,
  type Language,
  languageOf,
  launch,
  makeNote,
  PICTURE,
  type Places,
  savedNotes,
  Walk,
} from "../stress/walkEngine";
import { seedSavedFileCheck, waitingChangeAndCanvas } from "./agents";
import { viaCore } from "./layout";
import {
  addCheckpointsOfQuit,
  attachCheckpoints,
  countsOf,
  dropEmptyNotesDiscardedOnQuit,
  type Manifest,
  takeManifest,
} from "./manifest";
import { copyTree } from "./restore";
import {
  endingOf,
  OLD_MOVED_CONTROLS,
  parseWalkSeeds,
  WALK_ROOT,
  type WalkSeedRecord,
  walkSeedDirs,
  walkSeedRecordPath,
  walkSnapshotDir,
} from "./walkLayout";

const SEEDS = parseWalkSeeds(process.env.UPGRADE_WALK_SEEDS, "1");
const STEPS = Number(process.env.UPGRADE_WALK_STEPS || 200);
const FROM_TAG = process.env.FROM || "v0.1.0-alpha.14";
const SETTLED = ["ready", "failed", "no-text", "unreadable"];

async function waitDocumentsSettled(window: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        viaCore(
          window,
          async (core, settled) => {
            const [folders, docs] = await Promise.all([
              core.listLinkedFolders(),
              core.listDocuments(),
            ]);
            return (
              docs.filter((doc) => !settled.includes(doc.status)).length +
              folders.filter((folder) => folder.status === "scanning").length
            );
          },
          SETTLED,
        ),
      { timeout: 5 * 60_000, intervals: [300] },
    )
    .toBe(0);
}

/** Adds an inline comment with a reply onto the Note so comments and replies cross the upgrade. */
async function appendCommentWithReply(window: Page, mindId: string, zh: boolean): Promise<void> {
  const doc = new Y.Doc();
  const commentId = `walk-comment-${crypto.randomUUID().slice(0, 8)}`;
  const paragraph = new Y.XmlElement("paragraph");
  doc.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
  paragraph.setAttribute("id", crypto.randomUUID());
  const text = new Y.XmlText();
  paragraph.push([text]);
  text.insert(0, zh ? "需要复核：" : "Verify later: ");
  text.insert(text.length, zh ? "北码头照明费用" : "north quay lighting costs", {
    [markKeyOf(COMMENT_MARK, commentId)]: { id: commentId },
  });
  text.insert(text.length, ".");
  doc.getMap(MIND_COMMENTS_FIELD).set(commentId, {
    id: commentId,
    author: null,
    createdAt: "2026-11-21T10:00:00.000Z",
    text: zh ? "请核对最新报价。" : "Compare with the revised quote.",
    resolvedAt: null,
    replies: [
      {
        id: `${commentId}-r1`,
        author: null,
        createdAt: "2026-11-21T11:00:00.000Z",
        text: zh ? "已向港务长确认。" : "Confirmed with the harbour master.",
      },
    ],
  });
  await viaCore(
    window,
    async (core, [id, update]) => {
      await core.openMind(id);
      await core.applyMindUpdate(id, new Uint8Array(update));
      await core.closeMind(id);
    },
    [mindId, Array.from(Y.encodeStateAsUpdate(doc))] as const,
  );
}

/** Imports a Word file as a Note and saves a checkpoint once conversion completes. */
async function importWordNote(window: Page, folder: string, name: string): Promise<string> {
  const path = join(folder, name);
  await writeFile(path, contractFile());
  const mindId = await viaCore(
    window,
    async (core, given) => {
      const result = await core.importWordFile({ path: given, origin: "own" });
      if (!result.ok) throw new Error(`Word import refused: ${result.refusal}`);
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
  return mindId;
}

/**
 * Seeds a fresh profile with every kind of user data before the random walk starts: Notes, tables,
 * pictures, Documents, Linked folder, Word-to-Note import, AI conversation, waiting suggestions,
 * Note and file checks, Folders (including keep-inside), Tags when supported, highlights,
 * comments, deleted items, a meeting with transcript text and kept audio, and checkpoints.
 */
async function seedRichProfile(
  places: Places,
  linkedDir: string,
  language: Language,
): Promise<void> {
  const zh = language === "zh-CN";
  const say = CONTENT[language];
  const formats = join(__dirname, "../../tests/fixtures/formats");
  await mkdir(join(places.home, "Downloads"), { recursive: true });
  await mkdir(linkedDir, { recursive: true });

  const costs = zh
    ? "# 港口费用\n\n为天气延误预留了4%的应急费用。\n\n港口六点开放。港口十点关闭。\n"
    : "# Harbour costs\n\nA contingency of 4% is held for weather delays.\n\nThe harbour opens at six. The harbour closes at ten.\n";
  await writeFile(join(places.sources, "Costs.md"), costs);
  await writeFile(
    join(places.sources, "Harbour guide.pdf"),
    buildPdf([
      { lines: ["The harbour opens at six.", "Pilots board at the outer buoy."] },
      { lines: ["The harbour closes at ten."] },
      { lines: ["The harbour master keeps the log."] },
    ]),
  );
  await writeFile(
    join(places.sources, "Harbour notice.html"),
    `<!doctype html><html lang="${language}"><head><title>${zh ? "港口公告" : "Harbour notice"}</title></head><body><main><h1>${zh ? "港口公告" : "Harbour notice"}</h1><p>${zh ? "秋季维护定于十月第二周开始。" : "Autumn maintenance begins in the second week of October."}</p></main></body></html>\n`,
  );
  await writeFile(
    join(places.sources, "Old memo.md"),
    zh
      ? "# 旧备忘录\n\n这份草稿将被移入最近删除。\n"
      : "# Old memo\n\nThis draft will be moved to Recently deleted.\n",
  );
  const formatFiles = [
    "Quarterly Research Update.pptx",
    "Regional Revenue.xlsx",
    "Coastal Flood Risk Review.docx",
  ];
  for (const name of formatFiles) {
    await copyFile(join(formats, name), join(places.sources, name));
  }
  await writeFile(
    join(linkedDir, "Field notes.md"),
    zh
      ? "# 现场记录\n\n三号泊位水深测量为 8.4 米。\n"
      : "# Field notes\n\nBerth three sounded at 8.4 metres at low water.\n",
  );
  await writeFile(
    join(linkedDir, "Berth log.md"),
    zh
      ? "# 泊位日志\n\n夜班引航员在凌晨两点完成换班。\n"
      : "# Berth log\n\nNight shift pilots changed watch at two in the morning.\n",
  );

  const { app, window } = await launch(places);
  try {
    await setLanguage(window, language);
    await acceptPlainTextKeys(window);
    await connectOwnAiStandIn(window);
    await addDocuments(
      window,
      ["Costs.md", "Harbour guide.pdf", "Harbour notice.html", "Old memo.md", ...formatFiles].map(
        (name) => join(places.sources, name),
      ),
    );
    await viaCore(window, (core, dir) => core.addLinkedFolder(dir), linkedDir);
    await waitDocumentsSettled(window);

    await viaCore(
      window,
      async (core, folder) => {
        await core.setOutputLocation(folder);
        await core.connectCalendar("mac");
        await core.connectCalendar("google");
      },
      places.out,
    );

    const id = () => ({ id: crypto.randomUUID() });
    const paragraph = (text: string) => mindNode("paragraph", id(), [text]);
    const heading = (text: string) => mindNode("heading", { ...id(), level: 2 }, [text]);

    const longId = await makeNote(
      window,
      say.long,
      say.parts.flatMap((part) => [
        heading(part),
        ...Array.from({ length: 10 }, (_, at) => paragraph(say.line(part, at + 1))),
      ]),
    );
    await viaCore(
      window,
      async (core, mindId) => {
        await core.openMind(mindId);
        await core.saveCheckpoint(mindId, "idle");
        await core.closeMind(mindId);
      },
      longId,
    );

    const briefId = await makeNote(window, say.brief, [
      heading(say.brief),
      paragraph(say.sure),
      mindNode(
        "table",
        id(),
        say.table.map((cells, row) =>
          mindNode(
            "tableRow",
            {},
            cells.map((cell) =>
              mindNode(row === 0 ? "tableHeader" : "tableCell", { colspan: 1, rowspan: 1 }, [
                paragraph(cell),
              ]),
            ),
          ),
        ),
      ),
      mindNode("picture", { ...id(), src: PICTURE, alt: say.picture, width: "240", height: "120" }),
      paragraph(say.parts.join(", ")),
    ]);
    await appendCommentWithReply(window, briefId, zh);
    await viaCore(
      window,
      async (core, mindId) => {
        await core.openMind(mindId);
        await core.saveCheckpoint(mindId, "idle");
        await core.closeMind(mindId);
      },
      briefId,
    );

    const costsId = await viaCore(
      window,
      async (core) =>
        (await core.listDocuments()).find((each) => each.path.endsWith("Costs.md"))?.id ?? "",
      null,
    );
    await openFromAllByKey(window, `mind:${briefId}`);
    await seedCitedNoteFromOutside(window, briefId, {
      mode: "cite-script",
      entries: [{ docId: costsId, citeQuote: say.cited, before: say.cited, after: "." }],
    });
    await checkNote(window);
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
    await expect(window.getByTestId("claim-mark").first()).toBeAttached();
    await window.keyboard.press("Escape");
    await askNoteOwnAi(window, say.ask, { forceConversation: true });
    await viaCore(
      window,
      async (core, mindId) => {
        await core.openMind(mindId);
        await core.saveCheckpoint(mindId, "export");
        await core.closeMind(mindId);
      },
      briefId,
    );

    await importWordNote(window, places.sources, zh ? "供货合同.docx" : "Supply agreement.docx");

    // Waiting AI suggestions + Canvas + saved file check.
    await waitingChangeAndCanvas(window, say.cited);
    await seedSavedFileCheck(window, places.sources, { documentId: costsId, quote: say.cited });

    // Folders (regular + keep-inside), Tags (if the older build has createTag), highlights, deleted items.
    const trashNoteId = await makeNote(window, zh ? "待删草稿" : "Old scratchpad", [
      paragraph(zh ? "已移入最近删除的笔记。" : "A Note kept in Recently deleted."),
    ]);
    await viaCore(
      window,
      async (core, given) => {
        const docs = (await core.listDocuments()).filter(
          (d) => d.meetingMindId === null && d.kind !== "transcript",
        );
        const legacy = core as typeof core & {
          createTag?: (input: { name: string }) => Promise<{ id: string }>;
          addDocumentTag?: (documentId: string, tagId: string) => Promise<unknown>;
        };
        if (typeof legacy.createTag === "function" && typeof legacy.addDocumentTag === "function") {
          const created = [];
          for (const name of given.tags) created.push(await legacy.createTag({ name }));
          for (const [index, doc] of docs.entries()) {
            const tag = created[index % created.length];
            if (tag && index % 2 === 0) await legacy.addDocumentTag(doc.id, tag.id);
          }
        }
        const project = await core.createLibraryGroup({ name: given.project, description: "" });
        const privateFolder = await core.createLibraryGroup({
          name: given.privateFolder,
          description: "",
          keepInside: true,
        });
        const guide = docs.find((d) => d.path.endsWith("Harbour guide.pdf"));
        const notice = docs.find((d) => d.path.endsWith("Harbour notice.html"));
        const oldMemo = docs.find((d) => d.path.endsWith("Old memo.md"));
        if (guide) await core.assignDocumentGroup(guide.id, project.id);
        if (notice) await core.assignDocumentGroup(notice.id, privateFolder.id);
        const privateNote = await core.createMind({
          title: given.privateNoteTitle,
          folderId: privateFolder.id,
        });
        await core.closeMind(privateNote.id);

        const costsDoc = docs.find((d) => d.path.endsWith("Costs.md"));
        if (costsDoc) {
          await core.createAnnotation({
            documentId: costsDoc.id,
            parts: [{ unit: 1, text: given.cited }],
            colour: "yellow",
            note: given.highlightNote,
          });
        }
        if (guide) {
          await core.createAnnotation({
            documentId: guide.id,
            parts: [{ unit: 1, text: "The harbour opens at six." }],
            colour: "blue",
            note: null,
          });
        }
        await core.deleteMind(given.trashNoteId);
        if (oldMemo) await core.deleteDocument(oldMemo.id);
      },
      {
        tags: zh ? ["港口", "预算"] : ["Harbour", "Budget"],
        project: zh ? "港口项目" : "Harbour project",
        privateFolder: zh ? "私密项目" : "Private matter",
        privateNoteTitle: zh ? "私密记录" : "Private notes",
        cited: say.cited,
        highlightNote: zh ? "这个比例需要复核。" : "Verify this percentage.",
        trashNoteId,
      },
    );

    // Meeting with transcript text, named speaker, and kept audio.
    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    await transcriptSaved(window);
    const [meeting] = await viaCore(window, (core) => core.listMeetings(), null);
    if (meeting) {
      await viaCore(
        window,
        (core, meetingId) => core.keepMeetingAudio({ meetingId, kept: true }),
        meeting.id,
      );
      if (meeting.transcript?.documentId) {
        await viaCore(
          window,
          (core, documentId) =>
            core.setTranscriptSpeakers({
              documentId,
              speakers: { labels: { Them: "Dana" }, lines: {} },
            }),
          meeting.transcript.documentId,
        );
      }
    }

    await waitDocumentsSettled(window);
    await app.close();
  } catch (error) {
    await forceQuit(app).catch(() => undefined);
    throw error;
  }
}

/** Waits briefly for any open editor DOM to flush its latest Yjs update to core before taking Manifest. */
async function waitEditorFlushed(window: Page): Promise<void> {
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const shown = await window.evaluate(() => {
      const out: Record<string, string> = {};
      for (const dom of document.querySelectorAll<HTMLElement>('[data-testid="mind-editor"]')) {
        const editor = (
          dom as unknown as {
            editor?: {
              state: {
                doc: {
                  content: { size: number };
                  textBetween: (
                    from: number,
                    to: number,
                    blockSeparator?: string,
                    leafText?: string,
                  ) => string;
                };
              };
            };
          }
        ).editor;
        const id = dom.closest<HTMLElement>("[data-mind-id]")?.dataset.mindId;
        if (!editor || !id) continue;
        out[id] = String(
          editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n", "￼"),
        ).replace(/\u00a0/g, " ");
      }
      return out;
    });
    const saved = await savedNotes(window);
    const synced = Object.entries(shown).every(
      ([id, text]) => saved[id] === undefined || saved[id] === text,
    );
    if (synced) return;
    await window.waitForTimeout(200);
  }
}

for (const seed of SEEDS) {
  const language = languageOf(seed);
  const ending = endingOf(seed);
  test(`upgrade walk seed ${seed} (${language}, ${STEPS} steps, ${ending})`, async () => {
    test.setTimeout(25 * 60_000 + STEPS * 5_000);
    const dirs = walkSeedDirs(seed);
    await rm(dirs.base, { recursive: true, force: true });
    await rm(walkSnapshotDir(seed), { recursive: true, force: true });
    await mkdir(WALK_ROOT, { recursive: true });
    for (const dir of [
      dirs.data,
      dirs.sources,
      dirs.linked,
      dirs.home,
      dirs.bin,
      dirs.script,
      dirs.out,
    ]) {
      await mkdir(dir, { recursive: true });
    }

    const fake = await createFakeCalendars(calendarsOf());
    const places: Places = {
      data: dirs.data,
      sources: dirs.sources,
      home: dirs.home,
      bin: dirs.bin,
      script: dirs.script,
      out: dirs.out,
      calendars: fake.origin,
    };

    try {
      await seedRichProfile(places, dirs.linked, language);
      const walk = new Walk(places, language, `upgrade-seed-${seed}`, null, {
        skipControls: OLD_MOVED_CONTROLS,
        ensureSecondWindow: true,
      });
      await walk.walkOnly(seed, STEPS);

      const window = walk.mainWindow();
      if (!window) throw new Error(`Seed ${seed}: no window open at end of old-side walk.`);

      if (ending === "clean") {
        // Stop any meeting left actively recording by the random walk before a clean quit.
        const activeMeetings = await viaCore(
          window,
          async (core) =>
            (await core.listMeetings())
              .filter((meeting) => meeting.recordingSince !== null)
              .map((meeting) => meeting.id),
          null,
        );
        for (const meetingId of activeMeetings) {
          await viaCore(window, (core, id) => core.stopMeeting(id), meetingId).catch(
            () => undefined,
          );
        }
        await walk.settle();
        await waitDocumentsSettled(window);
      } else {
        // Settle finished steps so the Manifest captures committed state cleanly before SIGKILL.
        await walk.settle();
      }
      await waitEditorFlushed(window);

      const inFlight = await viaCore(
        window,
        async (core, settled) => {
          const [meetings, documents, conversations] = await Promise.all([
            core.listMeetings(),
            core.listDocuments(),
            core.noteConversations(),
          ]);
          const workingConversationIds: string[] = [];
          for (const conversation of conversations) {
            const turns = await core.noteConversation(conversation.id);
            if (turns.some((turn) => turn.outcome === "working")) {
              workingConversationIds.push(conversation.id);
            }
          }
          return {
            recordingMeetingIds: meetings
              .filter((meeting) => meeting.recordingSince !== null)
              .map((meeting) => meeting.id),
            readingDocumentIds: documents
              .filter((doc) => !settled.includes(doc.status))
              .map((doc) => doc.id),
            workingConversationIds,
          };
        },
        SETTLED,
      );

      const manifest: Manifest = await takeManifest(window);

      if (ending === "clean") {
        await walk.quit();
        await dropEmptyNotesDiscardedOnQuit(manifest, dirs.data);
        await attachCheckpoints(manifest, dirs.data);
        await addCheckpointsOfQuit(manifest, dirs.data);
      } else {
        await walk.kill();
        await attachCheckpoints(manifest, dirs.data);
      }

      const record: WalkSeedRecord = {
        seed,
        from: FROM_TAG,
        language,
        ending,
        steps: STEPS,
        manifest,
        counts: countsOf(manifest),
        skippedOnOld: walk.skipped,
        beforeFaults: [...walk.faults].map(([key, fault]) => ({
          key,
          step: fault.step,
          text: fault.text,
        })),
        ...inFlight,
        walked: walk.said,
      };
      await writeFile(walkSeedRecordPath(seed), JSON.stringify(record, null, 1));
      await copyTree(dirs.base, walkSnapshotDir(seed));
      console.log(
        `  seed ${seed} (${language}, ${ending}): ${manifest.notes.length} Notes, ${manifest.documents.length} Docs, ${walk.skipped.length} skipped on old, ${walk.faults.size} old-side notices`,
      );
    } finally {
      await fake.close();
    }
  });
}
