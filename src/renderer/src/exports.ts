import { create } from "zustand";
import {
  type CheckRecordFormat,
  type CitationPlace,
  EXPORT_FORMATS,
  type ExportFormat,
  type ExportPreferences,
  type LeftFigures,
  type MarkAiTextChoice,
  type SavedCheckRecord,
  type SavedComparisonExport,
  type SavedExport,
  type SavedMindExport,
  type SentenceChecksExported,
  type SourcesTold,
  type UnnamedSources,
  type WordExportLoss,
} from "../../core/api";
import {
  type CitedCount,
  DEFAULT_CITATION_PLACE,
  withCitationPlace,
  withMarking,
} from "../../shared/exportOptions";
import type { MessageKey } from "../../shared/i18n";
import { core } from "./core";
import { describeError, saveErrorMessage } from "./errors";
import * as exportChecks from "./exportChecks";
import { ownMindsOf } from "./home";
import { translateNow } from "./i18n";
import { folderName } from "./linkedFolders";
import { useAppStore } from "./store";
import { useUndo } from "./undo";

/** Each format's name, as the options sheet, the menus and ⌘K say it. */
export const FORMAT_LABELS: Readonly<Record<ExportFormat, MessageKey>> = {
  docx: "export.format.docx",
  pdf: "export.format.pdf",
  "source-pack": "export.format.source-pack",
  html: "export.format.html",
  "share-page": "export.format.share-page",
  markdown: "export.format.markdown",
};

/** Until settings load, as the core's defaults have it. */
const DEFAULT_PREFERENCES: ExportPreferences = {
  format: "docx",
  docx: {
    includeQuestions: false,
    trackChanges: true,
    markAiText: null,
    commentFailedChecks: true,
  },
  pdf: { includeQuestions: false },
  html: { includeQuestions: false },
  "share-page": { includeQuestions: false, citationCards: true, checkedLine: false },
};

/** The formats Export options offers and Export writes: the web page has its own Share sheet (#1258). */
export const EXPORT_OPTIONS_FORMATS = EXPORT_FORMATS.filter((format) => format !== "share-page");

/** The format Export remembers: a web page saved before the Share sheet opens as HTML (#1258). */
export const exportFormatNow = (format: ExportFormat): ExportFormat =>
  format === "share-page" ? "html" : format;

export const exportPreferences = (): ExportPreferences => {
  const saved = useAppStore.getState().settings?.user.exportOptions ?? DEFAULT_PREFERENCES;
  const format = exportFormatNow(saved.format);
  return format === saved.format ? saved : { ...saved, format };
};

export const COMPARISON_EXCEL = "comparison-xlsx";
export const COMPARISON_CSV = "comparison-csv";
export const FIGURE_SCHEDULE_EXCEL = "figure-schedule-xlsx";

export type ExportKind =
  | ExportFormat
  | "check-record"
  | typeof COMPARISON_EXCEL
  | typeof COMPARISON_CSV
  | typeof FIGURE_SCHEDULE_EXCEL;

export const isCheckRecord = (kind: ExportKind): kind is "check-record" => kind === "check-record";

/** The choices that made a Word or PDF file, open under its Saved line: the marking, and where Citations go (#1945). */
export interface ExportChanging {
  format: "docx" | "pdf";
  mark: boolean;
  places: CitedCount | null;
  /** Whether it gets check comments: always asked of someone else's Word file (#110). */
  comments: boolean;
  /** Whether it shows the User's edits as tracked changes: asked of a file that does. */
  edits: boolean;
}

/**
 * How the last export went, said in the Mind it exported (`ExportResultLine`); `tableId` names
 * the comparison table a workbook was made from.
 */
