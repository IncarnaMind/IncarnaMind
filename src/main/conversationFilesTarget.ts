import { realpath } from "node:fs/promises";
import type { ConversationFilesTarget } from "../core/agents/conversationFilesAdapter";
import { mayAdoptLibrary } from "./conversationFilesAdopt";
import {
  chooseLibraryDir,
  readManifestStatus,
  targetBindingsOf,
  verifySyncConversationDir,
} from "./conversationFilesDirs";
import type { ConversationFilesState } from "./conversationFilesState";

/**
 * Where a conversation's copies are, and go, in its `folder` (#4392); null once `stopped`, checked
 * after each step awaited.
 */
export async function targetOfFolder(
  conversationKey: string,
  folder: string,
  root: string | null,
  state: ConversationFilesState,
  stopped: () => boolean,
): Promise<ConversationFilesTarget | null> {
  const verified = await verifySyncConversationDir(folder, root);
  if (stopped()) return null;
  // Reading the state first removes what an earlier run's cut-off write left beside it.
  const recorded = await state.get(conversationKey);
  if (stopped()) return null;
  const recordedMatches = recorded !== null && recorded.folder === folder;
  const read = await readManifestStatus(folder, recorded);
  if (stopped()) return null;
  if (!recordedMatches && read.kind === "error") throw read.error;
  const adopted =
    read.kind === "ok" && (await mayAdoptLibrary(folder, read.manifest, recorded))
      ? read.manifest
      : null;
  if (stopped()) return null;
  const libraryDir = adopted
    ? adopted.libraryDir
    : recordedMatches
      ? recorded.libraryDir
      : await chooseLibraryDir(folder, null);
  if (stopped()) return null;
  const realConversationDir = verified ?? (await realpath(folder).catch(() => folder));
  if (stopped()) return null;
  return {
    libraryDir,
    conversationDir: folder,
    realConversationDir,
    ...(adopted && targetBindingsOf(adopted)),
  };
}
