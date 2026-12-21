import { lstat, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import { CONVERSATION_CHECK_RULES_FILE } from "../core/agents/conversationFilesFormat";
import type { FilesWork } from "../core/agents/conversationFilesWork";
import { ensureOwnerDir, errorCode } from "./conversationFilesIo";
import { verifySyncConversationDir } from "./conversationFilesSafe";
import { removeLeftoverTemps, writeOwnerFileAtomic } from "./conversationFilesState";
import { canonicalFolderKey, type createKeyedQueue } from "./conversationFilesVerify";

export interface CheckRulesFileStat {
  readonly version: string;
  readonly size: number;
  readonly mtimeNs: string;
  readonly ctimeNs: string;
  readonly ino: string;
}

/**
 * Writes or refreshes `check-rules.txt` beside `library/` inside a verified conversation folder
 * when missing, modified on disk, or `version` changed; returns its filename or `null` on failure (#4875).
 */
export async function writeCheckRulesInFolder(params: {
  readonly folder: string;
  readonly root: string | null;
  readonly text: string;
  readonly version: string;
  readonly cache: Map<string, CheckRulesFileStat>;
  readonly log?: Logger;
}): Promise<string | null> {
  const { folder, root, text, version, cache, log } = params;
  try {
    const existingReal = await verifySyncConversationDir(folder, root);
    const ensured = new Set<string>();
    await ensureOwnerDir(folder, ensured);
    const realFolder = existingReal ?? (await realpath(folder));
    const target = join(folder, CONVERSATION_CHECK_RULES_FILE);
    const cached = cache.get(realFolder);
    if (cached && cached.version === version) {
      const info = await lstat(target, { bigint: true }).catch(() => null);
      if (
        info !== null &&
        !info.isSymbolicLink() &&
        info.isFile() &&
        Number(info.size) === cached.size &&
        info.mtimeNs.toString() === cached.mtimeNs &&
        info.ctimeNs.toString() === cached.ctimeNs &&
        info.ino.toString() === cached.ino
      ) {
        return CONVERSATION_CHECK_RULES_FILE;
      }
    }
    await writeOwnerFileAtomic(target, text);
    const statAfter = await lstat(target, { bigint: true });
    cache.set(realFolder, {
      version,
      size: Number(statAfter.size),
      mtimeNs: statAfter.mtimeNs.toString(),
      ctimeNs: statAfter.ctimeNs.toString(),
      ino: statAfter.ino.toString(),
    });
    return CONVERSATION_CHECK_RULES_FILE;
  } catch (error) {
    log?.warn("agents.conversationFiles.writeCheckRulesFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return null;
  }
}

/** Removes our `check-rules.txt` file safely without following symlinks or touching directories (#4875). */
export async function removeCheckRulesFile(folder: string, log?: Logger): Promise<boolean> {
  const target = join(folder, CONVERSATION_CHECK_RULES_FILE);
  let removed = false;
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || info.isFile()) {
      await unlink(target);
      removed = true;
    }
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      log?.warn("agents.conversationFiles.removeCheckRulesFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  await removeLeftoverTemps(target, log);
  return removed;
}

/** Builds the serialized `writeCheckRules` adapter method for `createConversationFilesStore` (#4875). */
export function createCheckRulesWriter(deps: {
  readonly isClosed: () => boolean;
  readonly knownKeys: Set<string>;
  readonly enqueue: ReturnType<typeof createKeyedQueue>;
  readonly enqueueFolder: ReturnType<typeof createKeyedQueue>;
  readonly resolveFolder: (key: string) => Promise<string | null>;
  readonly currentRoot: () => Promise<string | null>;
  readonly work: FilesWork;
  readonly log?: Logger;
}): (conversationKey: string, text: string, version: string) => Promise<string | null> {
  const cache = new Map<string, CheckRulesFileStat>();
  return (conversationKey, text, version) => {
    if (deps.isClosed()) return Promise.resolve(null);
    deps.knownKeys.add(conversationKey);
    const written = deps.enqueue(conversationKey, async () => {
      if (deps.isClosed()) return null;
      const folder = await deps.resolveFolder(conversationKey);
      if (!folder || deps.isClosed()) return null;
      const folderKey = await canonicalFolderKey(folder);
      if (deps.isClosed()) return null;
      return deps.enqueueFolder(folderKey, async () => {
        if (deps.isClosed()) return null;
        const root = await deps.currentRoot();
        if (deps.isClosed()) return null;
        return writeCheckRulesInFolder({
          folder,
          root,
          text,
          version,
          cache,
          log: deps.log,
        });
      });
    });
    return deps.work.track(written, conversationKey);
  };
}
