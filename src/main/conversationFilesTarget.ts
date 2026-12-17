import { realpath } from "node:fs/promises";
import type { ConversationFilesTarget } from "../core/agents/conversationFilesAdapter";
import {
  chooseLibraryDir,
  readManifestStatus,
  targetBindingsOf,
  verifySyncConversationDir,
} from "./conversationFilesDirs";
import type { ConversationFilesState } from "./conversationFilesState";

/** Where a conversation's copies are, and go, in its `folder` (#4392). */
export async function targetOfFolder(
  conversationKey: string,
  folder: string,
  root: string | null,
  state: ConversationFilesState,
): Promise<ConversationFilesTarget> {
  const verified = await verifySyncConversationDir(folder, root);
  const recorded = await state.get(conversationKey);
  const recordedMatches = recorded !== null && recorded.folder === folder;
  const read = await readManifestStatus(folder, recorded?.fileCount ?? 0);
  if (!recordedMatches && read.kind === "error") throw read.error;
  const libraryDir =
    read.kind === "ok"
      ? read.manifest.libraryDir
      : recordedMatches
        ? recorded.libraryDir
        : await chooseLibraryDir(folder, null);
  const realConversationDir = verified ?? (await realpath(folder).catch(() => folder));
  return {
    libraryDir,
    conversationDir: folder,
    realConversationDir,
    ...(read.kind === "ok" && targetBindingsOf(read.manifest)),
  };
}
