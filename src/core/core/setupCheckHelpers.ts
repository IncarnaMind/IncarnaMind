import { writeAppRecordLines } from "../../shared/appRecordLines";
import { readableQuoteText } from "../../shared/readableQuote";
import { createAiUseStatement } from "../aiUseStatement";
import { recheckCitation, sharedQuoteLooks } from "../answers/citations";
import type { CitationAttributes, OwnFileKind, RecheckCitationInput, RecheckResult } from "../api";
import { createNoteAdding, insertBlocks } from "../noteAdding";
import { createWindowPresence } from "../windowPresence";
import type { Stage11 } from "./setupChecks";

export function setupCheckHelpers(ctx: Stage11) {
  const {
    adapters,
    aiUse,
    answers,
    chat,
    checks,
    content,
    conversations,
    documents,
    events,
    late,
    makeMind,
    mayRecheckFrom,
    minds,
    now,
    ownFiles,
    recordAllAiUse,
    settings,
    userLibraryVersion,
    walledDocument,
    walledDocuments,
    walledFolder,
    walledFolderId,
    walledFolderName,
    writableMind,
  } = ctx;
  /** What an earlier run, or a check that threw, left as if something still worked on it. */
  const settleUnfinished = (mindId: string) => {
    answers.settleOrphans(mindId);
    checks.settleStale(mindId);
  };
  const windows = createWindowPresence(
    [
      {
        calls: ["holdMindCheck"],
        gone: (clientId) => checks.forgetCheckWindow(clientId),
        reloaded: (clientId) => checks.forgetCheckWindow(clientId),
      },
      // A reloaded page shows no editor open, so its held messages wait for none (#3765), and has
      // forgotten the requests it asked, whose changes it would apply once they end (#3901).
      {
        calls: ["editHeldInNote", "askInNote"],
        gone: (clientId) => late.ownAiConversations.windowGone(clientId),
        reloaded: (clientId) => late.ownAiConversations.windowGone(clientId),
      },
    ],
    (error) => console.error("A window that went still holds something:", error),
  );
  /**
   * A Citation checked again in the Note or conversation it is shown in: one whose Document is
   * kept inside a walled Folder that place is outside isn't read from there, so the check it was
   * made with stands, as for a Citation made before the wall (#1934, #2782).
   */
  const recheckIn = (input: RecheckCitationInput): RecheckResult => {
    const place = { mindId: input.mindId, conversationId: input.conversationId ?? null };
    if (mayRecheckFrom(place, input.documentId)) return recheckCitation(documents, input);
    return { keptInside: walledFolderName(input.documentId) ?? "" };
  };
  const lookElsewhere = sharedQuoteLooks(documents);
  // "Add to note" into a Mind that isn't open (#201), with its Citations checked where they land.
  const noteAdding = createNoteAdding({
    content,
    requireMind: (mindId) => writableMind(mindId).id,
    recheck: recheckIn,
    askedScope: ({ from }, mindId) => {
      const asked =
        from.artifactKind === "conversation"
          ? conversations.askedScope(from.artifactId, from.anchor.messageId)
          : null;
      // A Note outside a wall never takes a walled Folder or Document into its scope (#1934).
      if (asked === null || walledFolder(mindId) !== null) return asked;
      const walled = new Set(walledDocuments());
      return {
        ...asked,
        folderIds: asked.folderIds.filter((id) => walledFolderId(id) === null),
        documentIds: asked.documentIds.filter((id) => !walled.has(id)),
      };
    },
    mindFolder: (mindId) => minds.get(mindId).folderId,
    recordAiUse: (inputs) => recordAllAiUse(inputs),
    now: () => adapters.now?.() ?? new Date(),
  });
  // The AI use statement (#739): a new Mind, made from what the Mind records.
  const aiUseStatement = createAiUseStatement({
    mind: (mindId) => minds.get(mindId),
    read: (mindId, look) => content.peek(mindId, look),
    entries: (mindId) => aiUse.list(mindId),
    providers: () => chat.list(),
    documents: () => documents.names(),
    libraryVersion: userLibraryVersion,
    keptCitationTexts: () => documents.keptCitationTexts(),
    language: () => settings.get().language,
    createMind: makeMind,
    write: (mindId, blocks) =>
      content.edit(mindId, (note) => {
        insertBlocks(note, blocks);
        if (note.doc) writeAppRecordLines(note.doc, note);
      }),
    now,
  });
  const announcedOwnWalls = new Map<string, string>();
  const syncOwnDocumentWalls = (ids: readonly string[]) => {
    let changed = false;
    for (const id of ids) {
      const current = walledDocument(id);
      if ((announcedOwnWalls.get(id) ?? null) !== current) {
        if (current === null) announcedOwnWalls.delete(id);
        else announcedOwnWalls.set(id, current);
        changed = true;
      }
    }
    if (changed) events.emit("library.changed", null);
  };
  // A Document already indexed with the same bytes is marked at once, and every window hears of it.
  const recordOwnFile = (data: Uint8Array, kind: OwnFileKind, folderId: string | null) => {
    const marked = ownFiles.record(data, kind, folderId);
    for (const document of documents.getMany(marked)) events.emit("document.status", document);
    syncOwnDocumentWalls(marked);
  };
  const quoteAsRead = ({
    documentId,
    contentHash,
    pageFrom,
    pageTo,
    quote,
  }: Partial<CitationAttributes>): string | null => {
    if (!quote) return null;
    const fromDocument = documentId
      ? documents.readableQuote({
          documentId,
          contentHash: contentHash ?? null,
          pageFrom: pageFrom ?? null,
          pageTo: pageTo ?? null,
          quote,
        })
      : null;
    return fromDocument ?? readableQuoteText(quote);
  };
  return {
    aiUseStatement,
    announcedOwnWalls,
    lookElsewhere,
    noteAdding,
    quoteAsRead,
    recheckIn,
    recordOwnFile,
    settleUnfinished,
    syncOwnDocumentWalls,
    windows,
  };
}

export type Stage12 = Stage11 & ReturnType<typeof setupCheckHelpers>;
