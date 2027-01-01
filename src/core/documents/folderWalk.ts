import type { BigIntStats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { DocumentKind } from "../api";
import { slots } from "../runs/stop";
import { exactPathUnder } from "./caseAlias";
import {
  errorCodeOf,
  type FoundFile,
  fileIdentity,
  fileSignatureOf,
  iCloudStubTarget,
  isDataless,
  isGone,
  isInside,
  isOnlineOnly,
  kindOf,
  mtimeMsOf,
  type OnlineOnlyCheck,
  relativePath,
  UNREAD_FORMATS,
} from "./files";
import type { TreeSnapshot } from "./watchSweep";

/** Whether `folder` is an Obsidian vault: it holds a folder named .obsidian, never a link to one. */
const isVault = (folder: string): Promise<boolean> =>
  lstat(join(folder, ".obsidian")).then(
    (info) => info.isDirectory(),
    () => false,
  );

/** The nearest vault at or above `start` in the folder `root`, as `FoundFile.vaultRoot`. */
export async function vaultRootAbove(root: string, start: string): Promise<string | null> {
  for (let folder = start; isInside(root, folder); folder = dirname(folder)) {
    if (await isVault(folder)) return relativePath(root, folder);
    if (folder === root) break;
  }
  return null;
}

const PAGE_FILES = /^(.+)(?:_files|\.files)$/i;
const lowered = (name: string) => name.normalize("NFC").toLowerCase();

/** Whether a folder named `name` among `siblings` holds the files of a page a browser saved. */
function isPageFiles(name: string, siblings: readonly string[]): boolean {
  const page = PAGE_FILES.exec(name)?.[1];
  if (page === undefined) return false;
  const pages = [".html", ".htm", ".xhtml"].map((extension) => lowered(page + extension));
  return siblings.some((each) => pages.includes(lowered(iCloudStubTarget(each) ?? each)));
}

/** As `isPageFiles`, where a walk starts; a folder linked itself is the User's. */
async function startsInPageFiles(root: string, folder: string): Promise<boolean> {
  const name = basename(folder);
  if (folder === root || !isInside(root, folder) || !PAGE_FILES.test(name)) return false;
  return isPageFiles(name, await readdir(dirname(folder)).catch(() => []));
}

/** What a browser puts there: pictures and frames; its scripts and styles aren't Documents anyway. */
const isPagePart = (kind: DocumentKind) => kind === "image" || kind === "html";

export interface WalkOptions {
  /** The Linked folder `start` is in: ignore rules apply to paths relative to it. */
  root: string;
  ignore: (relative: string) => boolean;
  /** Absolute paths to leave out whole, never walked into (#3566). */
  skip?: (path: string) => boolean;
  onlineOnly: OnlineOnlyCheck;
}

/** What `walk` found: supported files, files of formats not read, and the folders it went through. */
export interface WalkResult {
  files: FoundFile[];
  /** Files in a format IncarnaMind doesn't read (`UNREAD_FORMATS`): their absolute paths. */
  unsupported: string[];
  /** Absolute paths of the folders walked, `start` included if it is one. */
  folders: string[];
  /** Subfolders whose `readdir` failed for a reason other than being gone (e.g. `EACCES`) (#4407). */
  unreadableDirs: { path: string; code: string }[];
  /** Full metadata snapshot when `start === options.root`, built from the same `lstat` calls. */
  snapshot?: TreeSnapshot;
}

const nothingFound = (): WalkResult => ({
  files: [],
  unsupported: [],
  folders: [],
  unreadableDirs: [],
});

/**
 * One by one, each file would wait for its own turn behind the reading of Documents: counting a
 * folder took as long as reading what was queued (#1741). The limit is for the whole walk, so a
 * wide tree doesn't fill the queue that reading a file waits in too.
 */
const LOOKS_AT_ONCE = 64;

/**
 * Lists the supported files at `start` and, if it is a folder, below it, at
 * any depth, from their metadata. Ignored names and symbolic links (which
 * could loop) are skipped; a folder that can't be listed is recorded in
 * `unreadableDirs` so callers never mark its Documents missing.
 * Rejects only if `start` itself can't be checked, or if `start` is `options.root` and can't be listed.
 */
export async function walk(start: string, options: WalkOptions): Promise<WalkResult> {
  const looks = slots(LOOKS_AT_ONCE);
  const consider = async (
    path: string,
    vaultRoot: string | null,
    result: WalkResult,
    /** Whether `path` is a page's files folder if it is a folder, or in one if it is a file. */
    pageFiles: { is: boolean; in: boolean },
    stats?: BigIntStats,
  ): Promise<void> => {
    if (options.skip?.(path)) return;
    const name = basename(path);
    const stubTarget = iCloudStubTarget(name);
    if (stubTarget) {
      const target = join(dirname(path), stubTarget);
      if (options.skip?.(target)) return;
      const kind = kindOf(target);
      if (!kind || options.ignore(relativePath(options.root, target))) return;
      const info = stats ?? (await looks.run(() => lstat(path, { bigint: true })));
      if (!info.isFile()) return;
      snapshot?.files.set(path, fileSignatureOf(info));
      result.files.push({
        path: target,
        kind,
        size: 0,
        mtimeMs: mtimeMsOf(info),
        onlineOnly: true,
        stub: true,
        ...(kind === "markdown" && { vaultRoot }),
        ...(pageFiles.in && isPagePart(kind) && { besidePage: true }),
      });
      return;
    }
    if (options.ignore(relativePath(options.root, path))) return;
    const info = stats ?? (await looks.run(() => lstat(path, { bigint: true })));
    if (info.isDirectory()) {
      result.folders.push(path);
      snapshot?.dirs.set(path, mtimeMsOf(info));
      let entries: string[];
      try {
        entries = await looks.run(() => readdir(path));
      } catch (error) {
        if (path === options.root) throw error;
        if (!isGone(error)) result.unreadableDirs.push({ path, code: errorCodeOf(error) });
        return;
      }
      const hasVault = entries.includes(".obsidian") && (await looks.run(() => isVault(path)));
      if (hasVault) snapshot?.files.set(join(path, ".obsidian"), "obsidian-dir");
      const vaultHere = hasVault ? relativePath(options.root, path) : vaultRoot;
      for (let from = 0; from < entries.length; from += LOOKS_AT_ONCE) {
        const batch = entries.slice(from, from + LOOKS_AT_ONCE).map(async (entry) => {
          const found = nothingFound();
          try {
            await consider(join(path, entry), vaultHere, found, {
              is: isPageFiles(entry, entries),
              in: pageFiles.is,
            });
          } catch {
            // gone meanwhile, or can't be read: left out
          }
          return found;
        });
        for (const found of await Promise.all(batch)) {
          for (const file of found.files) result.files.push(file);
          for (const each of found.unsupported) result.unsupported.push(each);
          for (const each of found.folders) result.folders.push(each);
          for (const each of found.unreadableDirs) result.unreadableDirs.push(each);
        }
      }
      return;
    }
    if (!info.isFile()) return;
    snapshot?.files.set(path, fileSignatureOf(info));
    const kind = kindOf(path);
    if (!kind) {
      if (UNREAD_FORMATS.has(extname(path).toLowerCase())) result.unsupported.push(path);
      return;
    }
    const file: FoundFile = {
      path,
      kind,
      size: Number(info.size),
      mtimeMs: mtimeMsOf(info),
      onlineOnly: false,
      identity: fileIdentity(info),
      ...(kind === "markdown" && { vaultRoot }),
      ...(pageFiles.in && isPagePart(kind) && { besidePage: true }),
    };
    result.files.push(file);
    if (isDataless(info)) dataless.push([file, info]);
  };
  const dataless: [FoundFile, BigIntStats][] = [];
  const result = nothingFound();
  const startedAt = performance.now();
  const stats = await lstat(start, { bigint: true });
  const snapshot: TreeSnapshot | undefined =
    start === options.root && stats.isDirectory()
      ? { rootId: `${stats.dev}:${stats.ino}`, files: new Map(), dirs: new Map(), startedAt }
      : undefined;
  const target =
    !stats.isSymbolicLink() && start !== options.root
      ? await exactPathUnder(options.root, start)
      : start;
  const folder = stats.isDirectory() ? target : dirname(target);
  const vaultRoot = await vaultRootAbove(options.root, folder);
  const beside = await startsInPageFiles(options.root, folder);
  await consider(target, vaultRoot, result, { is: beside, in: beside }, stats);
  await Promise.all(
    dataless.map(async ([file, info]) => {
      file.onlineOnly = await isOnlineOnly(options.onlineOnly, file.path, info);
    }),
  );
  if (snapshot) result.snapshot = snapshot;
  return result;
}

/** Merges a full-walk snapshot into a prior watcher snapshot without dropping skipped or newer paths. */
export function mergeSeededSnapshot(
  prior: TreeSnapshot | null,
  incoming: TreeSnapshot,
  skipDirs: readonly string[],
  holdPrior: (path: string) => boolean,
): TreeSnapshot {
  const skipped = (p: string) => skipDirs.some((dir) => isInside(dir, p));
  const files = new Map<string, string>();
  const dirs = new Map<string, number>();
  for (const [p, sig] of prior?.files ?? []) if (skipped(p) || holdPrior(p)) files.set(p, sig);
  for (const [d, mtime] of prior?.dirs ?? []) if (skipped(d)) dirs.set(d, mtime);
  for (const [p, sig] of incoming.files) if (!skipped(p) && !holdPrior(p)) files.set(p, sig);
  for (const [d, mtime] of incoming.dirs) if (!skipped(d)) dirs.set(d, mtime);
  return { rootId: incoming.rootId, files, dirs };
}
