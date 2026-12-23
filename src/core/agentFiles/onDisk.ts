/**
 * An agent's file read again where it handed it over from (#5002): the User saved it in Word, or
 * the agent wrote it once more, and its results are of what it held before. Read when the User
 * looks at the item and before something is made of it, never watched, and that one file alone.
 * Other bytes are the item's next version, which nobody handed over: it is named "Changed on
 * this computer" and never checked unasked. A file that is gone, half written, locked or unreadable
 * replaces nothing.
 */
import { basename, dirname, join } from "node:path";
import type { CanvasFiles, Logger } from "../adapters";
import { MAX_HANDED_BYTES } from "../agents/handedFiles";
import type { Document, HandedFile } from "../api";
import { hashBytes } from "../documents/files";
import { contentKindOf } from "../documents/formats/sniff";
import { HANDED_FOLDER, type Place, WRITTEN_ITEM } from "./handOver";
import type { AgentFiles, StoredHandedFile } from "./index";

/** How often a new version looks whether the check it waits for has ended. */
const CHECKING_WAIT_MS = 1_000;

export interface OnDiskDeps {
  store: Pick<AgentFiles, "get" | "holding" | "versions" | "addVersion">;
  dataDir: string;
  /** Reads a file by its path; null where this copy of IncarnaMind reads none. */
  files: Pick<CanvasFiles, "lookNamed" | "readNamed"> | null;
  /** Whether the file is kept online only: reading it would download it. */
  onlineOnly(path: string): Promise<boolean>;
  /** Whether the path is in a folder of IncarnaMind's own: the data folder's or a conversation's. */
  inOurFolder(path: string): Promise<boolean>;
  document(documentId: string): Document;
  liveDocument(documentId: string): boolean;
  placeOf(path: string): Place;
  /** Whether a Folder wall keeps the item's Document from the agent that handed it over. */
  walledOff(file: StoredHandedFile, documentId: string): boolean;
  /** Whether another Document holds these bytes. */
  contentHashInUse(contentHash: string, exceptDocumentId: string): boolean;
  readKept(path: string): Promise<Uint8Array>;
  writeWhole(path: string, bytes: Uint8Array): Promise<unknown>;
  /** Removes a folder of a version's copy that no version keeps. */
  removeCopy(folder: string): Promise<void>;
  readAgain(path: string): Promise<unknown>;
  versionRead(documentId: string, contentHash: string, was: Document): Promise<true | string>;
  inHandOverTurn<T>(run: () => Promise<T>): Promise<T>;
  /** Whether a check of the version the Document holds is running. */
  checking(documentId: string): boolean;
  versionsChanged(documentId: string): void;
  sleep(ms: number): Promise<void>;
  signal: AbortSignal;
  log: Pick<Logger, "warn" | "info">;
}

