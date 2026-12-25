import { createNewVersions } from "../documents/newVersions";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiNewVersions(
  ctx: Stage36,
): Pick<Core, "olderVersionOf" | "makeNewVersion" | "takeBackNewVersion"> {
  const { checkedFiles, dataDir, documents, fileChecks, library, recentlyDeleted } = ctx;
  const newVersions = createNewVersions({
    dataDir,
    checkedFiles,
    textFingerprinted: () => documents.fillTextFingerprints(),
    documents,
    isChecked: (documentId) => fileChecks.ofDocuments([documentId]).length > 0,
    remove: (documentId) => ctx.removeDocuments([documentId]),
    restore: (documentId) =>
      void recentlyDeleted.restore([{ kind: "document", id: documentId }], {}),
    stillThere: (documentId) => {
      documents.restored([documentId]);
      library.announce([documentId]);
    },
  });
  return {
    olderVersionOf: (documentId) => newVersions.olderOf(documentId),
    makeNewVersion: (input) => newVersions.make(input),
    takeBackNewVersion: (made) => newVersions.takeBack(made),
  };
}
