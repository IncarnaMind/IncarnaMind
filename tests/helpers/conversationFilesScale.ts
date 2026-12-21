import { randomUUID } from "node:crypto";
import { lstat, readdir, stat, statfs, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { type Core, DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";

const EN_LINE = (doc: number, line: number) =>
  `Document ${doc}, line ${line}: the quarterly metric for region ${line % 97} rose by ${line % 17} percent after the review.\n`;
const ZH_LINE = (doc: number, line: number) =>
  `文档${doc}第${line}行：第${line % 97}区的季度指标在复核后上升了百分之${line % 17}。\n`;
const PAGE_BYTES = 4000;

/** UTF-8 sizes spread evenly on a log scale from 1 kB to 500 kB, one per Document. */
export function documentTextBytes(count: number): number[] {
  if (count === 1) return [1024];
  return Array.from({ length: count }, (_, i) => Math.round(1024 * 500 ** (i / (count - 1))));
}

function pagesOf(doc: number, zh: boolean, targetBytes: number): string[] {
  const pages: string[] = [];
  let page = "";
  let pageBytes = 0;
  let total = 0;
  for (let line = 1; total < targetBytes; line += 1) {
    const text = zh ? ZH_LINE(doc, line) : EN_LINE(doc, line);
    const bytes = Buffer.byteLength(text, "utf8");
    page += text;
    pageBytes += bytes;
    total += bytes;
    if (pageBytes >= PAGE_BYTES) {
      pages.push(page);
      page = "";
      pageBytes = 0;
    }
  }
  if (page !== "") pages.push(page);
  return pages;
}

export interface SyntheticLibrary {
  readonly folderIds: readonly string[];
  readonly documentIds: readonly string[];
  readonly textBytes: number;
}

/**
 * Builds a Library of `count` ready Documents, half English and half Chinese, in `folderCount`
 * Folders made through the core. The Documents' rows go straight into the database, as the
 * 2,000-Document case in conversationFiles.test.ts does, so that building 160 MB of text takes
 * seconds rather than a full extraction run. Each has a small file in `sourceDir` whose size and
 * modified time match its row: a row whose file is missing sends the Library's retry pass over
 * it every few hundred milliseconds in tests, which is not what a User's Library does.
 */
export async function buildSyntheticLibrary(
  core: Core,
  dataDir: string,
  sourceDir: string,
  count: number,
  folderCount = 40,
  sizes: readonly number[] = documentTextBytes(count),
): Promise<SyntheticLibrary> {
  const folderIds: string[] = [];
  for (let f = 0; f < folderCount; f += 1) {
    const folder = await core.createLibraryGroup({
      name: f % 2 === 0 ? `Folder ${f}` : `文件夹 ${f}`,
      description: "",
    });
    folderIds.push(folder.id);
  }
  const documentIds: string[] = [];
  let textBytes = 0;
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const nowIso = new Date().toISOString();
  const files: { path: string; size: number; mtimeMs: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    const path = join(sourceDir, `source-${i}.md`);
    await writeFile(path, `# Source ${i}\n`);
    const info = await stat(path);
    files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
  }
  try {
    for (let start = 0; start < count; start += 100) {
      db.transaction(() => {
        for (let i = start; i < Math.min(count, start + 100); i += 1) {
          const zh = i % 2 === 1;
          const docId = randomUUID();
          documentIds.push(docId);
          const hash = `scale-${i}-v1`;
          const name = zh ? `报告-${i}` : `Report-${i}`;
          const file = files[i];
          const folderId = folderIds[i % folderCount];
          if (!file || !folderId) throw new Error(`No source file or Folder for Document ${i}`);
          db.run(
            `INSERT INTO documents (id, name, path, kind, size, file_mtime_ms, status, file_status, source_kind, content_hash, created_at, updated_at)
             VALUES (?, ?, ?, 'markdown', ?, ?, 'ready', 'available', 'file', ?, ?, ?)`,
            [docId, name, file.path, file.size, file.mtimeMs, hash, nowIso, nowIso],
          );
          db.run(
            `INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, created_at, updated_at)
             VALUES (?, ?, ?, 'user', 'confirmed', ?, 'req-scale', ?, ?)`,
            [randomUUID(), docId, folderId, hash, nowIso, nowIso],
          );
          const pages = pagesOf(i, zh, sizes[i] ?? 0);
          pages.forEach((text, p) => {
            textBytes += Buffer.byteLength(text, "utf8");
            db.run(
              `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
               VALUES (?, ?, ?, ?, 'page', NULL, NULL, '', ?, ?, ?, ?)`,
              [randomUUID(), docId, hash, p + 1, text, nowIso, nowIso, nowIso],
            );
          });
        }
      });
    }
  } finally {
    db.close();
  }
  return { folderIds, documentIds, textBytes };
}

/** Replaces one Document's text with a new version, as a re-read of a changed file does. */
export function changeDocumentText(dataDir: string, documentId: string, text: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const nextIso = new Date(Date.now() + 1000).toISOString();
  const hash = `changed-${randomUUID()}`;
  try {
    db.transaction(() => {
      db.run("UPDATE documents SET content_hash = ?, updated_at = ? WHERE id = ?", [
        hash,
        nextIso,
        documentId,
      ]);
      db.run(
        "UPDATE document_pages SET content_hash = ?, text = ?, updated_at = ? WHERE document_id = ?",
        [hash, text, nextIso, documentId],
      );
    });
  } finally {
    db.close();
  }
}

export interface FileSnapshot {
  readonly files: ReadonlyMap<string, string>;
  readonly logicalBytes: number;
  readonly allocatedBytes: number;
}

/** Every regular file under `dir` with its inode and change times, and their total sizes. */
export async function snapshotFiles(dir: string): Promise<FileSnapshot> {
  const files = new Map<string, string>();
  let logicalBytes = 0;
  let allocatedBytes = 0;
  const walk = async (current: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const info = await lstat(full, { bigint: true });
        files.set(relative(dir, full), `${info.ino}:${info.mtimeNs}:${info.size}`);
        logicalBytes += Number(info.size);
        allocatedBytes += Number(info.blocks) * 512;
      }
    }
  };
  await walk(dir);
  return { files, logicalBytes, allocatedBytes };
}

/** Paths new or rewritten between two snapshots. */
export function filesWritten(before: FileSnapshot, after: FileSnapshot): string[] {
  return [...after.files.entries()]
    .filter(([path, id]) => before.files.get(path) !== id)
    .map(([path]) => path)
    .sort();
}

/** Bytes free to this process on the volume holding `dir`. */
export async function freeBytes(dir: string): Promise<number> {
  const info = await statfs(dir);
  return info.bavail * info.bsize;
}

/** Records the longest stretch the event loop was blocked between `start` and `stop`. */
export function blockedProbe() {
  const histogram = monitorEventLoopDelay({ resolution: 1 });
  return {
    start: () => {
      histogram.reset();
      histogram.enable();
    },
    stopMs: (): number => {
      histogram.disable();
      return histogram.max / 1e6;
    },
  };
}
