import { createDecisionChoice } from "../answers/checks/decisionChoice";
import type { OwnFileKind, SavedExport } from "../api";
import { FileWriteCancelledError, LinkedFolderWritesDeclinedError } from "../errors";
import { removeEmptyFolders } from "../library/lists";
import { createDecisionHosts } from "../providers/decisionHosts";
import { createJevSettings } from "../providers/jevSettings";
import type { Stage14 } from "./setupOutputFiles";

/** What a save that asked the User and got no answer, or a no, comes to; anything else is thrown again. */
export function notSaved(error: unknown): Exclude<SavedExport, { status: "saved" }> {
  if (error instanceof FileWriteCancelledError) return { status: "cancelled" };
  if (error instanceof LinkedFolderWritesDeclinedError) {
    return {
      status: "not-allowed",
      linkedFolderId: error.linkedFolderId,
      linkedFolderPath: error.linkedFolderPath,
    };
  }
  throw error;
}

export function setupDecisions(ctx: Stage14) {
  const {
    adapters,
    bind,
    chat,
    consent,
    documents,
    embedding,
    events,
    folderOfNote,
    late,
    lifetime,
    outputs,
    secrets,
    settings,
  } = ctx;
  /**
   * Saves an export in the Output location, as the window's save: what went wrong is a result, not
   * an error. `from`: the Note it was written from, whose Folder wall it stays behind; null for none.
   */
  const saveExport = async (
    name: string,
    data: Uint8Array,
    from: string | null,
    after: () => void = () => undefined,
    ownFile: OwnFileKind = "export",
  ): Promise<SavedExport> => {
    try {
      const file = await outputs.save({ name, data, ownFile, fromFolder: folderOfNote(from) });
      after();
      return { status: "saved", file };
    } catch (error) {
      return notSaved(error);
    }
  };
  const unlinkFolder = (linkedFolderId: string, keep: readonly string[] = []) => {
    const own = documents.linkedFolders.list().find((each) => each.id === linkedFolderId)?.folderId;
    // First, as linked again it is the same Linked folder: cut off in between, saving asks again.
    outputs.forgetLinkedFolder(linkedFolderId);
    documents.linkedFolders.remove(linkedFolderId, keep, () => {
      const unbound = own ? late.library.unbindLinkedFolder(linkedFolderId, own) : [];
      // Its Folder keeps the User's Notes (ADR-0030); remove empty child Folders before their parents.
      removeEmptyFolders(unbound, late.library.isEmpty, late.library.removeQuietly);
    });
  };
  const jev = createJevSettings({ settings, secrets });
  // Decision models on other hosts (#1907).
  const decisionHosts = createDecisionHosts({
    settings,
    secrets,
    consent,
    providerKey: (catalogId) => chat.apiKeyOf(catalogId),
    localOnly: () => embedding.localOnly(),
    signal: lifetime.signal,
    ...(adapters.decisionOrigins && { origins: adapters.decisionOrigins }),
  });
  const decisionChoice = createDecisionChoice({
    chosen: () => settings.get().device.checkDecisionModel,
    hosts: decisionHosts,
    consent,
    localOnly: () => embedding.localOnly(),
    checksService: () => chat.defaultService(),
    ...(adapters.decisionReadsByDefault !== undefined && {
      readsByDefault: adapters.decisionReadsByDefault,
    }),
  });
  bind({ decisionChoice });
  /** Pushes "documents.tagged" for those of these Documents that still exist. */
  const announceTagged = (documentIds: readonly string[]) => {
    const live = documents.getMany(documentIds);
    if (live.length > 0) events.emit("documents.tagged", live);
  };
  bind({ announceTagged });
  // Set below, once the examples are made.
  bind({ isExampleDocument: () => false });
  return { announceTagged, decisionChoice, decisionHosts, jev, saveExport, unlinkFolder };
}

export type Stage15 = Stage14 & ReturnType<typeof setupDecisions>;
