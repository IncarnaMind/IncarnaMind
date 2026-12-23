import { dirname } from "node:path";
import { exportCheckCommentsOf } from "../answers/checks/fileCheckTargets";
import { InvalidInputError } from "../errors";
import type { NoteChoice } from "../exports/ledger";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

/** An export written again with a choice changed (#110, #328), its Undo, and the Note's own choices. */
export function apiExportRewrites(
  ctx: Stage36,
): Pick<Core, "rewriteMindExport" | "restoreMindExport" | "setCheckComments" | "setMyComments"> {
  const {
    checkTargets,
    content,
    exportLedger,
    keepSent,
    mindExports,
    saveExportFiles,
    setNoteChoice,
    verificationOfNote,
    writableMind,
  } = ctx;
  return {
    rewriteMindExport: (mindId, options, path, checkComments) =>
      exportLedger.inTurn(path, async () => {
        const known = exportLedger.known(path, mindId, options?.format);
        if (checkComments !== undefined && typeof checkComments !== "boolean") {
          throw new InvalidInputError({ key: "error.export.checkComments" });
        }
        const verification = checkComments === undefined ? null : verificationOfNote(known.mindId);
        if (checkComments !== undefined && verification === null) {
          throw new InvalidInputError({ key: "error.verify.notVerifying" });
        }
        const read = checkTargets.noteStateOf(known.mindId, content.storedState);
        const {
          fileName: _name,
          fromWord: _,
          theirChanges: _waiting,
          data,
          word,
          files,
          unnamedDocuments: _walled,
          ...counts
        } = await mindExports.export(
          known.mindId,
          options,
          checkComments ?? exportCheckCommentsOf(options),
        );
        // The pictures first: a rewrite replaces the file in place, so one that fails leaves the
        // file as it was, with the pictures it links, rather than a new file whose links go nowhere.
        await saveExportFiles(files, dirname(known.path), known.mindId);
        const mine =
          counts.fromSomeoneElse || options.cleanCopy ? undefined : options.includeMyComments;
        const choice: NoteChoice | null =
          checkComments !== undefined
            ? { of: "check", on: checkComments }
            : mine !== undefined
              ? { of: "mine", on: mine }
              : null;
        const was =
          choice?.of === "check" ? verification?.comments === true : counts.myCommentsIncluded;
        const { file, step, changedFile } = await exportLedger.rewrite(
          known,
          data,
          // One that changes nothing has nothing to give back: a later choice stays on Undo.
          choice && choice.on !== was ? { ...choice, on: was } : null,
        );
        // Only once the file holds them, so the choice never says what the file doesn't.
        if (choice) setNoteChoice(known.mindId, choice);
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
        const { mindId, choice } = await exportLedger.restore(path, step);
        if (choice) setNoteChoice(mindId, choice);
      }),
    setCheckComments: async (mindId, on) => {
      const mind = writableMind(mindId);
      if (typeof on !== "boolean")
        throw new InvalidInputError({ key: "error.export.checkComments" });
      setNoteChoice(mind.id, { of: "check", on });
    },
    setMyComments: async (mindId, on) => {
      const mind = writableMind(mindId);
      if (typeof on !== "boolean") {
        throw new InvalidInputError({
          key: "error.export.choice",
          values: { name: "includeMyComments" },
        });
      }
      setNoteChoice(mind.id, { of: "mine", on });
    },
  };
}
