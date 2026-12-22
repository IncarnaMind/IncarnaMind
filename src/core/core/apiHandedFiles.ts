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
      const { mindId } = input;
      const documentId = mindId === null ? null : handedFiles.ofMind(mindId)?.file.documentId;
      if (documentId) {
        const shown = documents.get(documentId).contentHash;
        await handedOnDisk.readAgain(documentId);
        // The lines asked about are of the version before: the User looks at the new one first.
        if (input.ask.kind === "fix" && documents.get(documentId).contentHash !== shown) {
          throw new InvalidInputError({ key: "error.handedFile.changed" });
        }
      }
      return agentAsk.ask(input);
    },
    readHandedFile: async (documentId) => ({
      onDisk: handedAs(documentId) ? await handedOnDisk.readAgain(documentId) : null,
    }),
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
