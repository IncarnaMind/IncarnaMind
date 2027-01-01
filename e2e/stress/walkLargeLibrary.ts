import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Page } from "@playwright/test";
import * as Y from "yjs";
import { type Citation, MIND_CONTENT_FIELD } from "../../src/core/api";
import { buildPdf } from "../../tests/helpers/pdf";
import { openFromAllByKey, searchAll } from "../all";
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
import { seedSavedFileCheck } from "../upgrade/agents";
import { citationsOf, documentsSettled } from "../upgrade/cited";
import { writeCorpus } from "../upgrade/corpus";
import { DATABASE_FILE, viaCore } from "../upgrade/layout";
import { CHECK_STATES, noteUpdate, type PlannedBlock, type Run } from "../upgrade/notes";
import { CONTENT, type Language, launch, makeNote, PICTURE, type Places } from "./walkEngine";

export interface LargeLibraryCounts {
  documents: number;
  linkedDocuments: number;
  notes: number;
  folders: number;
  keepInsideFolders: number;
  keepInsideDocuments: number;
  tags: number;
  documentTagLinks: number;
  citations: number;
  checkMarks: number;
  longNoteSentences: number;
  largeTableRows: number;
  transcriptCues: number;
  conversationTurns: number;
  buildMs: number;
}

const ADDED_CORPUS_COUNT = 357;
const LINKED_CORPUS_COUNT = 240;
const EXTRA_DOCS = 3; // Costs.md, Harbour guide.pdf, long WebVTT transcript
const TOTAL_DOCUMENTS = ADDED_CORPUS_COUNT + LINKED_CORPUS_COUNT + EXTRA_DOCS; // 600
const TOTAL_NOTES = 150;
const TARGET_CITATIONS = 300;
const LONG_NOTE_SENTENCES = 500;
const LARGE_TABLE_ROWS = 50;
const LONG_TRANSCRIPT_CUES = 360;
const LONG_CONVERSATION_TURNS = 28;

