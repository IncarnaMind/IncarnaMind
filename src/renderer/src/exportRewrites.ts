import type { ExportMindOptions, ExportPreferences } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import { core, files } from "./core";
import { describeError } from "./errors";
import * as exportChecks from "./exportChecks";
import { type ExportResult, exportPreferences, keep, savedResult, useExports } from "./exports";
import { useAppStore } from "./store";
import { UndoRefused, useUndo } from "./undo";

const withCheckComments = (now: ExportPreferences, on: boolean): ExportPreferences => ({
  ...now,
  docx: { ...now.docx, commentFailedChecks: on },
});

/** A refusal Undo can try again once the file is back or free; any other never can (#110). */
const RETRIED_UNDO: readonly MessageKey[] = [
  "error.export.rewrite.gone",
  "error.export.rewrite.locked",
];

/**
 * Picks in Change whether this Word file gets check comments (#110): the same file is written
 * again, so no second copy sits beside it that could be sent instead. The choice is the Note's
 * alone for someone else's file, and kept for the next export otherwise, as Change's others are.
 * Undo puts both the choice and the file back, by the step the core gave this Change, and Redo
 * writes it again as a new one.
 */
export async function answerCheckComments(mindId: string, answer: boolean): Promise<void> {
  const { result } = useExports.getState();
  if (result?.mindId !== mindId || result.state !== "saved" || result.format !== "docx") return;
  if (result.checks.commented === answer) return;
  const previous: ExportResult = { ...result, changing: undefined };
  const { othersFile } = result;
  const was = exportPreferences().docx.commentFailedChecks;
  const keepOwn = async (on: boolean) => {
    if (!othersFile) await keep((now) => withCheckComments(now, on));
  };
  // The choice is kept once the file holds it; a file the User changed gets one beside it.
  const write = async () => {
    const opts = exportChecks.wordOptionsFor(mindId, exportPreferences());
    const saved = othersFile
      ? await core.rewriteMindExport(mindId, opts, result.path, answer)
      : await core.rewriteMindExport(mindId, { ...opts, commentFailedChecks: answer }, result.path);
    useExports.setState({ result: savedResult(mindId, "docx", saved) });
    if (saved.status !== "saved") return null;
    await keepOwn(answer);
    return saved;
  };
  try {
    const first = await write();
    if (!first) return;
    let written = first;
    useUndo.getState().push({
      said: (t) =>
        exportChecks.rewrittenLine(
          t,
          answer,
          written.sentenceChecks.comments,
          written.file.name,
          written.changedFile ?? null,
        ),
      ...(first.changedFile && {
        also: {
          label: (t) => t("export.open"),
          testId: "undo-open-copy",
          run: () =>
            void files.openSavedFile(written.file.path).catch((error: unknown) => {
              useAppStore.getState().reportError(error);
            }),
        },
      }),
      undo: async () => {
        try {
          await core.restoreMindExport(written.file.path, written.step);
        } catch (error) {
          const { wording } = describeError(error);
          if (!wording || !RETRIED_UNDO.includes(wording.key)) throw error;
          throw new UndoRefused((t) => t(wording.key, wording.values), {
            label: (t) => t("undo.tryAgain"),
            run: async () => undefined,
          });
        }
        await keepOwn(was);
        if (useExports.getState().result?.mindId === mindId) {
          useExports.setState({ result: { ...previous, at: Date.now() } });
        }
      },
      redo: async () => {
        written = (await write()) ?? written;
      },
    });
  } catch (failure) {
    useAppStore.getState().reportError(failure);
  }
}

/**
 * "Include them" in the Saved line (#328): someone else's file, written again with the User's
 * own comments and replies, under Undo. The export option stays as it was for the next export.
 */
export async function includeMyComments(mindId: string): Promise<void> {
  const { result } = useExports.getState();
  if (result?.mindId !== mindId || result.state !== "saved" || result.format !== "docx") return;
  if (result.myCommentsShown || result.myComments === 0) return;
  const previous: ExportResult = { ...result, changing: undefined };
  const base = exportChecks.wordOptionsFor(mindId, exportPreferences());
  const options: ExportMindOptions = { ...base, includeMyComments: true };
  const write = async () => {
    const saved = await core.rewriteMindExport(mindId, options, result.path);
    useExports.setState({ result: savedResult(mindId, "docx", saved) });
    return saved.status === "saved" ? saved : null;
  };
  try {
    const first = await write();
    if (!first) return;
    let written = first;
    useUndo.getState().push({
      said: (t) =>
        t(written.myComments === 1 ? "undo.includedMyComments.one" : "undo.includedMyComments", {
          count: written.myComments,
        }),
      undo: async () => {
        await core.restoreMindExport(written.file.path, written.step);
        if (useExports.getState().result?.mindId === mindId) {
          useExports.setState({ result: { ...previous, at: Date.now() } });
        }
      },
      redo: async () => {
        written = (await write()) ?? written;
      },
    });
  } catch (failure) {
    useAppStore.getState().reportError(failure);
  }
}
