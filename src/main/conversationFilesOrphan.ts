import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
} from "../core/agents/conversationFilesFormat";
import { MAX_MANIFEST_BYTES, readOwnerFileStatus, toSafeSegments } from "./conversationFilesIo";

export function isStrictlyInside(realParent: string, realChild: string): boolean {
  const rel = relative(realParent, realChild);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\") &&
    !isAbsolute(rel)
  );
}

const DOCUMENTS_SECTION = /^Documents \(\d+\):$/;
const NOTES_SECTION = /^Other notes \(\d+\):$/;
const UNREADY_SECTION = /^Not ready yet \(\d+\):$/;

function parseListedPaths(
  indexText: string,
  dirName: string,
): { readonly files: Set<string>; readonly dirs: Set<string> } | null {
  const files = new Set<string>([CONVERSATION_INDEX_FILE]);
  const dirs = new Set<string>();
  const prefix = `${dirName}/`;
  let section: "header" | "listed" | "unready" = "header";
  for (const line of indexText.split("\n")) {
    if (DOCUMENTS_SECTION.test(line) || NOTES_SECTION.test(line)) {
      section = "listed";
      continue;
    }
    if (UNREADY_SECTION.test(line)) {
      section = "unready";
      continue;
    }
    if (section !== "listed" || !line.startsWith("- ")) continue;
    const sep = line.indexOf(" | ");
    if (sep <= 2) return null;
    const fullRel = line.slice(2, sep);
    if (!fullRel.startsWith(prefix)) return null;
    const rel = fullRel.slice(prefix.length);
    let segments: string[];
    try {
      segments = toSafeSegments(rel);
    } catch {
      return null;
    }
    files.add(segments.join("/"));
    for (let i = 1; i < segments.length; i += 1) {
      dirs.add(segments.slice(0, i).join("/"));
    }
  }
  return { files, dirs };
}

async function holdsOnlyListedEntries(
  dir: string,
  relPrefix: string,
  realCandidate: string,
  listedFiles: ReadonlySet<string>,
  listedDirs: ReadonlySet<string>,
): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (entries === null) return false;
  for (const entry of entries) {
    const rel = relPrefix === "" ? entry.name : `${relPrefix}/${entry.name}`;
    const full = join(dir, entry.name);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(full);
    } catch {
      return false;
    }
    if (info.isSymbolicLink()) return false;
    if (info.isDirectory()) {
      if (!listedDirs.has(rel)) return false;
      const realChild = await realpath(full).catch(() => null);
      if (!realChild || !isStrictlyInside(realCandidate, realChild)) return false;
      if (!(await holdsOnlyListedEntries(full, rel, realCandidate, listedFiles, listedDirs))) {
        return false;
      }
    } else if (info.isFile()) {
      if (!listedFiles.has(rel)) return false;
    } else {
      return false;
    }
  }
  return true;
}

export type OrphanCheckResult = "verified" | "ambiguous" | "none";

/**
 * Verifies an unrecorded candidate mirrored folder: the `INDEX.txt` header alone is never enough;
 * without a record or valid manifest, the folder is removable only when every file and directory
 * inside it is listed in its own `INDEX.txt` (or is `INDEX.txt` itself) (#4392).
 */
export async function checkOrphanSubdir(
  folder: string,
  name: string,
  realFolder: string,
): Promise<OrphanCheckResult> {
  const candidate = join(folder, name);
  let realCandidate: string;
  try {
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || !info.isDirectory()) return "none";
    realCandidate = await realpath(candidate);
    if (!isStrictlyInside(realFolder, realCandidate)) return "none";
  } catch {
    return "none";
  }
  const indexRead = await readOwnerFileStatus(
    join(candidate, CONVERSATION_INDEX_FILE),
    MAX_MANIFEST_BYTES,
  );
  if (indexRead.kind !== "ok") return "none";
  if (!indexRead.text.startsWith(`${CONVERSATION_INDEX_HEADER}\n`)) return "none";
  const listed = parseListedPaths(indexRead.text, name);
  if (!listed) return "ambiguous";
  const clean = await holdsOnlyListedEntries(
    candidate,
    "",
    realCandidate,
    listed.files,
    listed.dirs,
  );
  return clean ? "verified" : "ambiguous";
}