/** Builds a realistic 45-minute WebVTT transcript with `cueCount` timestamped cues. */
function buildLongTranscriptVtt(cueCount: number, zh: boolean): string {
  const speakers = zh
    ? ["港务长", "财务总监", "工程主管"]
    : ["Harbour Master", "Finance Lead", "Chief Engineer"];
  const topics = zh
    ? [
        "北码头四号泊位的疏浚进度比原计划提前了两天。",
        "秋季照明改造预算保持在批准限额之内，应急预留比例为4%。",
        "夜班引航员排班表已更新，下周起执行新的交接流程。",
        "防波堤沉降监测数据正常，冬季前只需完成常规加固。",
        "集装箱吊装设备已完成季度检修，周转率提升了一成。",
        "供货合同的续约条款已送法务审阅，周五前确认最终版本。",
      ]
    : [
        "Dredging at north quay berth four is running two days ahead of the baseline plan.",
        "Autumn lighting upgrades remain inside budget with the 4% weather contingency intact.",
        "Night shift pilot rosters have been updated and the new handover starts next week.",
        "Breakwater settlement readings are stable and only routine reinforcement is needed before winter.",
        "Container crane inspections finished this quarter with throughput up ten percent.",
        "Renewal terms for the supply contract are with legal for final sign-off before Friday.",
      ];
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${pad(h)}:${pad(m)}:${pad(s)}.000`;
  };
  const lines = ["WEBVTT", ""];
  for (let i = 0; i < cueCount; i += 1) {
    const start = i * 7;
    const end = start + 6;
    const speaker = speakers[i % speakers.length] ?? "Speaker";
    const topic = topics[(i * 5 + Math.floor(i / 3)) % topics.length] ?? "";
    lines.push(`${stamp(start)} --> ${stamp(end)}`);
    lines.push(`<v ${speaker}>[${i + 1}] ${topic}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** Seeds Tags and extra historical conversation turns into SQLite after clean app close. */
function seedTagsAndConversationHistory(
  dataDir: string,
  language: Language,
): { tags: number; documentTagLinks: number; conversationTurns: number } {
  const zh = language === "zh-CN";
  const db = new DatabaseSync(join(dataDir, DATABASE_FILE));
  try {
    const now = new Date().toISOString();
    const tagDefs = zh
      ? [
          { name: "港口复核", colour: "blue" },
          { name: "泊位审计", colour: "green" },
          { name: "夜班调度", colour: "amber" },
          { name: "船台计划", colour: "red" },
          { name: "潮汐预测", colour: "purple" },
          { name: "董事会议程", colour: "stone" },
        ]
      : [
          { name: "Harbour review", colour: "blue" },
          { name: "Berth audit", colour: "green" },
          { name: "Night shift", colour: "amber" },
          { name: "Slipway plan", colour: "red" },
          { name: "Tide forecast", colour: "purple" },
          { name: "Board docket", colour: "stone" },
        ];
    const insertTag = db.prepare(
      `INSERT INTO tags (id, name, description, preset, colour, made_by_user, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, 1, ?, ?)`,
    );
    const tagIds: string[] = [];
    for (const def of tagDefs) {
      const id = randomUUID();
      insertTag.run(id, def.name, "", def.colour, now, now);
      tagIds.push(id);
    }

    const docs = db
      .prepare("SELECT id FROM documents WHERE deleted_at IS NULL ORDER BY id")
      .all() as { id: string }[];
    const insertLink = db.prepare(
      `INSERT INTO document_tags (id, document_id, tag_id, source, confidence, needs_review, created_at, updated_at)
       VALUES (?, ?, ?, 'user', NULL, 0, ?, ?)`,
    );
    let documentTagLinks = 0;
    for (const [index, doc] of docs.entries()) {
      if (index % 3 === 0) {
        const firstTag = tagIds[index % tagIds.length];
        if (firstTag) {
          insertLink.run(randomUUID(), doc.id, firstTag, now, now);
          documentTagLinks += 1;
        }
      }
      if (index % 7 === 0) {
        const secondTag = tagIds[(index + 2) % tagIds.length];
        if (secondTag && secondTag !== tagIds[index % tagIds.length]) {
          insertLink.run(randomUUID(), doc.id, secondTag, now, now);
          documentTagLinks += 1;
        }
      }
    }

    // Expand the seeded Note conversation to LONG_CONVERSATION_TURNS historical turns.
    const conv = db
      .prepare(
        `SELECT c.id, c.mind_id, COALESCE(m.title, '') AS title
         FROM own_ai_conversations c
         LEFT JOIN minds m ON m.id = c.mind_id
         WHERE c.deleted_at IS NULL
         ORDER BY c.created_at ASC
         LIMIT 1`,
      )
      .get() as { id: string; mind_id: string; title: string } | undefined;
    let conversationTurns = 0;
    if (conv) {
      const existing = db
        .prepare(
          "SELECT COUNT(*) AS n FROM own_ai_turns WHERE conversation_id = ? AND deleted_at IS NULL",
        )
        .get(conv.id) as { n: number };
      conversationTurns = Number(existing.n ?? 0);
      const insertTurn = db.prepare(
        `INSERT INTO own_ai_turns (
          id, conversation_id, request, selection, reply, outcome, problem,
          created_at, updated_at, mind_id, mind_title
        ) VALUES (?, ?, ?, '', ?, 'landed', NULL, ?, ?, ?, ?)`,
      );
      const baseMs = Date.now() - LONG_CONVERSATION_TURNS * 60_000;
      for (let i = conversationTurns; i < LONG_CONVERSATION_TURNS; i += 1) {
        const at = new Date(baseMs + i * 45_000).toISOString();
        const req = zh
          ? `第 ${i + 1} 轮核对：请总结第 ${(i % 6) + 1} 号泊位的成本、潮汐窗口和检修安排。`
          : `Turn ${i + 1}: summarize berth ${(i % 6) + 1} costs, tide windows, and repair timing.`;
        const rep = zh
          ? `第 ${i + 1} 轮回复：根据港口记录，第 ${(i % 6) + 1} 号泊位本季度费用低于预算 4%，夜班引航员排班稳定，照明和疏浚安排已列入下周计划。`
          : `Reply ${i + 1}: harbour records confirm berth ${(i % 6) + 1} stayed 4% under budget this quarter, night shift pilot cover is scheduled, and lighting and dredging are queued for next week.`;
        insertTurn.run(randomUUID(), conv.id, req, rep, at, at, conv.mind_id, conv.title);
        conversationTurns += 1;
      }
    }

    return { tags: tagIds.length, documentTagLinks, conversationTurns };
  } finally {
    db.close();
  }
}

/** Builds the 500-sentence Note with ~80 Citations, check marks, and comments. */
function buildLargeNoteBlocks(
  citations: readonly Citation[],
  zh: boolean,
): { blocks: PlannedBlock[]; citationsUsed: number; checksUsed: number } {
  const blocks: PlannedBlock[] = [];
  let citeAt = 0;
  let checksUsed = 0;
  const sections = 10;
  const paragraphsPerSection = 5;
  const sentencesPerParagraph = LONG_NOTE_SENTENCES / (sections * paragraphsPerSection); // 10
  for (let s = 0; s < sections; s += 1) {
    blocks.push({
      heading: zh ? `第 ${s + 1} 部分：北码头巡查记录` : `Section ${s + 1}: North quay survey`,
    });
    for (let p = 0; p < paragraphsPerSection; p += 1) {
      const runs: Run[] = [];
      const paraIndex = s * paragraphsPerSection + p;
      for (let k = 0; k < sentencesPerParagraph; k += 1) {
        const sentenceNo = paraIndex * sentencesPerParagraph + k + 1;
        const text = zh
          ? `第 ${sentenceNo} 句：泊位 ${(sentenceNo % 8) + 1} 在第 ${(sentenceNo % 12) + 1} 周记录了 ${120 + (sentenceNo % 45)} 次靠泊作业并核对了照明预算。`
          : `Sentence ${sentenceNo}: berth ${(sentenceNo % 8) + 1} logged ${120 + (sentenceNo % 45)} vessel calls in week ${(sentenceNo % 12) + 1} and verified the lighting budget.`;
        if (k === 2 && citeAt < Math.min(80, citations.length)) {
          const citation = citations[citeAt];
          citeAt += 1;
          if (citation) {
            runs.push({ text: `${citation.quote} ` }, { citation }, { text: " " });
            continue;
          }
        }
        if (k === 6 && paraIndex % 2 === 0 && checksUsed < 24) {
          const state = CHECK_STATES[checksUsed % CHECK_STATES.length] ?? "supported";
          const evidence = citations[checksUsed % citations.length] ?? null;
          runs.push({
            check: {
              id: `large-note-check-${checksUsed}`,
              state,
              text: state === "supported" && evidence ? evidence.quote : text,
              evidence,
            },
          });
          runs.push({ text: " " });
          checksUsed += 1;
          continue;
        }
        if (k === 8 && p === 0 && s < 6) {
          runs.push({
            comment: {
              id: `large-comment-${s}`,
              on: zh ? `第 ${sentenceNo} 句待复核` : `sentence ${sentenceNo} review`,
              said: zh
                ? "请在下周会议前核对这项数据。"
                : "Verify this figure before next week's review.",
            },
          });
          runs.push({ text: " " });
          continue;
        }
        runs.push({ text: `${text} ` });
      }
      blocks.push({ runs });
    }
  }
  return { blocks, citationsUsed: citeAt, checksUsed };
}

/** Builds a Note containing a large 50-row × 6-column table plus a picture and summary text. */
async function createLargeTableNote(
  window: Page,
  title: string,
  folderId: string | null,
  zh: boolean,
): Promise<string> {
  const id = () => ({ id: crypto.randomUUID() });
  const paragraph = (text: string) => mindNode("paragraph", id(), [text]);
  const heading = (text: string) => mindNode("heading", { ...id(), level: 2 }, [text]);
  const headers = zh
    ? ["泊位", "季度", "靠泊次数", "收入（万）", "维护费用", "状态"]
    : ["Berth", "Quarter", "Calls", "Revenue", "Maintenance", "Status"];
  const rows: string[][] = [headers];
  for (let r = 1; r <= LARGE_TABLE_ROWS; r += 1) {
    rows.push([
      zh ? `泊位 ${((r - 1) % 12) + 1}` : `Berth ${((r - 1) % 12) + 1}`,
      zh ? `第${((r - 1) % 4) + 1}季` : `Q${((r - 1) % 4) + 1}`,
      String(80 + r * 3),
      `${(310 + r * 4.5).toFixed(1)}`,
      `${(28 + (r % 9) * 2.5).toFixed(1)}`,
      r % 5 === 0 ? (zh ? "待复核" : "Review") : zh ? "正常" : "On track",
    ]);
  }
  const doc = new Y.Doc();
  doc.getXmlFragment(MIND_CONTENT_FIELD).push([
    heading(title),
    paragraph(
      zh
        ? "下表汇总了过去半年的港口泊位运营、收入与维护记录。"
        : "This ledger tracks six months of harbour berth operations, revenue, and maintenance.",
    ),
    mindNode(
      "table",
      id(),
      rows.map((cells, rowIndex) =>
        mindNode(
          "tableRow",
          {},
          cells.map((cell) =>
            mindNode(rowIndex === 0 ? "tableHeader" : "tableCell", { colspan: 1, rowspan: 1 }, [
              paragraph(cell),
            ]),
          ),
        ),
      ),
    ),
    mindNode("picture", { ...id(), src: PICTURE, alt: title, width: "240", height: "120" }),
  ]);
  const update = Array.from(Y.encodeStateAsUpdate(doc));
  return viaCore(
    window,
    async (core, [name, folder, bytes]) => {
      const mind = await core.createMind({ title: name, ...(folder ? { folderId: folder } : {}) });
      await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
      await core.saveCheckpoint(mind.id, "idle");
      await core.closeMind(mind.id);
      return mind.id;
    },
    [title, folderId, update] as const,
  );
}

/**
 * Builds the large, long-used Library through the core once per job/language, ready to be copied
 * for each seed: ~600 mixed Documents (including ~240 in a Linked folder), ~150 Notes across
 * nested Folders + a kept-inside Folder, a 500-sentence Note, a 50-row table Note, ~300 Citations
 * and stored checks, Tags, a long Transcript, and a long conversation.
 */
export async function makeLargeLibrary(
  places: Places,
  linkedDir: string,
  language: Language,
): Promise<LargeLibraryCounts> {
  const started = Date.now();
  const zh = language === "zh-CN";
  const say = CONTENT[language];
  const corpusDir = join(places.sources, "corpus");
  await mkdir(join(places.home, "Downloads"), { recursive: true });
  await mkdir(corpusDir, { recursive: true });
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
  const longVttPath = join(
    places.sources,
    zh ? "港口季度评审转写稿.vtt" : "Harbour quarterly review transcript.vtt",
  );
  await writeFile(longVttPath, buildLongTranscriptVtt(LONG_TRANSCRIPT_CUES, zh));

  const offset = zh ? 50_000 : 10_000;
  const addedFiles = await writeCorpus(corpusDir, {
    first: offset,
    count: ADDED_CORPUS_COUNT,
    lines: 6,
  });
  const linkedFiles = await writeCorpus(linkedDir, {
    first: offset + ADDED_CORPUS_COUNT,
    count: LINKED_CORPUS_COUNT,
    subfolders: 12,
    lines: 6,
  });

  const { app, window } = await launch(places);
  let foldersCount = 0;
  let keepInsideFolders = 0;
  let keepInsideDocuments = 0;
  let totalCitations = 0;
  let totalCheckMarks = 0;

  try {
    await setLanguage(window, language);
    await acceptPlainTextKeys(window);
    await connectOwnAiStandIn(window);

    await addDocuments(window, [
      join(places.sources, "Costs.md"),
      join(places.sources, "Harbour guide.pdf"),
      longVttPath,
    ]);
    for (let at = 0; at < addedFiles.length; at += 60) {
      const batch = addedFiles.slice(at, at + 60).map((file) => join(corpusDir, file.path));
      await viaCore(window, (core, paths) => core.addDocuments(paths), batch);
    }
    await viaCore(window, (core, dir) => core.addLinkedFolder(dir), linkedDir);
    const documents = await documentsSettled(window, TOTAL_DOCUMENTS, 25);

    await viaCore(
      window,
      async (core, folder) => {
        await core.setOutputLocation(folder);
        await core.connectCalendar("mac");
        await core.connectCalendar("google");
      },
      places.out,
    );

    // Nested Folders (3 levels) + kept-inside Folder (`keepInside: true`).
    const folderSetup = await viaCore(
      window,
      async (core, isZh) => {
        const mk = (name: string, parentId?: string, keepInside?: boolean) =>
          core.createLibraryGroup({
            name,
            description: "",
            ...(parentId ? { parentId } : {}),
            ...(keepInside ? { keepInside: true } : {}),
          });
        const ops = await mk(isZh ? "泊位运营" : "Berth Ops");
        const fin = await mk(isZh ? "潮汐台账" : "Tide Ledger");
        const legal = await mk(isZh ? "引航调度" : "Pilot Desk");
        const walled = await mk(isZh ? "港口密库" : "Harbour Vault", undefined, true);

        const northQuay = await mk(isZh ? "北码头" : "North Quay", ops.id);
        const fleet = await mk(isZh ? "船员排班" : "Vessel Crew", ops.id);
        const budgets = await mk(isZh ? "干船坞" : "Drydock", fin.id);
        const audits = await mk(isZh ? "船台检修" : "Slipway", fin.id);
        const contracts = await mk(isZh ? "南栈桥" : "South Pier", legal.id);
        const permits = await mk(isZh ? "货运码头" : "Cargo Wharf", legal.id);
        const boardPapers = await mk(isZh ? "保密泊位" : "Restricted Berth", walled.id, true);

        const lighting = await mk(isZh ? "系泊日志" : "Mooring", northQuay.id);
        const dredging = await mk(isZh ? "航道疏浚" : "Dredging", northQuay.id);
        const q1 = await mk(isZh ? "吊机堆场" : "Crane Yard", budgets.id);
        const q2 = await mk(isZh ? "灯塔巡检" : "Beacon Log", budgets.id);

        const regularIds = [
          ops.id,
          fin.id,
          legal.id,
          northQuay.id,
          fleet.id,
          budgets.id,
          audits.id,
          contracts.id,
          permits.id,
          lighting.id,
          dredging.id,
          q1.id,
          q2.id,
        ];
        const walledIds = [walled.id, boardPapers.id];
        const docs = (await core.listDocuments()).filter(
          (d) =>
            d.linkedFolderId === null &&
            d.kind !== "transcript" &&
            !d.path.endsWith("Costs.md") &&
            !d.path.endsWith("Harbour guide.pdf"),
        );
        let filedWalled = 0;
        for (const [index, doc] of docs.slice(0, 160).entries()) {
          if (index < 40) {
            const target = walledIds[index % walledIds.length];
            if (target) {
              await core.assignDocumentGroup(doc.id, target);
              filedWalled += 1;
            }
          } else {
            const target = regularIds[index % regularIds.length];
            if (target) await core.assignDocumentGroup(doc.id, target);
          }
        }
        return {
          regularIds,
          walledIds,
          foldersCount: regularIds.length + walledIds.length,
          keepInsideFolders: walledIds.length,
          keepInsideDocuments: filedWalled,
        };
      },
      zh,
    );
    foldersCount = folderSetup.foldersCount;
    keepInsideFolders = folderSetup.keepInsideFolders;
    keepInsideDocuments = folderSetup.keepInsideDocuments;

    // 300 real Citations verified against corpus Passages.
    const citations = await citationsOf(
      window,
      [...addedFiles, ...linkedFiles],
      documents,
      TARGET_CITATIONS,
    );
    totalCitations = citations.length;

    // Note 1: 500-sentence Note.
    const largeNote = buildLargeNoteBlocks(citations, zh);
    totalCheckMarks += largeNote.checksUsed;
    const largeNoteUpdate = Array.from(noteUpdate(largeNote.blocks));
    const largeNoteId = await viaCore(
      window,
      async (core, [title, folderId, bytes]) => {
        const mind = await core.createMind({ title, folderId });
        await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
        await core.saveCheckpoint(mind.id, "idle");
        await core.closeMind(mind.id);
        return mind.id;
      },
      [say.long, folderSetup.regularIds[3] ?? null, largeNoteUpdate] as const,
    );

    // Note 2: Large 50-row table Note.
    const largeTableTitle = zh ? "季度港口台账" : "Quarterly harbour ledger";
    const largeTableId = await createLargeTableNote(
      window,
      largeTableTitle,
      folderSetup.regularIds[5] ?? null,
      zh,
    );

    // Note 3: Brief Note with real Check + Citations + AI conversation.
    const id = () => ({ id: crypto.randomUUID() });
    const paragraph = (text: string) => mindNode("paragraph", id(), [text]);
    const heading = (text: string) => mindNode("heading", { ...id(), level: 2 }, [text]);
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
    const costsId =
      documents.find((each) => each.path.endsWith("Costs.md"))?.id ?? documents[0]?.id ?? "";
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

    // Remaining 147 Notes distributed across nested Folders (including kept-inside Folder),
    // carrying the remaining ~220 Citations and stored claimCheck marks.
    const remainingNotes = TOTAL_NOTES - 3;
    const allFolderIds = [...folderSetup.regularIds, ...folderSetup.walledIds];
    let nextCite = largeNote.citationsUsed;
    const plannedBatch: {
      title: string;
      folderId: string | null;
      bytes: number[];
      checkpoint: boolean;
    }[] = [];
    for (let i = 0; i < remainingNotes; i += 1) {
      const inWalled = i < 15;
      const folderId = inWalled
        ? (folderSetup.walledIds[i % folderSetup.walledIds.length] ?? null)
        : i % 10 === 0
          ? null
          : (allFolderIds[i % folderSetup.regularIds.length] ?? null);
      const blocks: PlannedBlock[] = [
        { heading: zh ? `专题笔记 ${i + 1}` : `Topic note ${i + 1}` },
      ];
      const citesForNote = i < 75 ? 2 : 1;
      for (let p = 0; p < 3; p += 1) {
        const runs: Run[] = [
          {
            text: zh
              ? `记录 ${i + 1}-${p + 1}：港口运营团队复核了泊位使用率、设备维修与季度费用。`
              : `Entry ${i + 1}-${p + 1}: operations reviewed berth utilization, maintenance, and quarterly spend. `,
          },
        ];
        if (p < citesForNote && nextCite < citations.length) {
          const citation = citations[nextCite];
          nextCite += 1;
          if (citation) runs.push({ text: `${citation.quote} ` }, { citation });
        }
        blocks.push({ runs });
      }
      if (i % 2 === 0) {
        const state = CHECK_STATES[i % CHECK_STATES.length] ?? "supported";
        const evidence = citations[i % citations.length] ?? null;
        blocks.push({
          runs: [
            {
              check: {
                id: `bulk-check-${i}`,
                state,
                text:
                  state === "supported" && evidence
                    ? evidence.quote
                    : zh
                      ? `据说第 ${(i % 6) + 1} 号泊位本季度停工三天。`
                      : `Reportedly berth ${(i % 6) + 1} closed for three days this quarter.`,
                evidence,
              },
            },
          ],
        });
        totalCheckMarks += 1;
      }
      plannedBatch.push({
        title: inWalled
          ? zh
            ? `保密备忘 ${i + 1}`
            : `Confidential brief ${i + 1}`
          : zh
            ? `运营笔记 ${i + 1}`
            : `Harbour note ${i + 1}`,
        folderId,
        bytes: Array.from(noteUpdate(blocks)),
        checkpoint: i % 5 === 0,
      });
    }
    for (let at = 0; at < plannedBatch.length; at += 30) {
      const chunk = plannedBatch.slice(at, at + 30);
      await viaCore(
        window,
        async (core, batch) => {
          for (const item of batch) {
            const mind = await core.createMind({
              title: item.title,
              ...(item.folderId ? { folderId: item.folderId } : {}),
            });
            await core.applyMindUpdate(mind.id, new Uint8Array(item.bytes));
            if (item.checkpoint) await core.saveCheckpoint(mind.id, "idle");
            await core.closeMind(mind.id);
          }
        },
        chunk,
      );
    }

    // Saved file check + real recorded Meeting.
    await seedSavedFileCheck(window, places.sources, { documentId: costsId, quote: say.cited });
    await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    await transcriptSaved(window);

    // Leave the 500-sentence Note and large-table Note open as tabs so the walk meets them early.
    await searchAll(window, largeTableTitle);
    await openFromAllByKey(window, `mind:${largeTableId}`);
    await searchAll(window, say.long);
    await openFromAllByKey(window, `mind:${largeNoteId}`);
    await searchAll(window, "");
    await window.locator(`[data-testid="mind-tab"][data-mind-id="${largeNoteId}"]`).click();
    await app.close();
  } catch (error) {
    await forceQuit(app).catch(() => undefined);
    throw error;
  }

  const seeded = seedTagsAndConversationHistory(places.data, language);
  return {
    documents: TOTAL_DOCUMENTS,
    linkedDocuments: LINKED_CORPUS_COUNT,
    notes: TOTAL_NOTES,
    folders: foldersCount,
    keepInsideFolders,
    keepInsideDocuments,
    tags: seeded.tags,
    documentTagLinks: seeded.documentTagLinks,
    citations: totalCitations,
    checkMarks: totalCheckMarks,
    longNoteSentences: LONG_NOTE_SENTENCES,
    largeTableRows: LARGE_TABLE_ROWS,
    transcriptCues: LONG_TRANSCRIPT_CUES,
    conversationTurns: seeded.conversationTurns,
    buildMs: Date.now() - started,
  };
}
