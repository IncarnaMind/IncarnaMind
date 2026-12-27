import { exportMarksOf } from "../../shared/exportMarks";
import { bibliographyShown } from "../../shared/mindBibliography";
import { mindModelOf } from "../../shared/mindModel";
import { exportedFamily, lineSpacingOf, mindStyleOf } from "../../shared/mindStyle";
import { readVerification, verificationOf, writeVerification } from "../../shared/verification";
import { silentLogger } from "../activityLog";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import {
  type ExportMindOptions,
  type MarkAiTextChoice,
  MIND_SETTINGS_FIELD,
  type MindExportPreview,
} from "../api";
import { createCheckRecord } from "../checkRecord";
import { linesWithoutComment } from "../checkRecord/linesNotChecked";
import { InvalidInputError } from "../errors";
import { createExports, type ExportsDependencies } from "../exports";
import type { NoteReader } from "../exports/agentWordFiles";
import { createComparisonExport } from "../exports/comparisonExport";
import type { NoteChoice } from "../exports/ledger";
import { setMyCommentsIncluded } from "../exports/noteComments";
import { textOnlyDocuments } from "../exports/sharedPictures";
import { createWordCitationTracker } from "../exports/wordCitationTracker";
import type { Stage12 } from "./setupCheckHelpers";

