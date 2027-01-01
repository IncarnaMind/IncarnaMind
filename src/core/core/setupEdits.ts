import { figureScheduleChange } from "../../shared/figureSchedule";
import { versionsWithLibrary } from "../../shared/libraryFacts";
import { setCitationStyle } from "../../shared/mindCitationStyle";
import { mindModelOf, sameModel, setMindModel } from "../../shared/mindModel";
import { mindScopeIn, setMindScope } from "../../shared/mindScope";
import { DEFAULT_MIND_STYLE, sameStyle, writeMindStyle } from "../../shared/mindStyle";
import { missingNumberWords } from "../../shared/missingNumbers";
import { hasSearchScope } from "../../shared/searchScope";
import { yieldCheckTurn } from "../agents/passagesWithPauses";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { outsideWallGateFor } from "../answers/checks/outsideWall";
import { createFigureScheduleReader } from "../answers/checks/readFigureSchedule";
import { recheckKept } from "../answers/citations";
import {
  type ChatModelChoice,
  type FigureSchedule,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  type Mind,
  type SearchScope,
} from "../api";
import { createEdits } from "../edits";
import { leavesOut } from "../leftOut";
import { createLibraryListsCache } from "../library/listsCache";
import type { NewMind } from "../minds";
import { insertBlocks } from "../noteAdding";
import { mindUpdatesHolding } from "../storage/yjsUpdates";
import type { Stage9 } from "./setupMindActions";

export function setupEdits(ctx: Stage9) {
  const {
    changes,
    chat,
    checkTargets,
    checkpoints,
    consent,
    content,
    db,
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
    walledDocument,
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
    defaultModel: (mindId) =>
      chat.modelInUse(
        content.readSettings(mindId, (mindSettings) =>
          mindSettings.doc ? mindModelOf(mindSettings.doc) : null,
        ),
      ),
    chat,
    consent,
    localOnly: () => embedding.localOnly(),
    missingNumber: () => missingNumberWords(settings.get().language),
    // An edit's kept Citations are checked again, but never one the Note may not read (#2746).
    recheck: (attributes, mindId) =>
      typeof attributes.documentId === "string" && mayRecheckIn(mindId, attributes.documentId)
        ? recheckKept(documents, attributes)
        : null,
    wallGateFor: (mindId) =>
      outsideWallGateFor(mindId, {
        documents,
        hasWallOutside,
        mayRecheckIn,
        walledDocument,
        walledFolder,
        walledFolderName,
      }),
    language: () => settings.get().language,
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
  /** Makes a Mind and fills it in one write, so that a stop leaves all of it or none (#5195). */
  const madeWhole = (make: () => Mind, fill: (mind: Mind) => void): Mind => {
    let made: Mind | undefined;
    try {
      return db.transaction(() => {
        const mind = make();
        made = mind;
        fill(mind);
        content.requireStored(mind.id);
        return mind;
      });
    } catch (error) {
      if (made) content.forget(made.id);
      mindsChanged();
      throw error;
    }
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
    return madeWhole(
      () => minds.create(input),
      (mind) => {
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
      },
    );
  };
  /** The schedules last given as changes, by token, for the next to be given as what differs. */
  const givenSchedules = new Map<string, { mindId: string; rows: FigureSchedule["rows"] }>();
  let scheduleTokens = 0;
  async function figureScheduleChangeFor(mindId: string, since: unknown) {
    const schedule = await readFigureScheduleAsync(mindId);
    // Let a pending keystroke run between building the schedule and diffing its rows.
    if (schedule.rows.length >= 64) await yieldCheckTurn();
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
  const { documentVersions, libraryListsOf, userLibraryVersion, agentLibraryLists } =
    createLibraryListsCache(db, {
      folders: () => late.library.folders(),
      assignments: () => late.library.snapshot().assignments,
      minds: () => minds.list(),
      walledFolder,
      walledFolderId,
      scopeDocuments,
      language: () => settings.get().language,
      exampleIds: () => late.examples.made().documentIds,
      isFileCheck: (mindId) => mindId !== null && fileCheckIdOf(mindId) !== null,
    });
  const versionsFor = (mindId: string | null) =>
    versionsWithLibrary(documentVersions(), () => userLibraryVersion(mindId));
  // One object for the life of the core: a total's source footing is cached by it (#2998).
  const scheduleDocuments = {
    citationSource: (passageId: string) => documents.citationSource(passageId),
    documentDate: (documentId: string) => documents.documentDate(documentId),
    pageTexts: (documentId: string, contentHash: string, from: number | null, to: number | null) =>
      documents.pageTexts(documentId, contentHash, from, to),
  };
  // Seed Notes known to hold nothing left out in one SQL scan on first unloaded lookup,
  // skipping loaded Notes (which may hold unsaved changes) and invalidating per Note on edit.
  const nothingLeftOut = new Set<string>();
  let seededLeftOut = false;
  events.on("mind.update", ({ mindId }) => nothingLeftOut.delete(mindId));
  const seedNothingLeftOut = () => {
    seededLeftOut = true;
    const holding = mindUpdatesHolding(db, INCLUDE_IN_CONTEXT_ATTRIBUTE);
    for (const mind of minds.list()) {
      if (!content.isLoaded(mind.id) && !holding.has(mind.id)) nothingLeftOut.add(mind.id);
    }
  };
  const mayLeaveOut = (mindId: string) => {
    if (content.isLoaded(mindId)) return content.read(mindId, leavesOut);
    if (!seededLeftOut) seedNothingLeftOut();
    if (nothingLeftOut.has(mindId)) return false;
    const may = content.storedHolds(mindId, INCLUDE_IN_CONTEXT_ATTRIBUTE);
    if (!may) nothingLeftOut.add(mindId);
    return may;
  };
  const { gatedAutoTitle, givenFirstLine, readFigureSchedule, readFigureScheduleAsync } =
    createFigureScheduleReader({
      mayLeaveOut,
      hasWallOutside,
      mayRecheckIn,
      walledFolderName,
      documentNames: () => documents.names(),
      getMind: (id) => checkTargets.mind(id) ?? minds.get(id),
      readMindScope: (id) =>
        fileCheckIdOf(id) !== null ? null : content.readSettings(id, mindScopeIn),
      language: () => settings.get().language,
      personId: () => settings.get().user.personId,
      peekBlocks: (id, fn) => checkTargets.peek(id, fn),
      readBlocks: (id, fn) =>
        fileCheckIdOf(id) !== null ? checkTargets.peek(id, fn) : content.read(id, fn),
      isLoadedBlock: (id) => fileCheckIdOf(id) === null && content.isLoaded(id),
      versionsFor,
      scheduleDocuments,
    });
  ctx.bind({ givenFirstLine });
  return {
    agentLibraryLists,
    documentVersions,
    editAsks,
    edits,
    figureScheduleChangeFor,
    gatedAutoTitle,
    libraryListsOf,
    madeWhole,
    makeMind,
    mayLeaveOut,
    newNoteStyle,
    readFigureSchedule,
    startInWritingStyle,
    userLibraryVersion,
    versionsFor,
  };
}

export type Stage10 = Stage9 & ReturnType<typeof setupEdits>;
