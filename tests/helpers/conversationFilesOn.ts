import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createTempDataFolder } from "./core";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];

const NOT_LAID_OUT = "could not lay out the User's Documents";
const folders = new WeakMap<RunRequest, string>();

/**
 * The adapters that turn a Note conversation's files on for `ownAi`, as the app wires them (#4392):
 * each conversation gets a folder of its own inside one conversations root, and a request whose
 * files were not laid out fails the test.
 */
export async function conversationFilesOn(ownAi: OwnAiRunner) {
  const root = await createTempDataFolder();
  const folderFor = async (key: string) => {
    const dir = join(root, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  return {
    ownAi: {
      ...ownAi,
      folder: folderFor,
      // A request whose files weren't laid out still runs, so a test would pass on the new path
      // without ever reading a file.
      run: async (request: RunRequest) => {
        if (request.instructions.includes(NOT_LAID_OUT)) {
          throw new Error("The conversation's files were not laid out.");
        }
        if (request.conversation) folders.set(request, await folderFor(request.conversation.key));
        return ownAi.run(request);
      },
    },
    folderFor,
    conversationFiles: true as const,
    conversationFilesStore: createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => root,
      stateFile: join(root, "conversation-files-dirs.json"),
    }),
  };
}

/** `ownAi` alone with the conversation's files off, or with them on. */
export const ownAiWithFiles = async (ownAi: OwnAiRunner, files: boolean) =>
  files ? await conversationFilesOn(ownAi) : { ownAi };

/** The folder a request's files were laid out in; null when its conversation's files are off. */
export const filesFolderOf = (request: RunRequest): string | null => folders.get(request) ?? null;

/** The files `library/INDEX.txt` lists in `folder`, each as a report_check cites it. */
async function listedFiles(folder: string): Promise<string[]> {
  const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
  return [...index.matchAll(/^- ([^|]+?) \| /gm)].map(([, path]) => {
    const rel = path ?? "";
    return rel.startsWith(`${CONVERSATION_LIBRARY_DIR}/`)
      ? rel
      : `${CONVERSATION_LIBRARY_DIR}/${rel}`;
  });
}

/**
 * A Citation as an AI on the files path writes one: the first listed file that holds `quote`, as
 * `{ file, quote }`. Null when no file holds it.
 */
export async function fileCitation(
  folder: string,
  quote: string,
): Promise<{ file: string; quote: string } | null> {
  for (const file of await listedFiles(folder)) {
    const path = join(folder, file);
    if (existsSync(path) && (await readFile(path, "utf8")).includes(quote)) return { file, quote };
  }
  return null;
}
