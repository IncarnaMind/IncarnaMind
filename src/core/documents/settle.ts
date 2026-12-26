/**
 * When a changed path in a Linked folder is reported (#4407): once it has stood still, its size
 * and modified time the same at two looks apart, and is finished, as far as the system says
 * (`lookAt`). A normal save stands still at once and is reported after two looks `settleMs` apart.
 * A file seen being written for a while must stand still for half that time, unless it ends as a
 * file of its kind does, so a copy written without pause isn't read over and over. A file that
 * stands still unfinished, a copy stalled on a slow drive, is looked at less and less often until
 * it is finished, and reported anyway once it has stood still for `GIVE_UP_MS`, as a copy that
 * ended early never finishes, or for `HELD_REPORT_MS` when another program holds it. Saves are
 * reported after the usual two looks however often they come, so a file appended to with pauses
 * (a log) is read at each pause.
 */
import type { BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { extname } from "node:path";
import { isHeldToRead } from "../heldFile";
import { fileSignatureOf, isOnlineOnly, mtimeMsOf, type OnlineOnlyCheck } from "./files";

export interface Look {
  /** Type, size and modified time, or "gone". */
  signature: string;
  /** False while the system says the file is still being written. */
  finished: boolean;
  /** Another program holds it, so nobody else can read it (Windows). */
  held?: boolean;
  /** It ends as a file of its kind does (a PDF, an Office file): it was written whole. */
  ends?: boolean;
}

/** How long an unfinished file has to stand still before it is reported all the same. */
export const GIVE_UP_MS = 180_000;
/** How long a file another program holds has to stand still before it is reported. */
export const HELD_REPORT_MS = 5_000;
/** The longest wait between two looks at an unfinished file. */
const UNFINISHED_LOOK_MS = 5_000;
/** The longest a file must stand still, however long it was written. */
const LONGEST_STANDSTILL_MS = 60_000;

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

/** A PDF ends with its trailer's last lines, "startxref", an offset and "%%EOF". */
const PDF_END = /(^|[\r\n])startxref[\r\n \t]+\d+[\r\n \t]+%%EOF$/;
/** The most blank space after the trailer looked past: more is likelier a copy that sized the file first. */
const PDF_BLANK_MOST = 1_048_576;
const PDF_CHUNK = 65_536;

/** PDF white space: NUL, tab, line feed, form feed, carriage return and space. */
const blank = (byte: number | undefined) =>
  byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;

async function pdfEnds(path: string, size: number): Promise<boolean> {
  let end = size;
  while (end > 0 && size - end < PDF_BLANK_MOST) {
    const asked = Math.min(end, PDF_CHUNK);
    const chunk = await tailOf(path, end, asked);
    // Shorter than asked: the file shrank since it was looked at, so it is still being written.
    if (chunk.length < asked) return false;
    let last = chunk.length;
    while (last > 0 && blank(chunk[last - 1])) last -= 1;
    if (last > 0) {
      const text = (await tailOf(path, end - chunk.length + last, PDF_TAIL)).toString("latin1");
      return PDF_END.test(text);
    }
    end -= asked;
  }
  return false;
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
 * writing it (Windows), and, for a PDF or a zip (Office files), ending as one does. A cloud
 * placeholder is left to the library, which never reads one: reading its end would download it.
 */
async function finished(
  path: string,
  info: BigIntStats,
  onlineOnly: OnlineOnlyCheck,
): Promise<Omit<Look, "signature">> {
  const mac = process.platform === "darwin";
  if (mac && Number(info.birthtimeMs) === FINDER_BUSY_BIRTH_MS) return { finished: false };
  const kind = extname(path).toLowerCase();
  const size = Number(info.size);
  try {
    if (kind === ".pdf" || ZIP_FILES.has(kind)) {
      if (await isOnlineOnly(onlineOnly, path, info)) return { finished: true };
      const ends =
        kind === ".pdf" ? await pdfEnds(path, size) : zipEnds(await tailOf(path, size, ZIP_TAIL));
      return { finished: ends, ends };
    }
    if (process.platform === "win32") await (await open(path, "r")).close();
    return { finished: true };
  } catch (error) {
    // Anything else is for the reader to say, as a Problem with the file.
    return isHeldToRead(error) ? { finished: false, held: true } : { finished: true };
  }
}

/** What a look at `path` finds. */
export async function lookAt(
  path: string,
  onlineOnly: OnlineOnlyCheck = { detectDataless: process.platform === "darwin" },
): Promise<Look> {
  try {
    const info = await lstat(path, { bigint: true });
    const signature = info.isDirectory()
      ? `d:${info.size}:${mtimeMsOf(info)}`
      : fileSignatureOf(info);
    if (!info.isFile()) return { signature, finished: true };
    return { signature, ...(await finished(path, info, onlineOnly)) };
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
}

export interface Settler {
  /** A change at `path`; `signature` when a sweep has just seen it. */
  touched(path: string, signature?: string): void;
  waiting(path: string): boolean;
  waitingPaths(): string[];
  close(): void;
}

export function createSettler(
  settleMs: number,
  report: (path: string, signature: string) => void,
  look: (path: string) => Promise<Look> = (path) => lookAt(path),
): Settler {
  const pending = new Map<string, Pending>();
  let closed = false;

  const standstillMs = (entry: Pending, now: number) =>
    Math.max(settleMs, Math.min((now - entry.first) / 2, LONGEST_STANDSTILL_MS));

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
      schedule(path, entry, seen.ends ? settleMs : standstillMs(entry, now));
      return;
    }
    if (!seen.finished && now - entry.since < (seen.held ? HELD_REPORT_MS : GIVE_UP_MS)) {
      entry.stood = true;
      const stillMs = Math.min(2 * (now - entry.since), UNFINISHED_LOOK_MS);
      schedule(path, entry, Math.max(settleMs, stillMs));
      return;
    }
    pending.delete(path);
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
        schedule(path, entry, settleMs);
        return;
      }
      const created: Pending = {
        first: now,
        since: now,
        ...(signature !== undefined && { signature }),
      };
      pending.set(path, created);
      schedule(path, created, settleMs);
    },
    waiting: (path) => pending.has(path),
    waitingPaths: () => [...pending.keys()],
    close() {
      closed = true;
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
    },
  };
}
