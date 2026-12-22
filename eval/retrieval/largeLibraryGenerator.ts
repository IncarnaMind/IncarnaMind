/**
 * Deterministic test Library generator for large-Library search benchmarks (#3989).
 * Writes real files (.md, .xlsx, .pptx) on disk for plain file search (`rg -il`) comparison and
 * populates an isolated temporary IncarnaMind Library of 12, 200, 2,000, or 10,000 Documents.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Core, createCore, DATABASE_FILE } from "../../src/core";
import { keywordText } from "../../src/core/documents/keywords";
import { ownTextAfter } from "../../src/core/documents/ownText";
import { buildPassages } from "../../src/core/documents/passages";
import { createFakeEmbedder } from "../../src/core/embedding/fake";
import { createFakeCrossEncoder } from "../../src/core/reranking/fake";
import { openDatabase } from "../../src/core/storage";
import { buildAgentShim } from "../../tests/helpers/agents";
import { xlsxOf } from "../../tests/helpers/office";
import { plainDeck } from "../../tests/helpers/pptx";
import {
  DECK_NEEDLES,
  FIGURE_NEEDLES_EN,
  FIGURE_NEEDLES_ZH,
  OWN_NEEDLES,
  WORKBOOK_NEEDLES,
} from "./largeLibraryQueries";

const EN_FILLER =
  "The harbour office maintains operational records in the north quay archive, logging berth schedules, maintenance clearances, and regional budget discipline across each quarter of 2025.";
const ZH_FILLER =
  "华东港务局按季度汇总各港区泊位调度记录、港口安全巡查与财务核算台账，确保2025年度运营报告与季度预算口径一致。";

export interface GeneratedLibrary {
  readonly size: number;
  readonly rootDir: string;
  readonly filesDir: string;
  readonly dataDir: string;
  readonly core: Core;
  close(): Promise<void>;
}

function buildEnFigureDoc(title: string, label: string, value: string): string {
  const sections = Array.from({ length: 12 }, (_, idx) => {
    if (idx === 0 || idx === 2 || idx === 4) {
      return `## Summary ${idx + 1}\n\n${title} reviews Wrenfield operating performance. ${label} reconciliation finished in Q4. ${label} policy stayed unchanged in Q4. ${EN_FILLER}`;
    }
    if (idx === 9) {
      return `## Financial Table\n\n| Metric | Value |\n| --- | --- |\n| ${label} | ${value} |\n\n${EN_FILLER}`;
    }
    return `## Section ${idx + 1}\n\n${EN_FILLER} ${EN_FILLER}`;
  });
  return [`# ${title}`, ...sections].join("\n\n");
}

function buildZhFigureDoc(title: string, label: string, value: string): string {
  const sections = Array.from({ length: 12 }, (_, idx) => {
    if (idx === 0 || idx === 2 || idx === 4) {
      return `## 第${idx + 1}部分 概况\n\n${title}梳理了华东港务季度运营情况。${label}在第4季度完成复核。${label}执行口径在第4季度保持稳定。${ZH_FILLER}`;
    }
    if (idx === 9) {
      return `## 财务明细表\n\n| 项目 | 金额 |\n| --- | --- |\n| ${label} | ${value} |\n\n${ZH_FILLER}`;
    }
    return `## 第${idx + 1}节\n\n${ZH_FILLER} ${ZH_FILLER}`;
  });
  return [`# ${title}`, ...sections].join("\n\n");
}

function buildFillerDoc(index: number): { name: string; text: string } {
  const isZh = index % 4 === 0;
  const num = String(index + 1).padStart(5, "0");
  if (isZh) {
    const name = `华东港务季度运营报告 2025 - 分部${num}`;
    const body = Array.from(
      { length: 6 },
      (_, s) =>
        `## 第${s + 1}节 港口安全与泊位调度\n\n${name}记录了第${(index % 4) + 1}季度港口安全检查、泊位调度与季度预算财务核算情况。${ZH_FILLER}`,
    ).join("\n\n");
    return { name, text: `# ${name}\n\n${body}` };
  }
  const name = `Wrenfield Quarterly Operating Report 2025 - District ${num}`;
  const body = Array.from(
    { length: 6 },
    (_, s) =>
      `## Section ${s + 1}\n\n${name} reviews Wrenfield operating margin, berth scheduling, and regional budget discipline for district ${num}. ${EN_FILLER}`,
  ).join("\n\n");
  return { name, text: `# ${name}\n\n${body}` };
}

async function waitReady(core: Core, ids: readonly string[]): Promise<void> {
  const want = new Set(ids);
  for (let i = 0; i < 600; i += 1) {
    const docs = await core.listDocuments();
    const done = docs.filter(
      (d) => want.has(d.id) && (d.status === "ready" || d.status === "failed"),
    );
    if (done.length >= ids.length) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for needle Documents to process.");
}

function insertFillerBatch(
  dbPath: string,
  fillers: readonly { path: string; name: string; text: string }[],
  folderId: string,
): void {
  const db = openDatabase(dbPath);
  try {
    const now = new Date().toISOString();
    const version = Number(
      db.get<{ v: number }>("SELECT coalesce(max(keywords_version), 2) AS v FROM documents")?.v ??
        2,
    );
    const insertDocSql = `INSERT INTO documents (
         id, content_hash, name, kind, size, status, path, source_kind, file_status,
         keywords_version, created_at, updated_at
       ) VALUES (?, ?, ?, 'markdown', ?, 'ready', ?, 'data-folder', 'available', ?, ?, ?)`;
    const insertNameRowSql =
      "INSERT INTO document_name_rows (document_id) VALUES (?) RETURNING row";
    const insertNameFtsSql =
      "INSERT INTO document_names_fts (rowid, document_id, text) VALUES (?, ?, ?)";
    const insertGroupSql = `INSERT INTO document_groups (
         id, document_id, group_id, source, status, request_id, created_at, updated_at
       ) VALUES (?, ?, ?, 'user', 'accepted', '', ?, ?)`;
    const insertPassageSql = `INSERT INTO passages (
         id, document_id, content_hash, position, page_from, page_to,
         window_from, window_to, text, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`;
    const insertFtsSql = "INSERT INTO passages_fts (rowid, text) VALUES (?, ?)";
    const insertOwnFtsSql = "INSERT INTO passages_own_fts (rowid, text) VALUES (?, ?)";

    db.transaction(() => {
      for (const item of fillers) {
        const docId = randomUUID();
        const hash = createHash("sha256").update(item.text).digest("hex");
        const bytes = Buffer.byteLength(item.text, "utf8");
        db.run(insertDocSql, [docId, hash, item.name, bytes, item.path, version, now, now]);
        const nameRow = Number(db.get<{ row: number }>(insertNameRowSql, [docId])?.row ?? 0);
        db.run(insertNameFtsSql, [nameRow, docId, keywordText(item.name)]);
        db.run(insertGroupSql, [randomUUID(), docId, folderId, now, now]);

        const passages = buildPassages([{ text: item.text, page: 1 }]);
        let prevText: string | null = null;
        for (const p of passages) {
          const seq = Number(
            db.get<{ seq: number }>(insertPassageSql, [
              randomUUID(),
              docId,
              hash,
              p.position,
              p.pageFrom,
              p.pageTo,
              p.windowFrom,
              p.windowTo,
              p.text,
              now,
              now,
            ])?.seq ?? 0,
          );
          const own = ownTextAfter(prevText ?? undefined, p.text);
          db.run(insertFtsSql, [seq, keywordText(p.text)]);
          db.run(insertOwnFtsSql, [seq, keywordText(own)]);
          prevText = p.text;
        }
      }
    });
  } finally {
    db.close();
  }
}

export async function generateLargeLibrary(size: number): Promise<GeneratedLibrary> {
  const rootDir = await mkdtemp(join(tmpdir(), `im-bench-${size}-`));
  const filesDir = join(rootDir, "files");
  const dataDir = join(rootDir, "data");
  await mkdir(filesDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const shimPath = await buildAgentShim();
  const socketPath = join(rootDir, "agent.sock");
  const core = createCore({
    build: "eval",
    paths: {
      dataDir,
      home: join(rootDir, "home"),
      documents: join(rootDir, "Documents"),
    },
    systemLanguages: () => ["en-US"],
    keychain: {
      protection: () => "os",
      allowPlainText: () => {},
      async get() {
        return null;
      },
      async set() {},
      async delete() {},
    },
    browser: {
      open: async () => {
        throw new Error("no browser");
      },
    },
    processes: {
      spawn: () => {
        throw new Error("no spawn");
      },
    },
    embedder: createFakeEmbedder(),
    crossEncoder: createFakeCrossEncoder(),
    rerankingModelSource: { baseUrl: "http://127.0.0.1/", files: [] },
    decisionReadsByDefault: false,
    agents: {
      socketPath,
      launcher: { command: process.execPath, args: [shimPath] },
      version: "0.0.0-bench",
    },
  });

  const folder = await core.createLibraryGroup({ name: "Operations", description: "" });
  const needlePaths: string[] = [];

  if (size >= 40) {
    for (const n of FIGURE_NEEDLES_EN) {
      const p = join(filesDir, `${n.docName}.md`);
      await writeFile(p, buildEnFigureDoc(n.docName, n.label, n.value), "utf8");
      needlePaths.push(p);
    }
    for (const n of FIGURE_NEEDLES_ZH) {
      const p = join(filesDir, `${n.docName}.md`);
      await writeFile(p, buildZhFigureDoc(n.docName, n.label, n.value), "utf8");
      needlePaths.push(p);
    }
    for (const n of WORKBOOK_NEEDLES) {
      const p = join(filesDir, `${n.docName}.xlsx`);
      const buf = xlsxOf([
        {
          name: n.sheetName,
          rows: [
            ["Metric", "FY2025 Amount", "Notes"],
            ["Baseline operating reserve", 910000, "Standard quarterly reserve"],
            [n.metric, Number(n.value), "Approved board budget item"],
          ],
        },
      ]);
      await writeFile(p, buf);
      needlePaths.push(p);
    }
    for (const n of DECK_NEEDLES) {
      const p = join(filesDir, `${n.docName}.pptx`);
      const buf = plainDeck([
        { title: n.docName, lines: ["Quarterly operations briefing", EN_FILLER] },
        { title: n.slideTitle, lines: [`${n.metric}: ${n.value}`, EN_FILLER] },
      ]);
      await writeFile(p, buf);
      needlePaths.push(p);
    }
    for (const n of OWN_NEEDLES) {
      const p = join(filesDir, `${n.docName}.md`);
      const filler = n.category === "own_zh" ? ZH_FILLER : EN_FILLER;
      await writeFile(p, `# ${n.docName}\n\n${filler}\n\n${n.sentence}\n\n${filler}`, "utf8");
      needlePaths.push(p);
    }
  } else {
    // Small 12-Document Library: 2 EN figures, 2 ZH figures, 1 workbook, 1 deck, 2 own, 4 fillers.
    for (const n of FIGURE_NEEDLES_EN.slice(0, 2)) {
      const p = join(filesDir, `${n.docName}.md`);
      await writeFile(p, buildEnFigureDoc(n.docName, n.label, n.value), "utf8");
      needlePaths.push(p);
    }
    for (const n of FIGURE_NEEDLES_ZH.slice(0, 2)) {
      const p = join(filesDir, `${n.docName}.md`);
      await writeFile(p, buildZhFigureDoc(n.docName, n.label, n.value), "utf8");
      needlePaths.push(p);
    }
    for (const n of WORKBOOK_NEEDLES.slice(0, 1)) {
      const p = join(filesDir, `${n.docName}.xlsx`);
      await writeFile(
        p,
        xlsxOf([
          {
            name: n.sheetName,
            rows: [
              ["Metric", "Amount"],
              [n.metric, Number(n.value)],
            ],
          },
        ]),
      );
      needlePaths.push(p);
    }
    for (const n of DECK_NEEDLES.slice(0, 1)) {
      const p = join(filesDir, `${n.docName}.pptx`);
      await writeFile(p, plainDeck([{ title: n.slideTitle, lines: [`${n.metric}: ${n.value}`] }]));
      needlePaths.push(p);
    }
    for (const n of [OWN_NEEDLES[0], OWN_NEEDLES[5]].filter(
      (x): x is (typeof OWN_NEEDLES)[number] => x !== undefined,
    )) {
      const p = join(filesDir, `${n.docName}.md`);
      await writeFile(p, `# ${n.docName}\n\n${n.sentence}`, "utf8");
      needlePaths.push(p);
    }
  }

  const added = await core.addDocuments(needlePaths);
  const needleIds = added.documents.map((d) => d.id);
  await waitReady(core, needleIds);
  for (const id of needleIds) await core.assignDocumentGroup(id, folder.id);

  const fillerCount = Math.max(0, size - needleIds.length);
  if (fillerCount > 0) {
    const fillers: { path: string; name: string; text: string }[] = [];
    for (let i = 0; i < fillerCount; i += 1) {
      const { name, text } = buildFillerDoc(i);
      const filePath = join(filesDir, `${name}.md`);
      await writeFile(filePath, text, "utf8");
      fillers.push({ path: filePath, name, text });
    }
    insertFillerBatch(join(dataDir, DATABASE_FILE), fillers, folder.id);
  }

  return {
    size,
    rootDir,
    filesDir,
    dataDir,
    core,
    async close() {
      await core.close();
      await rm(rootDir, { recursive: true, force: true });
    },
  };
}