export type ExportResult = { tableId?: string } & (
  | { mindId: string; state: "saving"; format: ExportKind }
  | {
      mindId: string;
      state: "saved";
      format: ExportKind;
      path: string;
      name: string;
      /** The check record's CSV, saved beside the PDF named. */
      withCsv: boolean;
      /** The check record's files that couldn't be saved, each with why: the other was kept. */
      failures: { format: CheckRecordFormat; reason: string }[];
      /** The folder it is in, which the line names. */
      folder: string;
      inDefaultFolder: boolean;
      /** When it was saved, in ms, so a line the User left behind doesn't come back long after. */
      at: number;
      unverified: number;
      /** The comparison-table columns the file leaves out, for the line to say. */
      hiddenColumns: number;
      /** The Documents the file leaves unnamed, kept inside a Folder, which only the line names. */
      unnamedSources?: UnnamedSources;
      commentsTell?: SourcesTold;
      /** Made by Verify from someone else's file: its comments have their own choice (#110). */
      othersFile: boolean;
      /** Written again beside this file, which the User had changed (#110); null otherwise. */
      changedFile: string | null;
      /** The sentences whose check isn’t good, whether they went in as comments, and the check comments in the file. */
      checks: SentenceChecksExported;
      /** The changes waiting that went into a Word file as tracked changes. */
      tracked: number;
      /** The User's own edits went into the Word file as tracked changes. */
      editsTracked: boolean;
      /** The header and footer kept in a Word file though deleted from the Mind (#105). */
      kept: ("header" | "footer")[];
      /** What a Word file couldn't keep (#105), which the line lists. */
      notKept: WordExportLoss[];
      /** Figures the User corrected that the Word file still says where the Note doesn't show them. */
      leftFigures?: LeftFigures;
      /** The Documents whose entries are too thin to cite, marked so in the file. */
      needsDetails: string[];
      /** Whether History kept the Note as it was sent (#1933): false says it couldn't. */
      sentKept: boolean;
      /** The first save, which took Documents › IncarnaMind: the line says where. */
      defaulted: boolean;
      /** The Citations in the file, and the Documents they cite. */
      citations: number;
      citedDocuments: number;
      /** The footnotes in the file, the User's own included, as its writer counted them (#2193). */
      footnotes: number;
      /** Whether the note's style is Numbered, the one whose Citations the User places. */
      numbered: boolean;
      /** Where the file puts its Citations; null when nothing placed them (#1945). */
      citationPlace: CitationPlace | null;
      /** Whether a Word file marks the text IncarnaMind wrote; null for a format that can't (#1945). */
      markAiText: boolean | null;
      /** The User's own comments and replies in the Note (#328), and how many the file leaves out. */
      myComments: number;
      myCommentsLeftOut: number;
      /** A clean copy: whose changes it still shows as tracked, and the suggested changes it left out. */
      cleanCopy?: { changesBy: string[]; suggestedLeftOut: number };
      /** Comments and replies already in the original Word file, which Word exports keep (#3821). */
      fileComments: number;
      /** Comments from an earlier check the Word file was written without. */
      earlierComments?: number;
      /** Open: the choices that made this file, to change and export again (#1945). */
      changing?: ExportChanging;
    }
  /** `sourceHeld`: the file it is made from can't be read now, so another folder wouldn't help. */
  | {
      mindId: string;
      state: "failed";
      format: ExportKind;
      message: string;
      sourceHeld?: true;
    }
  /** A PDF that couldn't be laid out: nothing was saved, and the Output location is fine. */
  | { mindId: string; state: "not-laid-out"; format: ExportKind }
  /** A source pack of a Mind with no Citations: nothing to make, and nothing went wrong. */
  | { mindId: string; state: "empty"; format: ExportFormat }
  | {
      mindId: string;
      state: "not-allowed";
      format: ExportKind;
      linkedFolderId: string;
      folder: string;
    }
);

export const useExports = create<{
  result: ExportResult | null;
  dismiss(): void;
}>()((set) => ({
  result: null,
  dismiss: () => set({ result: null }),
}));

type Settle = ((next: ExportResult | null) => void) & {
  /**
   * The step before saving was cancelled: the line shows again what it showed before, so a
   * failure whose folder picker was cancelled stays, with its action (#1258).
   */
  back(): void;
};

// Null while the same Mind is still exporting, so a held ⇧⌘E makes one file; a newer export or a
// dismissal wins over a late answer.
function begin(mindId: string, kind: ExportKind, tableId?: string): Settle | null {
  const { result } = useExports.getState();
  if (result?.mindId === mindId && result.state === "saving") return null;
  useExports.setState({
    result: { mindId, state: "saving", format: kind, ...(tableId && { tableId }) },
  });
  const settle = (next: ExportResult | null) => {
    const current = useExports.getState().result;
    if (current?.mindId === mindId && current.state === "saving") {
      useExports.setState({ result: next });
    }
  };
  return Object.assign(settle, { back: () => settle(result) });
}

export async function keep(update: (preferences: ExportPreferences) => ExportPreferences) {
  await useAppStore.getState().updateSettings({
    user: { exportOptions: update(exportPreferences()) },
  });
}

/**
 * Says a choice the Saved line's Change made, in the undo line: Word files mark the text
 * IncarnaMind wrote, or leave it unmarked; Citations go in footnotes, or in a list at the end.
 * Undo puts that one choice back and Redo makes it again, each against the choices as they are
 * then, so neither takes back a format or an option the User changed since (#1945).
 */
