import { mkdir, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { optionsFor } from "../../shared/exportOptions";
import { translate } from "../../shared/i18n";
import { exportCheckCommentsOf } from "../answers/checks/fileCheckTargets";
import type {
  ExportMindOptions,
  NoteNotExported,
  NotesExportRequest,
  SavedExport,
  SavedFile,
  SavedNotesExport,
} from "../api";
import { InvalidInputError, isRecord, TranslatableError } from "../errors";
import { ownFileOf } from "../exports/ledger";
import { noteFolders } from "../exports/noteFolders";
import { createNotesTold } from "../exports/notesTold";
import { fingerprintOf } from "../outputFiles";
import { notSaved } from "./setupDecisions";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

/** Writes one Note's file with `save`, its pictures beside it, and keeps the Note as it was sent. */
export function createNoteFile(ctx: Stage36) {
  const { checkTargets, content, keepSent, mindExports, outputs, saveExportFiles } = ctx;
  return async (
    mindId: string,
    options: ExportMindOptions,
    save: (name: string, data: Uint8Array) => Promise<SavedExport>,
  ) => {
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
      unnamedDocuments,
      ...counts
    } = await mindExports.export(mindId, options, exportCheckCommentsOf(options));
    const saved = await save(fileName, data);
    if (saved.status !== "saved") return saved;
    try {
      await saveExportFiles(files, saved.file.folder, typeof mindId === "string" ? mindId : null);
    } catch (error) {
      // A file that would link pictures none can see is taken back: the export didn't happen.
      await outputs.remove(saved.file.path, fingerprintOf(data)).catch(() => undefined);
      throw error;
    }
    const sentKept = read === null || keepSent(mindId, options, saved.file.name, read);
    return {
      status: "written" as const,
      saved,
      data,
      counts,
      word,
      sentKept,
      commentsTell: counts.commentsTell,
      unnamedDocuments,
    };
  };
}

/** Several Notes exported together, one file for each, in a new folder (#5078). */
export function apiNoteExports(
  ctx: Stage36,
): Pick<Core, "exportNotes" | "stopNotesExport" | "notesExportFolderName"> {
  const { events, folderOfNote, library, now, outputs, recordExport, settings } = ctx;
  const writeNote = createNoteFile(ctx);
  const running = new Map<string, { stopped: boolean }>();

  const folderNameOf = (folderId: string | null): string => {
    const folder = library.snapshot().groups.find((each) => each.id === folderId);
    if (folder) return folder.name;
    const day = new Date(now());
    const two = (part: number) => String(part).padStart(2, "0");
    return translate(settings.get().language, "export.notes.folderName", {
      date: `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`,
    });
  };

  return {
    notesExportFolderName: (folderId) => outputs.folderNameFor(folderNameOf(folderId)),
    stopNotesExport: async (exportId) => {
      const state = running.get(exportId);
      if (state) state.stopped = true;
    },
    exportNotes: async (request): Promise<SavedNotesExport> => {
      const { exportId, format, folderId, mindIds } = parsed(request);
      const state = { stopped: false };
      running.set(exportId, state);
      try {
        const options = optionsFor(format, settings.get().user.exportOptions);
        const foldersOf = noteFolders(library.snapshot().groups, folderId);
        let root: SavedFile;
        try {
          root = await outputs.makeFolder(folderNameOf(folderId));
        } catch (error) {
          return notSaved(error);
        }
        const made = new Set<string>();
        const failures: NoteNotExported[] = [];
        const told = createNotesTold();
        let written = 0;
        for (const [at, mindId] of mindIds.entries()) {
          if (state.stopped) break;
          try {
            const from = folderOfNote(mindId);
            const names = foldersOf(from);
            const folder = join(root.path, ...names);
            await mkdir(folder, { recursive: true });
            for (let depth = names.length; depth > 0; depth--) {
              made.add(join(root.path, ...names.slice(0, depth)));
            }
            const note = await writeNote(mindId, options, async (name, data) => ({
              status: "saved",
              file: await outputs.save({
                name,
                data,
                ownFile: ownFileOf(options),
                fromFolder: from,
                folder,
                approved: true,
              }),
            }));
            written++;
            if (note.status === "written") {
              told.add(note, [...names, note.saved.file.name]);
            }
            recordExport(options);
          } catch (error) {
            console.error(`export: Mind ${mindId} couldn't be written with the others`, error);
            failures.push({
              mindId,
              message: error instanceof Error ? error.message : String(error),
              wording: error instanceof TranslatableError ? error.wording : null,
            });
          }
          events.emit("notesExport.progress", { exportId, done: at + 1, total: mindIds.length });
        }
        // Folders whose Notes all failed; one that holds something isn't removed.
        for (const folder of [...made].sort((a, b) => b.length - a.length)) {
          await rmdir(folder).catch(() => undefined);
        }
        if (written === 0) await rmdir(root.path).catch(() => undefined);
        const { stopped } = state;
        return { status: "saved", file: root, written, failures, stopped, ...told.result() };
      } finally {
        running.delete(exportId);
      }
    },
  };
}

function parsed(request: unknown): NotesExportRequest {
  const input = isRecord(request) ? request : {};
  const { exportId, format, folderId, mindIds } = input;
  if (
    typeof exportId !== "string" ||
    (format !== "docx" && format !== "markdown") ||
    (folderId !== null && typeof folderId !== "string") ||
    !Array.isArray(mindIds) ||
    !mindIds.every((each): each is string => typeof each === "string")
  ) {
    throw new InvalidInputError({ key: "error.export.notes" });
  }
  return { exportId, format, folderId, mindIds: [...new Set(mindIds)] };
}
