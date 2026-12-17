/**
 * When a changed path in a Linked folder is reported (#4407): once it has stood still, its size
 * and modified time the same at two looks apart, and is finished, as far as the system says
 * (`lookAt`). A normal save stands still at once and is reported after two looks `settleMs` apart.
 * A file seen being written for a while must stand still for half that time, unless it ends as a
 * file of its kind does, and one that changes again soon after it was reported (a log, a download)
 * twice as long as the time before, so neither is read over and over. A file that stands still unfinished, a copy stalled on a slow
 * drive, is looked at less and less often until it is finished, and reported anyway once it has
 * stood still for `GIVE_UP_MS`, as a copy that ended early never finishes.
 */
import type { Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { extname } from "node:path";

export interface Look {
  /** Type, size and modified time, or "gone". */
  signature: string;
  /** False while the system says the file is still being written. */
  finished: boolean;
  /** It ends as a file of its kind does (a PDF, an Office file): it was written whole. */
  ends?: boolean;
}

/** How long an unfinished file has to stand still before it is reported all the same. */
export const GIVE_UP_MS = 180_000;
/** The longest wait between two looks at an unfinished file. */
const UNFINISHED_LOOK_MS = 5_000;
/** The longest a file must stand still, however long it was written or read again. */
const LONGEST_STANDSTILL_MS = 60_000;
/** A change this soon after a file was reported counts as reading it again. */
const REREAD_SOON_MS = 30_000;
const REREADS_KEPT = 4_096;

/** The creation date Finder gives a file it is copying (Carbon's `kMagicBusyCreationDate`). */
const FINDER_BUSY_BIRTH_MS = Date.UTC(1984, 0, 24, 8);
const ZIP_FILES = new Set([
  ".docx",
  ".docm",
  ".xlsx",
  ".xlsm",
  ".pptx",
  ".pptm",
  ".odt",
  ".ods",
  ".odp",
  ".epub",
  ".zip",
]);
/** A zip's end record, within the longest comment after it, and a PDF's last line. */
const ZIP_END = { tail: 22 + 65_535, text: "PK\x05\x06" };
const PDF_END = { tail: 1_024, text: "%%EOF" };

async function tailHas(path: string, size: number, length: number, mark: string): Promise<boolean> {
  const take = Math.min(size, length);
  if (take < mark.length) return false;
  const handle = await open(path, "r");
  try {
    const tail = Buffer.alloc(take);
    await handle.read(tail, 0, take, size - take);
    return tail.includes(mark, 0, "latin1");
  } finally {
    await handle.close();
  }
}

/**
 * Whether the file at `path` is finished: not being copied by Finder, not locked by the program
 * writing it (Windows), and, for a PDF or a zip (Office files), ending as one does. A file with a
 * size but nothing on disk is a cloud placeholder on macOS, left to the library, which never reads
 * one: reading its end would download it.
 */
async function finished(path: string, info: Stats): Promise<Omit<Look, "signature">> {
  const mac = process.platform === "darwin";
  if (mac && info.birthtimeMs === FINDER_BUSY_BIRTH_MS) return { finished: false };
  if (mac && info.size > 0 && info.blocks === 0) return { finished: true };
  const kind = extname(path).toLowerCase();
  try {
    const mark = kind === ".pdf" ? PDF_END : ZIP_FILES.has(kind) ? ZIP_END : null;
    if (mark) {
      const ends = await tailHas(path, info.size, mark.tail, mark.text);
      return { finished: ends, ends };
    }
    if (process.platform === "win32") await (await open(path, "r")).close();
    return { finished: true };
  } catch (error) {
    // Anything else is for the reader to say, as a Problem with the file.
    return { finished: (error as NodeJS.ErrnoException).code !== "EBUSY" };
  }
}

/** What a look at `path` finds. */
export async function lookAt(path: string): Promise<Look> {
  try {
    const info = await lstat(path);
    const signature = `${info.isDirectory() ? "d" : "f"}:${info.size}:${info.mtimeMs}`;
    if (!info.isFile()) return { signature, finished: true };
    return { signature, ...(await finished(path, info)) };
  } catch {
    return { signature: "gone", finished: true };
  }
}

interface Pending {
  timer?: ReturnType<typeof setTimeout>;
  signature?: string;
  /** When it began to change this time, and when its signature last changed. */
  first: number;
  since: number;
  /** Seen standing still unfinished: its next change begins anew. */
  stood?: boolean;
  /** The least it stands still: longer for a file read again soon after it was reported. */
  baseMs: number;
}

export interface Settler {
  /** A change at `path`; `signature` when a sweep has just seen it. */
  touched(path: string, signature?: string): void;
  waiting(path: string): boolean;
  close(): void;
}

export function createSettler(
  settleMs: number,
  report: (path: string, signature: string) => void,
  look: (path: string) => Promise<Look> = lookAt,
): Settler {
  const pending = new Map<string, Pending>();
  const rereads = new Map<string, { count: number; at: number }>();
  let closed = false;

  const baseFor = (path: string, now: number): number => {
    const last = rereads.get(path);
    if (last && now - last.at <= REREAD_SOON_MS) {
      return Math.min(settleMs * 2 ** last.count, LONGEST_STANDSTILL_MS);
    }
    rereads.delete(path);
    return settleMs;
  };

  const standstillMs = (entry: Pending, now: number) =>
    Math.max(entry.baseMs, Math.min((now - entry.first) / 2, LONGEST_STANDSTILL_MS));

  const reported = (path: string, now: number) => {
    rereads.set(path, { count: (rereads.get(path)?.count ?? 0) + 1, at: now });
    if (rereads.size <= REREADS_KEPT) return;
    for (const [each, { at }] of rereads) if (now - at > REREAD_SOON_MS) rereads.delete(each);
  };

  const changed = (entry: Pending, now: number) => {
    if (entry.stood) entry.first = now;
    entry.stood = false;
    entry.since = now;
  };

  const schedule = (path: string, entry: Pending, ms: number) => {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void settle(path, entry), ms);
    entry.timer.unref?.();
  };

  const settle = async (path: string, entry: Pending) => {
    const seen = await look(path);
    if (closed || pending.get(path) !== entry) return;
    const now = Date.now();
    if (entry.signature !== seen.signature) {
      entry.signature = seen.signature;
      changed(entry, now);
      schedule(path, entry, seen.ends ? entry.baseMs : standstillMs(entry, now));
      return;
    }
    if (!seen.finished && now - entry.since < GIVE_UP_MS) {
      entry.stood = true;
      const stillMs = Math.min(2 * (now - entry.since), UNFINISHED_LOOK_MS);
      schedule(path, entry, Math.max(entry.baseMs, stillMs));
      return;
    }
    pending.delete(path);
    reported(path, now);
    report(path, seen.signature);
  };

  return {
    touched(path, signature) {
      if (closed) return;
      const now = Date.now();
      const entry = pending.get(path);
      if (entry) {
        entry.signature = undefined;
        changed(entry, now);
        schedule(path, entry, entry.baseMs);
        return;
      }
      const created: Pending = {
        first: now,
        since: now,
        baseMs: baseFor(path, now),
        ...(signature !== undefined && { signature }),
      };
      pending.set(path, created);
      schedule(path, created, created.baseMs);
    },
    waiting: (path) => pending.has(path),
    close() {
      closed = true;
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
    },
  };
}