function changed(
  which: "mark" | "leave" | "footnotes" | "list",
  undo: () => Promise<void>,
  redo: () => Promise<void>,
): void {
  useUndo.getState().push({ said: (t) => t(`export.changed.${which}`), undo, redo });
}

/**
 * Change, in the Saved line: the choices that made this file open again, under it (#1945). It
 * opens them from what the file itself says, with no work done until one is picked.
 */
/** Whether Change has a choice to open for `format`: only Word and PDF place Citations and mark AI text. */
export const canChangeExport = (format: ExportKind, mindId?: string): format is "docx" | "pdf" =>
  exportChecks.wordVariantOf(mindId) === null && (format === "docx" || format === "pdf");

export function changeExportChoices(mindId: string): void {
  const { result } = useExports.getState();
  if (result?.mindId !== mindId || result.state !== "saved") return;
  const { format } = result;
  if (!canChangeExport(format)) return;
  // The line is where the User sees the choice: a Word file always has the marking, and a
  // Numbered PDF the place of its Citations, whether or not this file placed any.
  const mark = format === "docx";
  const places =
    result.citationPlace !== null || (format === "pdf" && result.numbered)
      ? { citations: result.citations, documents: result.citedDocuments }
      : null;
  if (!mark && places === null) return;
  const comments =
    format === "docx" && (result.othersFile || exportChecks.hasCheckComments(result.checks));
  const edits = result.editsTracked;
  useExports.setState({
    result: { ...result, changing: { format, mark, places, comments, edits } },
  });
}

/** Closes Change without a choice: the Saved line as it was. */
export function cancelChange(): void {
  const { result } = useExports.getState();
  if (result?.state === "saved")
    useExports.setState({ result: { ...result, changing: undefined } });
}

/** Whether Word marks the text IncarnaMind wrote, as the choices have it when nothing is saved yet. */
const markingNow = (preferences: ExportPreferences): MarkAiTextChoice =>
  preferences.docx.markAiText ?? "mark";

/** Picks the marking in Change: keeps it, exports this file again with it, and offers Undo (#1945). */
export async function answerMarkAiText(
  mindId: string,
  format: ExportFormat,
  answer: MarkAiTextChoice,
): Promise<void> {
  const before = exportPreferences();
  if (markingNow(before) === answer) return;
  const was = before.docx.markAiText;
  await keep((now) => withMarking(now, answer));
  // A refusal is already said in a notice, and the choice stays as it was.
  if (markingNow(exportPreferences()) !== answer) return;
  await exportMind(mindId, format);
  changed(
    answer,
    () => keep((now) => withMarking(now, was)),
    () => keep((now) => withMarking(now, answer)),
  );
}

/** Picks where Citations go in Change: keeps it, exports this file again with it, and offers Undo (#1945). */
export async function answerCitationPlace(
  mindId: string,
  format: ExportFormat,
  answer: CitationPlace,
): Promise<void> {
  const before = exportPreferences();
  if ((before.citationPlace ?? DEFAULT_CITATION_PLACE) === answer) return;
  const was = before.citationPlace;
  await keep((now) => withCitationPlace(now, answer));
  if (exportPreferences().citationPlace !== answer) return;
  await exportMind(mindId, format);
  changed(
    answer,
    () => keep((now) => withCitationPlace(now, was)),
    () => keep((now) => withCitationPlace(now, answer)),
  );
}

const SOURCE_HELD: readonly MessageKey[] = [
  "error.document.fileHeld",
  "error.document.fileUnavailable",
  "error.document.fileMissing",
];

/** What a failed export says: a PDF that couldn't be laid out is tried again, anything else says why. */
function failedResult(
  mindId: string,
  format: ExportKind,
  failure: unknown,
  tableId?: string,
): ExportResult {
  const key = describeError(failure).wording?.key;
  return key === "error.pdf.notLaidOut"
    ? { mindId, state: "not-laid-out", format }
    : {
        mindId,
        state: "failed",
        format,
        ...(tableId && { tableId }),
        message: saveErrorMessage(failure, translateNow),
        ...(key && SOURCE_HELD.includes(key) && { sourceHeld: true }),
      };
}

const NO_CHECKS: SentenceChecksExported = {
  contradicted: 0,
  notFound: 0,
  unsupported: 0,
  needsRecheck: 0,
  commented: false,
  comments: 0,
};

