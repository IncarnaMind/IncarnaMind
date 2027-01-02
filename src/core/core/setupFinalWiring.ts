import { readFile, rm } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { translate } from "../../shared/i18n";
import { isOlderOffice, newerFormatOf } from "../../shared/unreadFiles";
import { silentLogger } from "../activityLog";
import { createAgentAsk } from "../agents/ask";
import type { CoreApi } from "../api";
import { contentKindOf } from "../documents/formats/sniff";
import { InvalidInputError, NotFoundError } from "../errors";
import { createLibraryCopies } from "../libraryCopies";
import { writeupPlan } from "../meetings/writeupTemplates";
import { createNoteConversationSearch } from "../noteConversationSearch";
import { keepLastPickInNotes } from "../providers/lastPick";
import { createNoteModelPicks } from "../providers/noteModelPicks";
import { addedCounts } from "../usageTracking";
import { createDailyPurgeCleanup } from "./purgedCleanup";
import type { Stage35 } from "./setupOwnAiConversations";

export function setupFinalWiring(ctx: Stage35) {
  const {
    adapters,
    agents,
    agentSetup,
    allowDocumentQuote,
    allowFixQuote,
    sentenceGateFor,
    batches,
    bind,
    candidateReviews,
    chat,
    checkTargets,
    citedIn,
    content,
    db,
    documents,
    events,
    gatedAutoTitle,
    handedFiles,
    handedMarks,
    late,
    leftEmptyNotes,
    library,
    lifetime,
    liveSummaries,
    meetingWriteupTemplate,
    meetings,
    mindIndex,
    minds,
    now,
    ownAiConversations,
    scopeItemName,
    settings,
    usageData,
    wordFileFrom,
  } = ctx;
  const agentAsk = createAgentAsk({
    meetingTranscript(meetingId, mindId) {
      try {
        const meeting = meetings.get(meetingId);
        return meeting.mindId === mindId && meeting.transcript?.state === "saved"
          ? meeting.transcript.documentId
          : null;
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
    },
    async meetingWriteup(meetingId, mindId, explicitTemplateId) {
      const meeting = meetings.get(meetingId);
      const skillId =
        explicitTemplateId !== undefined ? explicitTemplateId : (meeting.writeupTemplateId ?? null);
      if (meeting.mindId !== mindId || !skillId) return null;
      const template = await meetingWriteupTemplate(skillId);
      if (!template) return { fallback: true };
      if (
        explicitTemplateId === undefined &&
        meetings.get(meetingId).writeupTemplateId !== skillId
      ) {
        return null;
      }
      const language = settings.get().language;
      const english = writeupPlan(template, "en");
      const chinese = writeupPlan(template, "zh-CN");
      const outline = JSON.stringify(
        english.sections.join("\n") === chinese.sections.join("\n")
          ? english.sections
          : { en: english.sections, "zh-CN": chinese.sections },
      );
      return {
        text: translate(language, "agents.ask.meeting.template", {
          outline,
          fill: translate(
            language,
            template.fillUncovered
              ? "agents.ask.meeting.template.uncovered"
              : "agents.ask.meeting.template.onlyNotes",
          ),
          guidance: JSON.stringify(template.steps),
        }),
      };
    },
    askable: (mindId, documentId) => agents.askable(mindId, documentId),
    reads: (pairingId, ids, mindId) => agents.reads(pairingId, ids, mindId),
    nameOf: (kind, id) => scopeItemName(kind, id),
    whereIn(mindId) {
      const wheres = new Map(
        handedMarks(mindId, null).needLook.map((claim) => [claim.checkId, claim.where]),
      );
      return (checkId) => (checkId === null ? null : (wheres.get(checkId) ?? null));
    },
    handedFile(mindId) {
      const found = handedFiles.ofMind(mindId);
      if (!found) return null;
      return {
        title: found.file.title,
        version: found.version.number,
        from: wordFileFrom(found.file),
      };
    },
    allowFixQuote,
    allowDocumentQuote,
    mindBlocks: (mindId, look) => ctx.content.read(mindId, look),
    sentenceGateFor,
    mind: (mindId) => {
      const mind = minds.list().find((each) => each.id === mindId);
      return mind ? { ...mind, autoTitle: gatedAutoTitle(mind) } : checkTargets.mind(mindId);
    },
    keepRequest: (request) => agents.keepRequest(request),
    askedToCheck: (pairingId, mindId) => agents.askedToCheck(pairingId, mindId),
    openLink: adapters.agents?.openLink ?? null,
    ...(adapters.agents?.takesLink && { takesLink: adapters.agents.takesLink }),
    installed: async (client) =>
      (await agentSetup.clients()).some((each) => each.id === client && each.installed),
    say: (key, params) => translate(settings.get().language, key, params),
    log: adapters.log ?? silentLogger,
  });
  /** The files the last add skipped: only those can be shown in the file manager (#762). */
  const skippedForShowing = new Set<string>();
  const addDocuments = async (
    paths: string[],
    options?: Parameters<CoreApi["addDocuments"]>[1],
    onNew?: (documentId: string) => void,
  ): ReturnType<CoreApi["addDocuments"]> => {
    const batchId = batches.begin(library.target(options));
    const since = now();
    const result = await documents
      .add(paths, (documentId) => {
        batches.added(batchId, documentId);
        onNew?.(documentId);
      })
      .finally(() => batches.done(batchId));
    // A file an agent cited by its path that the User adds themselves is one of their own (#3509).
    const added = result.documents.map((document) => {
      if (document.citedBy === null) return document;
      documents.setCitedBy(document.id, null);
      return documents.get(document.id);
    });
    skippedForShowing.clear();
    for (const skipped of result.skipped) skippedForShowing.add(skipped.path);
    usageData.record({ event: "documents_added", fields: addedCounts(result, since) });
    return { ...result, documents: added, batchId };
  };
  bind({ addDocuments });
  /** The temporary .docx copies the Word import screen has, each with the folder to remove (#104). */
  const wordConversions = new Map<string, string>();
  /** Removes a converted Word copy's temporary folder, once nothing needs it. */
  const discardWordCopy = async (path: string): Promise<void> => {
    const folder = wordConversions.get(path);
    if (folder === undefined) return;
    wordConversions.delete(path);
    await rm(folder, { recursive: true, force: true }).catch((error: unknown) => {
      (adapters.log ?? silentLogger).warn("word.convert.cleanupFailed", {
        code: (error as NodeJS.ErrnoException).code ?? "unknown",
      });
    });
  };
  /** The kind an old Office or WPS file is converted to, by its extension; null for any other file. */
  const CONVERTIBLE: Readonly<Record<string, "docx" | "xlsx" | "pptx">> = {
    ".doc": "docx",
    ".dot": "docx",
    ".docm": "docx",
    ".wps": "docx",
    ".odt": "docx",
    ".wpd": "docx",
    ".xls": "xlsx",
    ".xlt": "xlsx",
    ".xlsm": "xlsx",
    ".xlsb": "xlsx",
    ".et": "xlsx",
    ".ods": "xlsx",
    ".ppt": "pptx",
    ".pot": "pptx",
    ".pps": "pptx",
    ".pptm": "pptx",
    ".dps": "pptx",
    ".odp": "pptx",
  };
  /**
   * The newer format a Word, Excel or PowerPoint 97–2003 file under a newer one's name converts
   * to (#4032), told from its bytes; null for any other file, or one that can't be read.
   */
  const olderOfficeTarget = async (path: string): Promise<"docx" | "xlsx" | "pptx" | null> => {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(path));
    } catch (error) {
      (adapters.log ?? silentLogger).warn("documents.convert.unreadable", {
        code: (error as NodeJS.ErrnoException).code ?? "unknown",
      });
      return null;
    }
    const kind = contentKindOf(bytes);
    return kind && isOlderOffice(kind) ? newerFormatOf(kind) : null;
  };
  /** A file path a call gave: an absolute path, as `addDocuments` takes. */
  const filePathOf = (path: unknown): string => {
    if (typeof path !== "string" || !isAbsolute(path)) {
      throw new InvalidInputError({ key: "error.files.pathRequired" });
    }
    return path;
  };
  /**
   * Converts `path` with the LibreOffice on this computer (#762), if it is a
   * file IncarnaMind converts and one is found; `problem` says why not.
   */
  const convertedCopy = async (
    path: string,
    target: "docx" | "xlsx" | "pptx",
  ): Promise<{ converted: Uint8Array; name: string } | { problem: "unavailable" | "failed" }> => {
    const converter = adapters.officeConverter;
    if (!converter || !(await converter.available())) return { problem: "unavailable" };
    const converted = await converter.convert(path, target);
    if (converted.outcome === "failed") {
      // Never the file's name or LibreOffice's own words, which carry its path.
      (adapters.log ?? silentLogger).warn("documents.convert.failed", { target });
      return { problem: "failed" };
    }
    return { converted: converted.bytes, name: converted.name };
  };
  keepLastPickInNotes({
    db,
    settings,
    content,
    saved: (providerId) => chat.exists(providerId),
    log: adapters.log ?? silentLogger,
  });
  const noteModelPicks = createNoteModelPicks({
    db,
    settings,
    chat,
    content,
    signal: lifetime.signal,
    onChanged: () => {
      liveSummaries.changed(meetings.list(), true);
      candidateReviews.changed();
    },
    log: adapters.log ?? silentLogger,
  });
  const noteConversationSearch = createNoteConversationSearch({
    db,
    conversations: () => ownAiConversations.list(),
    reportError: (error) => console.error(error),
  });
  noteConversationSearch.start();
  mindIndex.start();
  citedIn.start();
  leftEmptyNotes.purge();
  const libraryCopies = createLibraryCopies({
    adapter: adapters.libraryCopies,
    db,
    settings,
    now,
    checkRunning: () => late.checkRunning(),
    damaged: (damage) => events.emit("library.damaged", damage),
    reportError: (error) => console.error("libraryCopies: the daily copy failed", error),
  });
  const purgedCleanup = createDailyPurgeCleanup(ctx);
  return {
    CONVERTIBLE,
    addDocuments,
    agentAsk,
    convertedCopy,
    discardWordCopy,
    filePathOf,
    libraryCopies,
    noteConversationSearch,
    noteModelPicks,
    olderOfficeTarget,
    purgedCleanup,
    skippedForShowing,
    wordConversions,
  };
}

export type Stage36 = Stage35 & ReturnType<typeof setupFinalWiring>;
