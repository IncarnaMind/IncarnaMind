import { dirname } from "node:path";
import { deflateRawSync } from "node:zlib";
import { optionsFor } from "../../shared/exportOptions";
import { translate } from "../../shared/i18n";
import { exportCheckCommentsOf } from "../answers/checks/fileCheckTargets";
import type { CheckRecordFailure, CheckRecordFormat, SavedFile } from "../api";
import { formatScheduleModel } from "../chatModelNames";
import { fileCorrections } from "../checkRecord/corrections";
import { createWallGate } from "../checkRecord/wallGate";
import { InvalidInputError, isRecord, TranslatableError } from "../errors";
import { figureScheduleBook } from "../exports/figureScheduleBook";
import { ownFileOf } from "../exports/ledger";
import { isPictureFile } from "../exports/markdown";
import { setTextOnlyDocuments } from "../exports/sharedPictures";
import { writeXlsx } from "../exports/xlsx";
import { freeFileName, safeFileName } from "../fileNames";
import { fingerprintOf } from "../outputFiles";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiExports(
  ctx: Stage36,
): Pick<
  Core,
  | "previewMindExport"
  | "previewSharePage"
  | "setSharePageTextOnly"
  | "printMind"
  | "exportMind"
  | "rewriteMindExport"
  | "restoreMindExport"
  | "setCheckComments"
  | "saveMindExport"
  | "saveCheckRecord"
  | "fileCorrections"
  | "saveFigureScheduleExport"
  | "saveComparisonExport"
  | "saveComparisonCsvExport"
  | "saveSkillExport"