export function savedResult(
  mindId: string,
  format: ExportKind,
  saved: SavedMindExport | SavedExport | SavedCheckRecord | SavedComparisonExport,
): ExportResult | null {
  if (saved.status === "saved") {
    return {
      mindId,
      state: "saved",
      format,
      path: saved.file.path,
      name: saved.file.name,
      withCsv: "withCsv" in saved && saved.withCsv,
      failures:
        "failures" in saved
          ? saved.failures.map(({ format, message, wording }) => ({
              format,
              reason: wording
                ? translateNow(wording.key, wording.values)
                : saveErrorMessage(message, translateNow),
            }))
          : [],
      folder: saved.file.folder,
      inDefaultFolder: saved.file.inDefaultFolder,
      at: Date.now(),
      unverified: "unverifiedCitations" in saved ? saved.unverifiedCitations : 0,
      hiddenColumns: "hiddenColumns" in saved ? saved.hiddenColumns : 0,
      ...(saved.unnamedSources && { unnamedSources: saved.unnamedSources }),
      ...("commentsTell" in saved && { commentsTell: saved.commentsTell }),
      othersFile: "othersFile" in saved && saved.othersFile,
      changedFile: ("changedFile" in saved && saved.changedFile) || null,
      checks: "sentenceChecks" in saved ? saved.sentenceChecks : NO_CHECKS,
      tracked: "trackedChanges" in saved ? saved.trackedChanges : 0,
      editsTracked: "word" in saved && saved.word?.editsTracked === true,
      kept: "word" in saved ? (saved.word?.keptFurniture ?? []) : [],
      notKept: "word" in saved ? (saved.word?.notKept ?? []) : [],
      ...("word" in saved && saved.word?.leftFigures && { leftFigures: saved.word.leftFigures }),
      needsDetails: "needsDetails" in saved ? saved.needsDetails : [],
      sentKept: "sentKept" in saved ? saved.sentKept : true,
      defaulted: saved.file.defaulted,
      citations: "citations" in saved ? saved.citations : 0,
      citedDocuments: "citedDocuments" in saved ? saved.citedDocuments : 0,
      footnotes: "footnotes" in saved ? saved.footnotes : 0,
      numbered: "numbered" in saved ? saved.numbered : false,
      citationPlace: "citationPlace" in saved ? saved.citationPlace : null,
      markAiText: "markAiText" in saved ? saved.markAiText : null,
      myComments: "myComments" in saved ? saved.myComments : 0,
      myCommentsLeftOut: "myCommentsLeftOut" in saved ? saved.myCommentsLeftOut : 0,
      ...("cleanCopy" in saved && { cleanCopy: saved.cleanCopy }),
      fileComments: "fileComments" in saved ? saved.fileComments : 0,
      ...("earlierCheckComments" in saved && { earlierComments: saved.earlierCheckComments }),
    };
  }
  if (saved.status === "not-allowed") {
    return {
      mindId,
      state: "not-allowed",
      format,
      linkedFolderId: saved.linkedFolderId,
      folder: folderName(saved.linkedFolderPath),
    };
  }
  // The User didn't choose where new files go: nothing was saved, and nothing went wrong.
  return null;
}

/**
 * Exports a Mind into the Output location (the first save asks where that is), in `format` or
 * the last one, which it becomes; the result line says how it went. `first` fixes what stopped
 * the last try (another Output location, allowing a Linked folder), unless it returns false.
 * It asks nothing first (#1945): Word marks the text IncarnaMind wrote and Citations are
 * footnotes until the User changes either, in Export options or in the Saved line's Change.
 */
export async function exportMind(
  mindId: string,
  format?: ExportFormat,
  first?: () => Promise<boolean>,
  variant: exportChecks.WordVariant | null = null,
): Promise<void> {
  const preferences = exportPreferences();
  const chosen = format ?? preferences.format;
  const options = exportChecks.exportOptionsFor(mindId, chosen, preferences, variant);
  const settle = begin(mindId, chosen);
  if (settle) exportChecks.markWordVariant(mindId, variant);
  if (exportChecks.savesExportFormat(mindId, chosen, preferences.format, variant)) {
    void useAppStore
      .getState()
      .updateSettings({ user: { exportOptions: { ...preferences, format: chosen } } });
  }
  if (!settle) return;
  try {
    if (chosen === "source-pack") {
      const { citations } = await core.previewMindExport(mindId, { format: chosen });
      if (citations === 0) {
        settle({ mindId, state: "empty", format: chosen });
        return;
      }
    }
    if (first && !(await first())) {
      settle.back();
      return;
    }
    const saved = await core.saveMindExport(mindId, options);
    settle(savedResult(mindId, chosen, saved));
    const store = useAppStore.getState();
    if (saved.status === "saved" && ownMindsOf(store).some((mind) => mind.id === mindId)) {
      store.updateGettingStarted({ exported: true });
    }
  } catch (failure) {
    settle(failedResult(mindId, chosen, failure));
  }
}

