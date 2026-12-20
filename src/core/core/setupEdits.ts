import { figureScheduleChange } from "../../shared/figureSchedule";
import { translate } from "../../shared/i18n";
import { versionsWithLibrary } from "../../shared/libraryFacts";
import { setCitationStyle } from "../../shared/mindCitationStyle";
import { sameModel, setMindModel } from "../../shared/mindModel";
import { mindScopeIn, setMindScope } from "../../shared/mindScope";
import { DEFAULT_MIND_STYLE, sameStyle, writeMindStyle } from "../../shared/mindStyle";
import { missingNumberWords } from "../../shared/missingNumbers";
import { mindName } from "../../shared/naming";
import { hasSearchScope } from "../../shared/searchScope";
import type { AgentReach } from "../agents/workings";
import { createFigureScheduleReader } from "../answers/checks/readFigureSchedule";
import { recheckKept } from "../answers/citations";
import type { ChatModelChoice, FigureSchedule, LibrarySource, Mind, SearchScope } from "../api";
import { createEdits } from "../edits";
import { libraryLists, libraryVersion } from "../library/lists";
import type { NewMind } from "../minds";
import { insertBlocks } from "../noteAdding";
import type { Stage9 } from "./setupMindActions";

export function setupEdits(ctx: Stage9) {
  const {
    changes,
    chat,
    checkpoints,
    consent,
    content,
    documents,
    embedding,
    events,
    hasWallOutside,
    late,
    mayRecheckIn,
    meter,
    minds,
    mindsChanged,
    scopeDocuments,
    settings,
    usageData,
    walledFolder,
    walledFolderId,
    walledFolderName,
    writableMind,
  } = ctx;
  /**
   * Edits waiting on the User's word before a run in parts starts on a model billed per token
   * (#2348): the answer resolves the ask, and a stopped or closed edit takes it as no.
   */
  const editAsks = new Map<string, (accept: boolean) => void>();
  // Edit with AI (#93): the change comes back as Proposals; Citations it keeps are checked again.
  const edits = createEdits({
    content,
    changes,
    requireMind: (mindId) => {
      writableMind(mindId);
    },
    defaultModel: () => settings.get().user.chatModel,
    chat,
    consent,
    localOnly: () => embedding.localOnly(),
    missingNumber: () => missingNumberWords(settings.get().language),
    // An edit's kept Citations are checked again, but never one the Note may not read (#2746).
    recheck: (attributes, mindId) =>
      typeof attributes.documentId === "string" && mayRecheckIn(mindId, attributes.documentId)
        ? recheckKept(documents, attributes)
        : null,
    writing: (mindId, place, part) =>
      events.emit("mind.writing", { mindId, place, ...(part && { part }) }),
    estimate: (choice, parts) => {
      const chosen = choice ?? settings.get().user.chatModel;
      const metered = chosen ? chat.metered(chosen) : null;
      return metered ? meter.estimate(metered, parts, 0, "edit") : null;
    },
    ask: (mindId, requestId, parts, estimate, signal) =>
      new Promise<boolean>((resolve) => {
        const done = (accept: boolean) => {
          editAsks.delete(requestId);
          signal.removeEventListener("abort", stopped);
          resolve(accept);
        };
        const stopped = () => done(false);
        if (signal.aborted) {
          done(false);
          return;
        }
        signal.addEventListener("abort", stopped);
        editAsks.set(requestId, done);
        events.emit("edits.ask", { mindId, requestId, parts, estimate });
      }),
    checkpoint: (mindId) => {
      checkpoints.save(mindId, "accept");
    },
  });
  // Check against Documents (#96): check Runs that can only search and cite.
  /** The style the User chose for new Notes; null for the default, which a Note doesn't write. */
  const newNoteStyle = () => {
    const style = settings.get().user.newMindStyle;
    return sameStyle(style, DEFAULT_MIND_STYLE) ? null : style;
  };
  const startInWritingStyle = (mindId: string) => {
    const style = newNoteStyle();
    if (style === null) return;
    content.editSettings(mindId, (mindSettings) => writeMindStyle(mindSettings, style));
  };
  /** A new Mind, in the citation style last chosen for a Mind in its Folder, as its own choice (#289). */
  /**
   * With `headed`, the Mind's text starts with its title as a Heading 1 and an
   * empty line under it: a page has no title field (#908), and a Mind made with
   * its name reads as it did with one.
   */
  const makeMind = (
    input: NewMind,
    {
      headed = false,
      model = null,
      scope = null,
    }: { headed?: boolean; model?: ChatModelChoice | null; scope?: SearchScope | null } = {},
  ): Mind => {
    if (input.folderId !== null) late.library.folder(input.folderId);
    const mind = minds.create(input);
    if (headed) {
      content.edit(mind.id, (note) =>
        insertBlocks(
          note,
          mind.title === ""
            ? [{ type: "heading", attrs: { level: 1 } }]
            : [
                {
                  type: "heading",
                  attrs: { level: 1 },
                  content: [{ type: "text", text: mind.title }],
                },
                { type: "paragraph" },
              ],
        ),
      );
    }
    const style = input.folderId === null ? null : late.library.citationStyle(input.folderId);
    if (style !== null) {
      content.editSettings(mind.id, (mindSettings) => setCitationStyle(mindSettings, style));
    }
    const keepModel =
      model !== null &&
      chat.exists(model.providerId) &&
      !sameModel(model, settings.get().user.chatModel);
    const keepScope = scope !== null && hasSearchScope(scope);
    if (keepModel || keepScope) {
      content.editSettings(mind.id, (mindSettings) => {
        if (!mindSettings.doc) return;
        if (keepModel) setMindModel(mindSettings.doc, model);
        if (keepScope) setMindScope(mindSettings.doc, scope);
      });
    }
    startInWritingStyle(mind.id);
    mindsChanged();
    usageData.record({ event: "mind_created", fields: {} });
    return mind;
  };
  /** The schedules last given as changes, by token, for the next to be given as what differs. */
  const givenSchedules = new Map<string, { mindId: string; rows: FigureSchedule["rows"] }>();
  let scheduleTokens = 0;
  function figureScheduleChangeFor(mindId: string, since: unknown) {
    const schedule = readFigureSchedule(mindId);
    // A token this core didn't give, or no longer keeps, gets the whole schedule.
    const given = typeof since === "string" ? givenSchedules.get(since) : undefined;
    const token = String(++scheduleTokens);
    givenSchedules.set(token, { mindId: schedule.mindId, rows: schedule.rows });
    // A window keeps one schedule per Note it shows, so a few are enough.
    for (const old of givenSchedules.keys()) {
      if (givenSchedules.size <= 8) break;
      givenSchedules.delete(old);
    }
    return figureScheduleChange(
      schedule,
      token,
      given && typeof since === "string" && given.mindId === schedule.mindId
        ? { token: since, rows: given.rows }
        : null,
    );
  }
  const documentVersions = () =>
    new Map(documents.rows().map((document) => [document.id, document.contentHash]));
  // A walled Folder's Documents, Folders and notes are listed only for a Note inside that wall.
  const libraryListsOf = (mindId: string | null) => {
    const ownWall = walledFolder(mindId);
    const sees = (folderId: string | null) => walledFolderId(folderId) === ownWall;
    const listedRows = documents.rows({ listed: true });
    const scoped = scopeDocuments(null, mindId);
    const scopedSet = scoped === null ? null : new Set(scoped);
    const seen =
      scopedSet === null ? listedRows : listedRows.filter((row) => scopedSet.has(row.id));
    const walls = late.library.folders().filter((folder) => folder.keepInside).length;
    return libraryLists({
      source:
        ownWall !== null
          ? {
              kind: "scope",
              name: late.library.folders().find((folder) => folder.id === ownWall)?.name ?? "",
              more: 0,
            }
          : walls > 0
            ? { kind: "left-out", folders: walls }
            : { kind: "library" },
      documents: seen,
      folders: late.library.folders().filter((folder) => sees(folder.id)),
      folderOf: new Map(
        late.library
          .snapshot()
          .assignments.flatMap(({ documentId, groupId }) =>
            groupId === null ? [] : [[documentId, groupId] as const],
          ),
      ),
      notes: minds
        .list()
        .filter((mind) => mind.id !== mindId && sees(mind.folderId))
        .map((mind) => ({
          name: mindName(mind) || translate(settings.get().language, "mind.untitled"),
          folderId: mind.folderId,
        })),
    });
  };
  const userLibraryVersion = (mindId: string | null) => libraryVersion(libraryListsOf(mindId));
  const versionsFor = (mindId: string | null) =>
    versionsWithLibrary(documentVersions(), () => userLibraryVersion(mindId));
  // One object for the life of the core: a total's source footing is cached by it (#2998).
  const scheduleDocuments = {
    citationSource: (passageId: string) => documents.citationSource(passageId),
    documentDate: (documentId: string) => documents.documentDate(documentId),
    pageTexts: (documentId: string, contentHash: string, from: number | null, to: number | null) =>
      documents.pageTexts(documentId, contentHash, from, to),
  };
  const { gatedAutoTitle, readFigureSchedule } = createFigureScheduleReader({
    hasWallOutside,
    mayRecheckIn,
    walledFolderName,
    documentNames: () => documents.names(),
    getMind: (id) => minds.get(id),
    readMindScope: (id) => content.readSettings(id, mindScopeIn),
    language: () => settings.get().language,
    personId: () => settings.get().user.personId,
    peekBlocks: (id, fn) => content.peek(id, fn),
    readBlocks: (id, fn) => content.read(id, fn),
    versionsFor,
    scheduleDocuments,
  });
  /**
   * The Library's lists as an outside agent may count them (#3363): its Documents, its Folders and
   * the Notes it reaches. A Document is filed under the deepest of its Folders that holds it, as
   * list_minds lists it there, and a Folder sits under another only when the agent has that one too.
   */
  const agentLibraryLists = ({
    source,
    documentIds,
    folderIds,
    mindIds,
  }: AgentReach & { source: LibrarySource }) => {
    const granted = late.library.folders().filter((folder) => folderIds.includes(folder.id));
    const parentOf = new Map(late.library.folders().map((folder) => [folder.id, folder.parentId]));
    const grantedAbove = (folderId: string | null): string | null => {
      for (let at = folderId; at !== null; at = parentOf.get(at) ?? null) {
        if (folderIds.includes(at)) return at;
      }
      return null;
    };
    const assigned = new Map(
      late.library
        .snapshot()
        .assignments.flatMap(({ documentId, groupId }) =>
          groupId === null ? [] : [[documentId, groupId] as const],
        ),
    );
    // A meeting is counted once, as its Note (#2528, #3384).
    const grantedIds = new Set(documentIds);
    const listed = documents
      .rows()
      .filter((document) => grantedIds.has(document.id) && document.meetingMindId === null);
    return libraryLists({
      source,
      documents: listed,
      folders: granted.map((folder) => ({ ...folder, parentId: grantedAbove(folder.parentId) })),
      folderOf: new Map(
        listed.flatMap(({ id: documentId }) => {
          const folder = grantedAbove(assigned.get(documentId) ?? null);
          return folder ? [[documentId, folder] as const] : [];
        }),
      ),
      notes: minds
        .list()
        .filter((mind) => mindIds.includes(mind.id))
        .map((mind) => ({
          name: mindName(mind) || translate(settings.get().language, "mind.untitled"),
          folderId:
            mind.folderId !== null && folderIds.includes(mind.folderId) ? mind.folderId : null,
        })),
    });
  };
  return {
    agentLibraryLists,
    documentVersions,
    editAsks,
    edits,
    figureScheduleChangeFor,
    gatedAutoTitle,
    libraryListsOf,
    makeMind,
    newNoteStyle,
    readFigureSchedule,
    startInWritingStyle,
    userLibraryVersion,
    versionsFor,
  };
}

export type Stage10 = Stage9 & ReturnType<typeof setupEdits>;
