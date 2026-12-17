import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import {
  type ConversationOnDisk,
  UnverifiedConversationFolderError,
} from "../core/agents/conversationFilesAdapter";
import type { FilesWork } from "../core/agents/conversationFilesWork";
import { removeMirroredFolder } from "./conversationFilesDirs";
import { isStrictlyInside } from "./conversationFilesIo";
import { laidOutRecords } from "./conversationFilesNarrow";
import type { ConversationFilesState } from "./conversationFilesState";
import { noticeFolderPath } from "./conversationFilesVerify";
import { CONVERSATION_KEY, conversationOfFolder } from "./conversationsFolder";

/**
 * Counts a conversation's idle time from its latest Send, when that Send laid nothing out (#4392);
 * false when nothing usable is recorded for it any more.
 */
export async function touchRecorded(
  state: ConversationFilesState,
  conversationKey: string,
  nowMs: number,
): Promise<boolean> {
  const entry = await state.get(conversationKey);
  if (!entry || entry.pendingClear) return false;
  if ((entry.lastUsedAt ?? 0) < nowMs)
    await state.set(conversationKey, { ...entry, lastUsedAt: nowMs });
  return true;
}

/** The conversations recorded in a folder inside the conversations folder; no other is ours to remove. */
export async function recordedInside(
  state: ConversationFilesState,
  root: string | null,
): Promise<string[]> {
  if (!root) return [];
  const roots = [root, await realpath(root).catch(() => root)];
  return (await state.all())
    .filter(
      ({ key, entry }) =>
        CONVERSATION_KEY.test(key) && roots.some((each) => isStrictlyInside(each, entry.folder)),
    )
    .map(({ key }) => key);
}

/**
 * Every conversation recorded anywhere, and every conversation's folder in the conversations
 * folder, its own or one a move kept beside it; IncarnaMind's record folders are no one's (#4392).
 */
export async function onDiskKeys(
  state: ConversationFilesState,
  root: string | null,
): Promise<ConversationOnDisk[]> {
  const moved = new Map<string, string[]>();
  for (const { key } of await state.all()) {
    if (CONVERSATION_KEY.test(key)) moved.set(key, []);
  }
  const entries = root ? await readdir(root, { withFileTypes: true }).catch(() => []) : [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const whose = conversationOfFolder(entry.name);
    if (!whose) continue;
    const names = moved.get(whose.key) ?? [];
    if (whose.moved) names.push(entry.name);
    moved.set(whose.key, names);
  }
  return [...moved].map(([id, names]) => ({ id, moved: names }));
}

/**
 * Clears the copies in a folder a move kept beside the conversation's own, by its path and with
 * the checks every clear makes; anything else of the conversation's there stays (#4392).
 */
export async function clearMovedFolder(
  deps: {
    readonly root: string | null;
    readonly loggedUnverifiedFolders: Set<string>;
    readonly logAmbiguousOrphans?: boolean;
    readonly log?: Logger;
  },
  conversationKey: string,
  folderName: string,
): Promise<void> {
  const whose = conversationOfFolder(folderName);
  if (!deps.root || whose?.key !== conversationKey || !whose.moved) return;
  const folder = join(deps.root, folderName);
  const outcome = await removeMirroredFolder(folder, null, {
    root: deps.root,
    loggedUnverifiedFolders: deps.loggedUnverifiedFolders,
    logAmbiguousOrphans: deps.logAmbiguousOrphans,
    log: deps.log,
  });
  if (outcome === "skipped") {
    throw new UnverifiedConversationFolderError(await noticeFolderPath(folder));
  }
}

/**
 * The store's `touch`, `recorded`, `onDisk` and `clearMoved`; a touch and a clear wait their turn
 * in the conversation's queue.
 */
export function recordedMethods(
  state: ConversationFilesState,
  enqueue: <T>(key: string, run: () => Promise<T>) => Promise<T>,
  currentRoot: () => Promise<string | null>,
  clearing: Omit<Parameters<typeof clearMovedFolder>[0], "root">,
  closing: { readonly work: FilesWork; readonly closed: () => boolean },
) {
  const { work, closed } = closing;
  // Once closing begins, nothing more is read or marked used; a removal still runs, and the quit
  // waits for it (#1741).
  return {
    touch: (conversationKey: string, nowMs: number) =>
      closed()
        ? Promise.resolve(false)
        : work.track(
            enqueue(conversationKey, () =>
              closed() ? Promise.resolve(false) : touchRecorded(state, conversationKey, nowMs),
            ),
            conversationKey,
          ),
    recorded: () =>
      closed()
        ? Promise.resolve([])
        : work.track((async () => recordedInside(state, await currentRoot()))()),
    onDisk: () =>
      closed()
        ? Promise.resolve([])
        : work.track((async () => onDiskKeys(state, await currentRoot()))()),
    laidOut: () => (closed() ? Promise.resolve([]) : work.track(laidOutRecords(state))),
    clearMoved: (conversationKey: string, folderName: string) =>
      work.track(
        enqueue(conversationKey, async () =>
          clearMovedFolder({ ...clearing, root: await currentRoot() }, conversationKey, folderName),
        ),
        conversationKey,
      ),
  };
}