export async function exportCheckRecord(
  mindId: string,
  first?: () => Promise<boolean>,
): Promise<void> {
  const settle = begin(mindId, "check-record");
  if (!settle) return;
  try {
    if (first && !(await first())) {
      settle.back();
      return;
    }
    settle(savedResult(mindId, "check-record", await core.saveCheckRecord(mindId)));
  } catch (failure) {
    settle(failedResult(mindId, "check-record", failure));
  }
}

/**
 * Saves a comparison table as an Excel workbook (#132) into the Output location, as an export
 * does; the result line says how it went.
 */
export async function exportComparison(
  mindId: string,
  tableId: string,
  first?: () => Promise<boolean>,
): Promise<void> {
  const settle = begin(mindId, COMPARISON_EXCEL, tableId);
  if (!settle) return;
  try {
    if (first && !(await first())) {
      settle.back();
      return;
    }
    const saved = savedResult(
      mindId,
      COMPARISON_EXCEL,
      await core.saveComparisonExport({ mindId, tableId }),
    );
    settle(saved && { ...saved, tableId });
  } catch (failure) {
    settle(failedResult(mindId, COMPARISON_EXCEL, failure, tableId));
  }
}

/**
 * Saves a comparison table as CSV (#1839) beside Export to Excel, the rows `documentIds` names
 * when a filter hides some; the result line says how it went.
 */
export async function exportComparisonCsv(
  mindId: string,
  tableId: string,
  documentIds?: readonly string[],
  first?: () => Promise<boolean>,
): Promise<void> {
  const settle = begin(mindId, COMPARISON_CSV, tableId);
  if (!settle) return;
  try {
    if (first && !(await first())) {
      settle.back();
      return;
    }
    const saved = savedResult(
      mindId,
      COMPARISON_CSV,
      await core.saveComparisonCsvExport({
        mindId,
        tableId,
        ...(documentIds && { documentIds }),
      }),
    );
    settle(saved && { ...saved, tableId });
  } catch (failure) {
    settle(failedResult(mindId, COMPARISON_CSV, failure, tableId));
  }
}

export async function exportFigureSchedule(
  mindId: string,
  first?: () => Promise<boolean>,
): Promise<void> {
  const settle = begin(mindId, FIGURE_SCHEDULE_EXCEL);
  if (!settle) return;
  try {
    if (first && !(await first())) {
      settle.back();
      return;
    }
    settle(savedResult(mindId, FIGURE_SCHEDULE_EXCEL, await core.saveFigureScheduleExport(mindId)));
  } catch (error) {
    settle(failedResult(mindId, FIGURE_SCHEDULE_EXCEL, error));
  }
}

export function exportAgain(
  result: Pick<ExportResult, "mindId" | "format" | "tableId">,
  first: () => Promise<boolean>,
): Promise<void> {
  const { mindId, format: kind } = result;
  // A CSV exported again keeps every row: the filter it followed may be gone.
  if (kind === COMPARISON_CSV)
    return exportComparisonCsv(mindId, result.tableId ?? "", undefined, first);
  if (kind === COMPARISON_EXCEL) return exportComparison(mindId, result.tableId ?? "", first);
  if (kind === FIGURE_SCHEDULE_EXCEL) return exportFigureSchedule(mindId, first);
  if (!isCheckRecord(kind))
    return exportMind(mindId, kind, first, exportChecks.wordVariantOf(mindId));
  return exportCheckRecord(mindId, first);
}

/**
 * Adds the first entry of the Mind's References too thin to cite, as the result line's Add
 * details does: scrolled to the middle, its "Needs details" clicked, which opens its "Cite as"
 * at the first gap.
 */
export function revealNeedsDetails(mindId: string): boolean {
  const needs = document.querySelector<HTMLElement>(
    `article[data-mind-id="${CSS.escape(mindId)}"] [data-testid="reference-entry"][data-needs-details] [data-testid="reference-needs-details"]`,
  );
  if (!needs) return false;
  needs.scrollIntoView({ block: "center" });
  needs.click();
  return true;
}

/**
 * Shows the first Citation of the Mind whose quote wasn't found, as the result line's Show does:
 * scrolled to the middle and focused, so its card opens and the focus ring marks it.
 */
export function revealUnverified(mindId: string): boolean {
  const citation = document.querySelector<HTMLElement>(
    `article[data-mind-id="${CSS.escape(mindId)}"] [data-testid="citation"]:not([data-check="found"])`,
  );
  if (!citation) return false;
  citation.scrollIntoView({ block: "center" });
  const chip = citation.querySelector<HTMLElement>('[data-testid="citation-chip"]') ?? citation;
  chip.focus();
  return true;
}
