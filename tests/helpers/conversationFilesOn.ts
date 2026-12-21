import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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
  const defaultFolderFor = async (key: string) => {
    const dir = join(root, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  let seenParent: string | null = null;
  const seenDirs = new Map<string, string>();
  const folderFor = async (key: string) => {
    const dir = ownAi.folder ? await ownAi.folder(key) : await defaultFolderFor(key);
    if (dir) {
      seenDirs.set(key, dir);
      if (ownAi.folder && !seenParent) seenParent = dirname(dir);
    }
    return dir;
  };
  const wrappedRun = (request: RunRequest) => {
    if (request.instructions.includes(NOT_LAID_OUT)) {
      throw new Error("The conversation's files were not laid out.");
    }
    if (request.conversation) {
      const dir = seenDirs.get(request.conversation.key);
      if (dir) folders.set(request, dir);
    }
    return ownAi.run(request);
  };
  const wrapped: OwnAiRunner = new Proxy(ownAi, {
    get(target, prop, receiver) {
      if (prop === "folder") return folderFor;
      if (prop === "run") return wrappedRun;
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    ownAi: wrapped,
    folderFor,
    conversationFilesStore: createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => seenParent ?? root,
      stateFile: join(root, "conversation-files-dirs.json"),
    }),
  };
}

/** Wires `ownAi` with a temporary conversation-files folder and store. */
export const ownAiWithFiles = async (ownAi: OwnAiRunner, _files = true) =>
  await conversationFilesOn(ownAi);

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
