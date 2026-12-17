/**
 * When a changed path in a Linked folder is reported (#4407): once it has stood still, its size
 * and modified time the same at two looks apart, and is finished, as far as the system says
 * (`lookAt`). A normal save stands still at once and is reported after two looks `settleMs` apart.
 * A file seen being written for a while must stand still for half that time, unless it ends as a
 * file of its kind does. Reads of one path are limited in rate, not delayed: a burst of saves and
 * saves at any human pace show at once, while a file written to without pause (a log) waits for a
 * read to be free, and so is read a few times and then once it stops. A file that stands still unfinished, a copy
 * stalled on a slow drive, is looked at less and less often until it is finished, and reported
 * anyway once it has stood still for `GIVE_UP_MS`, as a copy that ended early never finishes.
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
/** Reads of one path that can follow one another at once, and how fast one more becomes free. */
const QUICK_READS = 8;
const READ_FREED_MS = 10_000;
const READS_KEPT = 4_096;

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
/** How much of a file's end to read: a zip's end record with the longest comment, a PDF's last line. */
const ZIP_TAIL = 22 + 65_535;
const PDF_TAIL = 1_024;
const ZIP_END = Buffer.from("PK\x05\x06", "latin1");

/** A zip ends with its end record, whose comment runs exactly to the end of the file. */
function zipEnds(tail: Buffer): boolean {
  let at = tail.lastIndexOf(ZIP_END);
  while (at >= 0) {
    if (at + 22 <= tail.length && at + 22 + tail.readUInt16LE(at + 20) === tail.length) return true;
    at = at === 0 ? -1 : tail.lastIndexOf(ZIP_END, at - 1);
  }
  return false;
}

/** A PDF ends with its trailer's last lines, "startxref", an offset and "%%EOF", perhaps blank space. */
const PDF_END = /(^|[\r\n])startxref[\r\n \t]+\d+[\r\n \t]+%%EOF[\s\0]*$/;

function pdfEnds(tail: Buffer): boolean {
  return PDF_END.test(tail.toString("latin1"));
}

async function tailOf(path: string, size: number, length: number): Promise<Buffer> {
  const take = Math.min(size, length);
  const handle = await open(path, "r");
  try {
    const tail = Buffer.alloc(take);
    const { bytesRead } = await handle.read(tail, 0, take, size - take);
    return tail.subarray(0, bytesRead);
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
    if (kind === ".pdf" || ZIP_FILES.has(kind)) {
      const zip = kind !== ".pdf";
      const tail = await tailOf(path, info.size, zip ? ZIP_TAIL : PDF_TAIL);
      const ends = zip ? zipEnds(tail) : pdfEnds(tail);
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
  /** The least it stands still: longer while no read of the path is free. */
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
  const reads = new Map<string, { free: number; at: number }>();
  let closed = false;

  const freeReads = (path: string, now: number): number => {
    const last = reads.get(path);
    return last ? Math.min(QUICK_READS, last.free + (now - last.at) / READ_FREED_MS) : QUICK_READS;
  };

  /** The usual two looks while a read is free; otherwise as long as it takes one to be freed. */
  const baseFor = (path: string, now: number): number =>
    Math.max(settleMs, (1 - freeReads(path, now)) * READ_FREED_MS);

  const standstillMs = (entry: Pending, now: number) =>
    Math.max(entry.baseMs, Math.min((now - entry.first) / 2, LONGEST_STANDSTILL_MS));

  const reported = (path: string, now: number) => {
    reads.set(path, { free: freeReads(path, now) - 1, at: now });
    if (reads.size <= READS_KEPT) return;
    for (const each of reads.keys()) if (freeReads(each, now) >= QUICK_READS) reads.delete(each);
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