export function setupExports(ctx: Stage12) {
  const {
    adapters,
    chat,
    checkTargets,
    checkpoints,
    citationStyles,
    citedPages,
    content,
    documents,
    embedding,
    hasWallOutside,
    late,
    mayRecheckIn,
    mindStyleAndText,
    minds,
    now,
    quoteAsRead,
    readFigureSchedule,
    recheckIn,
    scopeItemName,
    settings,
    storedNotes,
    systemPaper,
    usageData,
    userLibraryVersion,
    walledFolderName,
  } = ctx;
  const exportDependenciesOf = (notes: NoteReader): ExportsDependencies => ({
    mind: (mindId) => notes.mind(mindId),
    read: (mindId, look) => notes.read(mindId, look),
    liveDocuments: () => documents.list(),
    libraryVersion: userLibraryVersion,
    keptCitationTexts: () => documents.keptCitationTexts(),
    readableQuote: quoteAsRead,
    language: () => settings.get().language,
    citationStyle: (mindId) => {
      const { style, ...text } = mindStyleAndText(mindId, notes);
      return { style: citationStyles.resolve(style.style, text.textLanguage), ...text };
    },
    font: (mindId) => exportedFamily(notes.readSettings(mindId, mindStyleOf).font),
    lineSpacing: (mindId) => {
      const lineSpacing = lineSpacingOf(notes.readSettings(mindId, mindStyleOf));
      return lineSpacing === "default" ? null : lineSpacing;
    },
    bibliography: (mindId) => notes.readSettings(mindId, bibliographyShown),
    exportMarks: (mindId, format) =>
      notes.readSettings(mindId, (settings) => exportMarksOf(settings, format)),
    formatCitations: (request) => citationStyles.format(request),
    citedPage: (citation) => citedPages.image(citation),
    citedUnits: ({ documentId, contentHash, pageFrom, pageTo }) => {
      if (!documentId || !contentHash) return [];
      const from = typeof pageFrom === "number" ? pageFrom : null;
      const to = from === null ? null : Math.max(from, typeof pageTo === "number" ? pageTo : from);
      return documents.pageTexts(documentId, contentHash, from, to);
    },
    recheckCitation: (citation, mindId) => {
      try {
        return recheckIn({ ...citation, mindId });
      } catch (error) {
        // Its card then says the Document changed, as the Note's does when its check can't run.
        (adapters.log ?? silentLogger).warn("export.recheckFailed", {
          documentId: citation.documentId,
          message: error instanceof Error ? error.message : String(error),
        });
        return "failed";
      }
    },
    sharePageTextOnly: (mindId) => notes.readSettings(mindId, textOnlyDocuments),
    printer: adapters.printer ?? null,
    paper: systemPaper,
    ...(adapters.pictures && { pictures: adapters.pictures }),
    wordPackage: (mindId) => notes.wordPackage?.(mindId) ?? late.wordImports.packageOf(mindId),
    author: () => settings.get().author,
    userName: () => settings.get().user.authorName,
    keptInside: (mindId, documentId) =>
      mayRecheckIn(mindId, documentId) ? null : (walledFolderName(documentId) ?? ""),
    hasWall: (mindId) => hasWallOutside(mindId),
    isOthersText: (mindId) => {
      const file = checkTargets.documentOf(mindId);
      return file !== null && file.handedBy === null && file.ownFile === null;
    },
    wordCitationTracker: (mindId, reserved) =>
      ctx.db.get("SELECT 1 FROM minds WHERE id = ? AND deleted_at IS NULL", [mindId])
        ? createWordCitationTracker(ctx.db, mindId, now, adapters.log ?? silentLogger, reserved)
        : null,
    log: adapters.log ?? silentLogger,
    now,
  });
  const exportDependencies = exportDependenciesOf(checkTargets.exportNotes(storedNotes));
  const mindExports = createExports({
    ...exportDependencies,
    notChecked: async (mindId) => linesWithoutComment(await checkRecord.build(mindId)),
  });
  const comparisonExport = createComparisonExport(exportDependencies);
  const checkRecord = createCheckRecord({
    mind: (mindId) =>
      (typeof mindId === "string" && checkTargets.mind(mindId)) || minds.get(mindId),
    read: (mindId, look) => checkTargets.peek(mindId, look),
    providers: () => chat.list(),
    documents: () => documents.listForCheckRecord(),
    documentsFor: (refs) => documents.listForCheckRecord(refs),
    libraryVersion: userLibraryVersion,
    keptCitationTexts: () => documents.keptCitationTexts(),
    readableQuote: ({ documentId, contentHash, pageFrom, pageTo, quote }) =>
      documentId && quote
        ? documents.readableQuote({
            documentId,
            contentHash: contentHash ?? null,
            pageFrom: pageFrom ?? null,
            pageTo: pageTo ?? null,
            quote,
          })
        : null,
    readableQuoteReader: () => {
      const read = documents.readableQuoteReader();
      return ({ documentId, contentHash, pageFrom, pageTo, quote }) =>
        documentId && quote
          ? read({
              documentId,
              contentHash: contentHash ?? null,
              pageFrom: pageFrom ?? null,
              pageTo: pageTo ?? null,
              quote,
            })
          : null;
    },
    documentName: (id) => scopeItemName("document", id),
    localMode: () => embedding.localOnly(),
    language: () => settings.get().language,
    userName: () => settings.get().user.authorName,
    printer: adapters.printer ?? null,
    paper: systemPaper,
    now,
    figures: (mindId, known) =>
      fileCheckIdOf(mindId) === null ? readFigureSchedule(mindId, known).rows : [],
    personId: () => settings.get().user.personId,
    keptInside: (mindId, documentId) =>
      mayRecheckIn(mindId, documentId) ? null : (walledFolderName(documentId) ?? ""),
    hasWall: (mindId) => hasWallOutside(mindId),
    outsideCitationGate: (mindId) => late.checks.outsideCitationGate(mindId),
  });
  const verificationOfNote = (mindId: string) =>
    content.read(mindId, (blocks) => (blocks.doc ? verificationOf(blocks.doc) : null));
  const setNoteComments = (mindId: string, on: boolean) => {
    const verifying = content.edit(mindId, (blocks) => {
      const settings = blocks.doc?.getMap<unknown>(MIND_SETTINGS_FIELD);
      const now = settings && readVerification(settings);
      if (!settings || !now) return false;
      if (now.comments !== on) writeVerification(settings, { ...now, comments: on });
      return true;
    });
    if (!verifying) throw new InvalidInputError({ key: "error.verify.notVerifying" });
  };
  const setNoteChoice = (mindId: string, { of, on }: NoteChoice) =>
    of === "check"
      ? setNoteComments(mindId, on)
      : content.editSettings(mindId, (mindSettings) => setMyCommentsIncluded(mindSettings, on));
  /**
   * Sent as Word or PDF (#1933): History keeps the Note as it went, with the file's name. False
   * when it couldn't, which the result line says; the file is saved all the same.
   */
  const keepSent = (
    mindId: string,
    options: ExportMindOptions,
    name: string,
    read: NonNullable<ReturnType<typeof content.storedState>>,
  ): boolean => {
    if (options.format !== "docx" && options.format !== "pdf") return true;
    try {
      checkpoints.sent(mindId, name, read);
      return true;
    } catch (error) {
      console.error(`export: History couldn't keep Mind ${mindId} as it was sent`, error);
      return false;
    }
  };
  /**
   * Keeps where Citations went and whether a Word file marks AI text, the first time an export
   * settles them, so Export options and the next file say the choice rather than the default
   * again (#1945). A request that named the marking for its own file leaves the saved choice as
   * it was.
   */
  async function rememberExportChoices(
    exported: Pick<MindExportPreview, "citationPlace">,
    named: MarkAiTextChoice | null,
    chosenMarkAiText: boolean | null,
  ): Promise<void> {
    const preferences = settings.get().user.exportOptions;
    const markAiText =
      named === null && chosenMarkAiText !== null && preferences.docx.markAiText === null
        ? chosenMarkAiText
          ? "mark"
          : "leave"
        : null;
    const citationPlace =
      exported.citationPlace !== null && preferences.citationPlace === undefined
        ? exported.citationPlace
        : null;
    if (markAiText === null && citationPlace === null) return;
    await late.api?.updateSettings({
      user: {
        exportOptions: {
          ...preferences,
          ...(citationPlace !== null && { citationPlace }),
          docx: { ...preferences.docx, ...(markAiText !== null && { markAiText }) },
        },
      },
    });
  }
  /** Usage data: which format, and whether Questions went with it. */
  const recordExport = (options: ExportMindOptions) =>
    usageData.record({
      event: "mind_exported",
      fields: {
        format: options.format,
        // Questions are in a Markdown export unless left out, and in a .docx only if asked for.
        questions:
          typeof options.includeQuestions === "boolean"
            ? options.includeQuestions
            : options.format === "markdown",
      },
    });
  const ownModelIn = (mindId: string) =>
    content.readSettings(mindId, (mindSettings) =>
      mindSettings.doc ? mindModelOf(mindSettings.doc) : null,
    );
  const modelInUseIn = (mindId: string) => chat.modelInUse(ownModelIn(mindId));
  return {
    checkRecord,
    comparisonExport,
    exportDependenciesOf,
    keepSent,
    mindExports,
    modelInUseIn,
    ownModelIn,
    recordExport,
    rememberExportChoices,
    setNoteChoice,
    verificationOfNote,
  };
}

export type Stage13 = Stage12 & ReturnType<typeof setupExports>;