/** Whether the bytes are a whole file of this kind that opens: one half written, or locked, isn't. */
const isWhole = (kind: HandedFile["kind"], bytes: Uint8Array): boolean => {
  if (contentKindOf(bytes) !== kind) return false;
  if (kind !== "pdf") return true;
  return new TextDecoder("latin1").decode(bytes.subarray(-2048)).includes("%%EOF");
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type HandedOnDisk = ReturnType<typeof createHandedOnDisk>;

export function createHandedOnDisk(deps: OnDiskDeps) {
  const { store, files } = deps;
  /** What each item's file held when it was last read, by the item's id. */
  const seen = new Map<string, { stamp: string; contentHash: string }>();
  /** Bytes the Library couldn't read, by item and hash: not tried again until the file changes. */
  const unreadable = new Set<string>();
  /** The items whose file was saved again and is held by a program that lets nobody read it. */
  const held = new Set<string>();
  const turns = new Map<string, Promise<unknown>>();
  const waiting = new Set<string>();

  /** The item a Document is of, when its file is one IncarnaMind may read by its path. */
  async function readableItem(documentId: string): Promise<StoredHandedFile | null> {
    if (!deps.liveDocument(documentId)) return null;
    // In a Linked folder the Document is the file itself, which the folder's scan follows.
    if (deps.document(documentId).linkedFolderId !== null) return null;
    const file = store.holding(documentId).at(-1);
    if (!file || file.path.startsWith(WRITTEN_ITEM)) return null;
    if (deps.placeOf(file.path).linkedFolderId !== null) return null;
    if (deps.walledOff(file, documentId)) return null;
    return (await deps.inOurFolder(file.path)) ? null : file;
  }

  /** The file as it is now; its bytes only when they had to be read. */
  async function look(
    file: StoredHandedFile,
  ): Promise<{ contentHash: string; bytes: Uint8Array | null } | null> {
    held.delete(file.id);
    const now = await files?.lookNamed(file.path);
    if (!files || !now) return null;
    const before = seen.get(file.id);
    if (before?.stamp === now.stamp) return { contentHash: before.contentHash, bytes: null };
    if (await deps.onlineOnly(file.path)) return null;
    const read = await files.readNamed(file.path, MAX_HANDED_BYTES);
    if (before && read.kind === "unreadable" && read.held) held.add(file.id);
    // Under another path now, a folder above it is a link since: another file than was handed over.
    if (read.kind !== "read" || read.path !== file.path) return null;
    const contentHash = hashBytes(read.bytes);
    if (now.settled) seen.set(file.id, { stamp: now.stamp, contentHash });
    else seen.delete(file.id);
    return { contentHash, bytes: read.bytes };
  }

  /**
   * Whether these bytes are new to the item: not its newest version's, nor those its path held
   * last, which the User's own edit or an earlier version put back may stand over.
   */
  const isNew = (file: StoredHandedFile, contentHash: string): boolean => {
    const versions = store.versions(file.id);
    const fromPath = versions.filter((each) => each.fromDisk || each.agent !== "").at(-1);
    return (
      fromPath !== undefined &&
      contentHash !== fromPath.contentHash &&
      contentHash !== versions.at(-1)?.contentHash
    );
  };

  /** Makes the bytes the item's next version, once the Library has read them; else nothing changes. */
  async function take(fileId: string, documentId: string, bytes: Uint8Array): Promise<void> {
    const contentHash = hashBytes(bytes);
    // Looked at again in the turn: a Folder wall may have come down over it since.
    const file = await readableItem(documentId);
    if (file?.id !== fileId || !isNew(file, contentHash)) return;
    if (deps.contentHashInUse(contentHash, documentId)) return;
    if (deps.checking(documentId)) return whenChecked(documentId);
    const was = deps.document(documentId);
    const relative = join(HANDED_FOLDER, file.id, `v${file.version + 1}`, basename(was.path));
    const copy = join(deps.dataDir, relative);
    const before = await deps.readKept(was.path);
    const still = () => store.get(fileId) !== null && deps.liveDocument(documentId);
    const undo = async () => {
      if (still()) {
        await deps.writeWhole(was.path, before);
        await deps.readAgain(was.path);
      }
      await deps.removeCopy(dirname(copy));
    };
    try {
      await deps.writeWhole(copy, bytes);
      await deps.writeWhole(was.path, bytes);
      await deps.readAgain(was.path);
      const read = await deps.versionRead(documentId, contentHash, was);
      if (read !== true || !still()) {
        unreadable.add(`${fileId}:${contentHash}`);
        await undo();
        return;
      }
    } catch (error) {
      // A closed Library reads nothing: the next look finds the bytes not yet a version, and goes on.
      if (!deps.signal.aborted) await undo();
      throw error;
    }
    store.addVersion(fileId, {
      contentHash,
      size: bytes.byteLength,
      file: relative,
      agent: "",
      title: file.title,
      fromDisk: true,
    });
    deps.versionsChanged(documentId);
  }

  /** Reads the file again once the check that is running has ended, as a Linked folder's does. */
  function whenChecked(documentId: string): void {
    if (waiting.has(documentId)) return;
    waiting.add(documentId);
    void (async () => {
      while (!deps.signal.aborted && deps.checking(documentId)) await deps.sleep(CHECKING_WAIT_MS);
      waiting.delete(documentId);
      if (!deps.signal.aborted) await readAgain(documentId);
    })().catch((error: unknown) =>
      deps.log.warn("handedFile.onDisk.failed", { message: messageOf(error) }),
    );
  }

  async function readNow(documentId: string): Promise<string | null> {
    if (deps.signal.aborted) return null;
    const file = await readableItem(documentId);
    const found = file && (await look(file));
    if (!file || !found) return null;
    const { contentHash } = found;
    if (!isNew(file, contentHash) || unreadable.has(`${file.id}:${contentHash}`)) {
      return contentHash;
    }
    const again = found.bytes ? null : await files?.readNamed(file.path, MAX_HANDED_BYTES);
    const bytes = found.bytes ?? (again?.kind === "read" ? again.bytes : null);
    if (!bytes || hashBytes(bytes) !== contentHash || !isWhole(file.kind, bytes)) {
      return contentHash;
    }
    await deps.inHandOverTurn(() => take(file.id, documentId, bytes));
    return contentHash;
  }

  /**
   * Reads the item's file again, its next version kept when it changed, and resolves with the
   * hash of what it holds now; null when it isn't there, or may not be read. Never rejects for
   * the file: the last version stays.
   */
  function readAgain(documentId: string): Promise<string | null> {
    const turn = (turns.get(documentId) ?? Promise.resolve())
      .then(() => readNow(documentId))
      .catch((error: unknown) => {
        if (!deps.signal.aborted) {
          deps.log.warn("handedFile.onDisk.failed", { message: messageOf(error) });
        }
        return null;
      });
    turns.set(documentId, turn);
    void turn.then(() => {
      if (turns.get(documentId) === turn) turns.delete(documentId);
    });
    return turn;
  }

  return {
    readAgain,

    /** Whether the item's file was saved again and couldn't be read then: another program holds it. */
    held(documentId: string): boolean {
      const file = store.holding(documentId).at(-1);
      return file !== undefined && held.has(file.id);
    },

    /** Where the item's file is, while it is there to open or show; null once it isn't. */
    async place(documentId: string): Promise<string | null> {
      const file = await readableItem(documentId);
      return file && (await files?.lookNamed(file.path)) ? file.path : null;
    },
  };
}
