import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { displayName } from "../../shared/documentNames";
import { hashBytes } from "../documents/files";
import { InvalidInputError, NotFoundError } from "../errors";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

/** A file an agent handed over, taken out of IncarnaMind (#5002). */
export function apiHandedFiles(
  ctx: Stage36,
): Pick<
  Core,
  | "readHandedFile"
  | "seenReplacedEdit"
  | "saveHandedFileCopy"
  | "openDocumentInApp"
  | "showDocumentInFolder"
  | "askAgent"
> {
  const { adapters, agentAsk, dataDir, documents, handedFiles, handedOnDisk, library, outputs } =
    ctx;

  const handedAs = (documentId: string) =>
    documents.get(documentId).linkedFolderId === null
      ? (handedFiles.holding(documentId).at(-1) ?? null)
      : null;

  /** Null too while the Document holds that edit: a hand-over part way, or one it couldn't read. */
  function replacedEditOf(documentId: string): number | null {
    const file = handedAs(documentId);
    const number = file && handedFiles.replacedEdits.of(file.id);
    const edit = file && handedFiles.versions(file.id).find((each) => each.number === number);
    return edit && edit.contentHash !== documents.get(documentId).contentHash ? edit.number : null;
  }

  /** The file to open or show: an agent's where the agent keeps it, never IncarnaMind's copy of it. */
  async function pathOf(documentId: string): Promise<string> {
    if (!handedAs(documentId)) return documents.filePath(documentId);
    const contentHash = await handedOnDisk.readAgain(documentId);
    const path = await handedOnDisk.place(documentId);
    if (path === null || contentHash !== documents.get(documentId).contentHash) {
      throw new NotFoundError({ key: "error.handedFile.notThere" });
    }
    return path;
  }

  return {
    askAgent: async (input) => {
      const { mindId, ask } = input;
      const checked = mindId === null ? null : handedFiles.ofMind(mindId)?.file.documentId;
      const about = new Set([
        ...(checked ? [checked] : []),
        ...("documentId" in ask && ask.documentId ? [ask.documentId] : []),
        ...(input.onScreen ?? []),
        ...(input.scope?.documentIds ?? []),
      ]);
      /** What the ask points into: its lines or its slide are of the version in view. */
      const pointsInto =
        ask.kind === "deck-edit" ? ask.documentId : ask.kind === "fix" ? checked : null;
      const hashOf = (documentId: string) => documents.getMany([documentId]).at(0)?.contentHash;
      const readFirst = async (documentId: string) => {
        const shown = hashOf(documentId);
        const onDisk = await handedOnDisk.readAgain(documentId);
        const now = hashOf(documentId);
        // An edit made here may be saved meanwhile: only the file's own change is news to the User.
        if (documentId === pointsInto && now !== shown && now === onDisk) {
          throw new InvalidInputError({ key: "error.handedFile.changed" });
        }
      };
      // A scope can name a whole Library.
      const handed = [...about].filter((documentId) => handedFiles.holding(documentId).length > 0);
      await Promise.all(handed.map(readFirst));
      return agentAsk.ask(input);
    },
    readHandedFile: async (documentId) => {
      if (!handedAs(documentId)) return { onDisk: null, replacedEdit: null };
      const onDisk = await handedOnDisk.readAgain(documentId);
      return { onDisk, replacedEdit: replacedEditOf(documentId) };
    },
    seenReplacedEdit: async (documentId) => {
      const file = handedAs(documentId);
      if (file) handedFiles.replacedEdits.seen(file.id);
    },
    saveHandedFileCopy: async ({ documentId, version: asked }) => {
      const file = handedAs(documentId);
      if (!file) throw new NotFoundError({ key: "error.handedFile.notFound" });
      if (asked === null) await handedOnDisk.readAgain(documentId);
      const document = documents.get(documentId);
      const versions = handedFiles.versions(file.id);
      const version =
        asked !== null && "number" in asked
          ? versions.find((each) => each.number === asked.number)
          : versions.findLast(
              (each) => each.contentHash === (asked?.contentHash ?? document.contentHash),
            );
      const wanted =
        version?.contentHash ??
        (asked === null || ("contentHash" in asked && asked.contentHash === document.contentHash)
          ? document.contentHash
          : null);
      if (wanted === null) throw new NotFoundError({ key: "error.versions.unknownVersion" });
      const data = new Uint8Array(
        await readFile(version ? join(dataDir, version.file) : document.path),
      );
      if (hashBytes(data) !== wanted) {
        throw new InvalidInputError({ key: "error.handedFile.copyChanged" });
      }
      return outputs.save({
        name: `${displayName(document)}.${file.kind}`,
        data,
        ownFile: "export",
        fromFolder: library.folderOfDocument(documentId),
      });
    },
    openDocumentInApp: async (documentId) => {
      const address = documents.get(documentId).web?.address;
      if (address) return adapters.browser.open(address);
      const path = await pathOf(documentId);
      if (!adapters.shell)
        throw new Error("This copy of IncarnaMind can't open files in other apps.");
      await adapters.shell.openPath(path);
    },
    showDocumentInFolder: async (documentId) => {
      const path = await pathOf(documentId);
      if (!adapters.shell) throw new Error("This copy of IncarnaMind can't show files.");
      adapters.shell.showItemInFolder(path);
    },
  };
}