> {
  const {
    chat,
    checkRecord,
    checkTargets,
    comparisonExport,
    content,
    documents,
    exportLedger,
    folderOfNote,
    hasWallOutside,
    keepSent,
    mayRecheckIn,
    mindExports,
    now,
    outputs,
    readFigureSchedule,
    recordExport,
    recordOwnFile,
    rememberExportChoices,
    saveExport,
    saveExportFiles,
    setNoteComments,
    settings,
    skills,
    verificationOfNote,
    walledFolderName,
    writableMind,
  } = ctx;
  return {
    previewMindExport: async (mindId, options, folder) => {
      // The same saved choices the export itself uses: a plan the card shows must be the plan it writes.
      const effective = {
        ...optionsFor(options.format, settings.get().user.exportOptions),
        ...options,
      };
      const preview = mindExports.preview(mindId, effective);
      if (!folder) return preview;
      // The ask names the files as this folder will take them: the next free name where one is taken.
      const taken = new Set<string>();
      const free = async (name: string) => {
        const chosen = await freeFileName(folder, name, taken);
        taken.add(chosen);
        return chosen;
      };
      const fileName = await free(preview.fileName);
      const pictures: string[] = [];
      for (const name of preview.pictures) {
        // A picture the folder already holds is linked, not written (#1937).
        if (await outputs.holdsMatching(folder, name, (bytes) => isPictureFile(name, bytes)))
          continue;
        pictures.push(await free(name));
      }
      return { ...preview, fileName, pictures };
    },
    previewSharePage: (mindId, options) => mindExports.previewSharePage(mindId, options),
    setSharePageTextOnly: async (mindId, documentIds) => {
      if (!Array.isArray(documentIds) || documentIds.some((each) => typeof each !== "string")) {
        throw new InvalidInputError({ key: "error.export.textOnly" });
      }
      const mind = writableMind(mindId);
      content.editSettings(mind.id, (mindSettings) =>
        setTextOnlyDocuments(mindSettings, documentIds),
      );
    },
    printMind: async (mindId) =>
      mindExports.print(mindId, optionsFor("pdf", settings.get().user.exportOptions)),
    exportMind: async (mindId, options) => {
      const exported = await mindExports.export(mindId, options, exportCheckCommentsOf(options));
      // The host saves these bytes as a file: IncarnaMind's, wherever it goes. Noting so is
      // never needed for the file itself: a copy saved while storage refuses every write (#1119)
      // still goes out.
      try {
        recordOwnFile(exported.data, ownFileOf(options), folderOfNote(mindId));
        recordExport(options);
      } catch (error) {
        console.error("export: the file couldn't be noted as IncarnaMind's", error);
      }
      return exported;
    },
    rewriteMindExport: (mindId, options, path, checkComments) =>
      exportLedger.inTurn(path, async () => {
        const known = exportLedger.known(path, mindId, options?.format);
        if (checkComments !== undefined && typeof checkComments !== "boolean") {
          throw new InvalidInputError({ key: "error.export.checkComments" });
        }
        const verification = verificationOfNote(known.mindId);
        if (checkComments !== undefined && verification === null) {
          throw new InvalidInputError({ key: "error.verify.notVerifying" });
        }
        const choiceBefore = checkComments === undefined ? null : verification?.comments === true;
        const read = content.storedState(known.mindId);
        const {
          fileName: _name,
          fromWord: _,
          theirChanges: _waiting,
          data,
          word,
          files,
          ...counts
        } = await mindExports.export(known.mindId, options, checkComments);
        // The pictures first: a rewrite replaces the file in place, so one that fails leaves the
        // file as it was, with the pictures it links, rather than a new file whose links go nowhere.
        await saveExportFiles(files, dirname(known.path), known.mindId);
        const { file, step, changedFile } = await exportLedger.rewrite(known, data, choiceBefore);
        // Only once the file holds them, so the choice never says what the file doesn't.
        if (checkComments !== undefined) setNoteComments(known.mindId, checkComments);
        const sentKept = read === null || keepSent(known.mindId, options, file.name, read);
        return {
          status: "saved",
          file,
          step,
          ...counts,
          word,
          sentKept,
          ...(changedFile !== undefined && { changedFile }),
        };
      }),
    restoreMindExport: (path, step) =>
      exportLedger.inTurn(path, async () => {
        const { mindId, comments } = await exportLedger.restore(path, step);
        if (comments !== null) setNoteComments(mindId, comments);
      }),
    setCheckComments: async (mindId, on) => {
      const mind = writableMind(mindId);
      if (typeof on !== "boolean")
        throw new InvalidInputError({ key: "error.export.checkComments" });
      setNoteComments(mind.id, on);
    },
    saveMindExport: async (mindId, options) => {
      // The export reads the Note before its first await, so this is the text the file holds,
      // whatever the User writes while it is made.
      const read = checkTargets.noteStateOf(mindId, content.storedState);
      const {
        fileName,
        fromWord: _,
        theirChanges: _waiting,
        data,
        word,
        files,
        ...counts
      } = await mindExports.export(mindId, options, exportCheckCommentsOf(options));
      const saved = await saveExport(
        fileName,
        data,
        typeof mindId === "string" ? mindId : null,
        () => recordExport(options),
        ownFileOf(options),
      );
      if (saved.status !== "saved") return saved;
      try {
        await saveExportFiles(files, saved.file.folder, typeof mindId === "string" ? mindId : null);
      } catch (error) {
        // A file that would link pictures none can see is taken back: the export didn't happen.
        await outputs.remove(saved.file.path, fingerprintOf(data)).catch(() => undefined);
        throw error;
      }
      exportLedger.saved({ mindId, path: saved.file.path, format: options.format }, data);
      const sentKept = read === null || keepSent(mindId, options, saved.file.name, read);
      await rememberExportChoices(
        counts,
        null,
        // A checked file's own export doesn't name the marking, which isn't a choice to leave it out.
        options.format === "docx" ? (options.markAiText ?? null) : null,
      );
      return { ...saved, ...counts, word, sentKept };
    },
    fileCorrections: (targetId) =>
      fileCorrections(
        {
          build: checkRecord.build,
          read: checkTargets.peek,
          kindOf: (id) => checkTargets.documentOf(id)?.kind,
        },
        targetId,
      ),
    saveCheckRecord: async (mindId) => {
      const saved: { format: CheckRecordFormat; file: SavedFile }[] = [];
      const failures: CheckRecordFailure[] = [];
      let firstError: unknown;
      for (const { format, make } of await checkRecord.files(mindId)) {
        try {
          const { fileName, data } = await make();
          const result = await saveExport(fileName, data, mindId);
          if (result.status !== "saved") return result;
          saved.push({ format, file: result.file });
        } catch (error) {
          firstError ??= error;
          failures.push({
            format,
            message: error instanceof Error ? error.message : String(error),
            wording: error instanceof TranslatableError ? error.wording : null,
          });
        }
      }
      const [first] = saved;
      if (!first) throw firstError;
      return {
        status: "saved",
        file: first.file,
        withCsv: first.format === "pdf" && saved.some((each) => each.format === "csv"),
        failures,
      };
    },
    saveFigureScheduleExport: async (mindId) => {
      const schedule = readFigureSchedule(mindId);
      if (schedule.progress) throw new InvalidInputError({ key: "error.figure.checking" });
      const providers = await chat.list();
      const liveDocs = documents.names();
      const book = figureScheduleBook(schedule, {
        language: settings.get().language,
        documents: liveDocs,
        modelName: (model) => formatScheduleModel(providers, model, settings.get().language),
        gate: createWallGate({
          documents: liveDocs,
          keptInside: (documentId) =>
            mayRecheckIn(mindId, documentId) ? null : (walledFolderName(documentId) ?? ""),
          hasWall: hasWallOutside(mindId),
        }),
      });
      const bytes = writeXlsx(book, deflateRawSync, { author: "IncarnaMind", created: now() });
      const name = translate(settings.get().language, "figures.exportName", {
        name: schedule.name,
      });
      return saveExport(`${safeFileName(name, "Note")}.xlsx`, bytes, mindId);
    },
    saveComparisonExport: async (input) => {
      const ref: Record<string, unknown> = isRecord(input) ? input : {};
      const { fileName, data, unverifiedCitations, hiddenColumns } = comparisonExport.workbook(
        ref.mindId,
        ref.tableId,
      );
      const saved = await saveExport(
        fileName,
        data,
        typeof ref.mindId === "string" ? ref.mindId : null,
      );
      return saved.status === "saved" ? { ...saved, unverifiedCitations, hiddenColumns } : saved;
    },
    saveComparisonCsvExport: async (input) => {
      const ref: Record<string, unknown> = isRecord(input) ? input : {};
      const { fileName, data, unverifiedCitations, hiddenColumns } = comparisonExport.csv(
        ref.mindId,
        ref.tableId,
        ref.documentIds,
      );
      const saved = await saveExport(
        fileName,
        data,
        typeof ref.mindId === "string" ? ref.mindId : null,
      );
      return saved.status === "saved" ? { ...saved, unverifiedCitations, hiddenColumns } : saved;
    },
    saveSkillExport: async (skillId) => {
      const { fileName, data } = await skills.exportZip(skillId);
      return saveExport(fileName, data, null);
    },
  };
}
