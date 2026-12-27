import {
  errorCodeOf,
  type FoundFile,
  isGone,
  isInside,
  type OnlineOnlyCheck,
  statFile,
} from "./files";
import { walk } from "./folderWalk";
import type { WatchedLinkedFolder } from "./libraryWatchers";
import type { TreeSnapshot, UnreadableDir } from "./watchSweep";

/**
 * Walks `parts` of one Linked folder during a reconciliation pass, never marking Documents missing
 * when the root or a subfolder exists but cannot be listed (#4407).
 */
export async function walkLinkedFolderParts<
  Row extends WatchedLinkedFolder,
  Doc extends { path: string },
>(
  row: Row,
  parts: readonly string[],
  ctx: {
    ignore: (relative: string) => boolean;
    skip?: (path: string) => boolean;
    onlineOnly: OnlineOnlyCheck;
    downloading: boolean;
    isClosed: () => boolean;
    documentsUnder: (part: string) => Doc[];
    known: Map<string, Doc>;
    found: Map<string, FoundFile & { owner: Row | null }>;
    placeholders: Map<string, number>;
    wasPlaceholder: Set<string>;
    notRead: Set<string>;
    scanned: Set<string>;
    onUnreadable: (folderId: string, code: string) => void;
    onReadable: (folderId: string) => void;
    /** The root couldn't be listed: with the system's code, or null when it is gone. */
    onRootUnreachable: (code: string | null) => void;
    /** `part` was looked at: the folders in it that couldn't be listed, itself among them. */
    onWalked?: (part: string, unreadable: readonly { path: string; code: string }[]) => void;
    settling?: (path: string) => boolean;
    /** Called after a whole-folder walk (`part === row.path`) with its metadata snapshot. */
    onSnapshot?: (
      snapshot: TreeSnapshot | null,
      unreadableDirs?: readonly UnreadableDir[],
      skippedPaths?: ReadonlySet<string>,
    ) => void;
  },
): Promise<void> {
  let sawUnreadable = false;
  for (const part of parts) {
    const partKnown: Doc[] = [];
    for (const document of ctx.documentsUnder(part)) {
      if (!ctx.skip?.(document.path)) {
        ctx.known.set(document.path, document);
        partKnown.push(document);
      }
    }
    let files: FoundFile[] = [];
    let unread: string[] = [];
    let unreadableDirs: { path: string; code: string }[] = [];
    let snapshot: TreeSnapshot | undefined;
    try {
      ({
        files,
        unsupported: unread,
        unreadableDirs,
        snapshot,
      } = await walk(part, {
        root: row.path,
        ignore: ctx.ignore,
        ...(ctx.skip && { skip: ctx.skip }),
        onlineOnly: ctx.onlineOnly,
      }));
    } catch (error) {
      if (ctx.isClosed()) return;
      if (part === row.path) {
        ctx.onSnapshot?.(null);
        for (const doc of partKnown) ctx.known.delete(doc.path);
        ctx.scanned.delete(row.id);
        const code = isGone(error) ? null : errorCodeOf(error);
        if (code !== null) ctx.onUnreadable(row.id, code);
        ctx.onRootUnreachable(code);
        return;
      }
      if (!isGone(error)) {
        for (const doc of partKnown) ctx.known.delete(doc.path);
        ctx.onUnreadable(row.id, errorCodeOf(error));
        sawUnreadable = true;
        continue;
      }
    }
    if (ctx.isClosed()) return;
    const unreadablePaths = unreadableDirs.map((dir) => dir.path);
    ctx.onWalked?.(part, unreadableDirs);
    for (const dir of unreadableDirs) {
      ctx.onUnreadable(row.id, dir.code);
      sawUnreadable = true;
    }
    const insideUnreadable = (path: string) => unreadablePaths.some((dir) => isInside(dir, path));
    if (unreadablePaths.length > 0) {
      for (const doc of partKnown) {
        if (insideUnreadable(doc.path)) ctx.known.delete(doc.path);
      }
    }
    for (const path of ctx.placeholders.keys()) {
      if (!isInside(part, path) || insideUnreadable(path)) continue;
      ctx.wasPlaceholder.add(path);
      ctx.placeholders.delete(path);
    }
    for (const path of ctx.notRead) {
      if (isInside(part, path) && !insideUnreadable(path)) ctx.notRead.delete(path);
    }
    for (const path of unread) ctx.notRead.add(path);
    // A path the watcher still waits on, there or not (a save that replaces the file), is neither
    // read nor taken as gone: the watcher reports it when it has settled (#4407).
    const skippedSettling = new Set<string>();
    for (const doc of partKnown) {
      if (ctx.settling?.(doc.path)) {
        skippedSettling.add(doc.path);
        ctx.known.delete(doc.path);
      }
    }
    for (const file of files) {
      if (ctx.settling?.(file.path)) {
        skippedSettling.add(file.path);
        continue;
      }
      if (file.besidePage && !ctx.known.has(file.path)) continue;
      if (!file.onlineOnly || ctx.known.has(file.path)) {
        ctx.found.set(file.path, { ...file, owner: row });
      } else if (!ctx.downloading) {
        ctx.placeholders.set(file.path, file.size);
      } else if (await statFile(file.path).catch(() => undefined)) {
        ctx.found.set(file.path, { ...file, onlineOnly: false, owner: row });
      } else {
        ctx.placeholders.set(file.path, file.size);
      }
    }
    if (part === row.path && snapshot) {
      ctx.onSnapshot?.(snapshot, unreadableDirs, skippedSettling);
    }
  }
  if (!sawUnreadable && parts[0] === row.path) ctx.onReadable(row.id);
}
