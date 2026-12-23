import type { ExportPreferences, RewrittenMindExport } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import type { Translate } from "../../shared/locations";
import { core, files } from "./core";
import { describeError } from "./errors";
import * as exportChecks from "./exportChecks";
import { type ExportResult, exportPreferences, keep, savedResult, useExports } from "./exports";
import { useAppStore } from "./store";
import { UndoRefused, useUndo } from "./undo";

type Rewritten = Extract<RewrittenMindExport, { status: "saved" }>;
type SavedResult = Extract<ExportResult, { state: "saved" }>;

/** A refusal Undo can try again once the file is back or free; any other never can (#110). */
const RETRIED_UNDO: readonly MessageKey[] = [
  "error.export.rewrite.gone",
  "error.export.rewrite.locked",
];

/** The Word file under the Saved line of this Note, or null. */
function savedWord(mindId: string): SavedResult | null {
  const { result } = useExports.getState();
  return result?.mindId === mindId && result.state === "saved" && result.format === "docx"
    ? result
    : null;
}

/**
 * Writes the Word file under the Saved line again with one choice changed, so no second copy sits
 * beside it that could be sent instead (#110). `chose` keeps the choice, once the file holds it; a
 * file the User changed since gets one beside it. Undo puts both the file and the choice back, by
 * the step the core gave this Change, and Redo writes it again as a new one.
 */
async function rewrite(
  previous: SavedResult,
  {
    write: rewritten,
    chose = async () => undefined,
    unchose = async () => undefined,
    said,
  }: {
    write(): Promise<RewrittenMindExport>;
    chose?(): Promise<void>;
    unchose?(): Promise<void>;
    said(t: Translate, written: Rewritten): string;
  },
): Promise<void> {
  const { mindId } = previous;
  const write = async () => {
    const saved = await rewritten();
    useExports.setState({ result: savedResult(mindId, "docx", saved) });
    if (saved.status !== "saved") return null;
    await chose();
    return saved;
  };
  try {
    const first = await write();
    if (!first) return;
    let written = first;
    useUndo.getState().push({
      said: (t) => said(t, written),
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
        await unchose();
        if (useExports.getState().result?.mindId === mindId) {
          useExports.setState({ result: { ...previous, changing: undefined, at: Date.now() } });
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

const optionsNow = (mindId: string) => exportChecks.wordOptionsFor(mindId, exportPreferences());

/** One Word switch kept for the next exports, and put back as it was. */
function wordSwitch(name: "commentFailedChecks" | "trackChanges", on: boolean) {
  const was = exportPreferences().docx[name];
  const set = (value: boolean) =>
    keep((now: ExportPreferences) => ({ ...now, docx: { ...now.docx, [name]: value } }));
  return { chose: () => set(on), unchose: () => set(was) };
}

/**
 * Picks in Change whether this Word file gets check comments (#110). The choice is the Note's
 * alone for someone else's file, and kept for the next export otherwise, as Change's others are.
 */
export async function answerCheckComments(mindId: string, answer: boolean): Promise<void> {
  const result = savedWord(mindId);
  if (!result || result.checks.commented === answer) return;
  const { othersFile, path } = result;
  await rewrite(result, {
    write: () =>
      othersFile
        ? core.rewriteMindExport(mindId, optionsNow(mindId), path, answer)
        : core.rewriteMindExport(
            mindId,
            { ...optionsNow(mindId), commentFailedChecks: answer },
            path,
          ),
    ...(!othersFile && wordSwitch("commentFailedChecks", answer)),
    said: (t, written) =>
      exportChecks.rewrittenLine(
        t,
        answer,
        written.sentenceChecks.comments,
        written.file.name,
        written.changedFile ?? null,
      ),
  });
}

/** Picks in Change whether this Word file shows the User's edits as tracked changes, kept for the next. */
export async function answerTrackEdits(mindId: string, answer: boolean): Promise<void> {
  const result = savedWord(mindId);
  if (!result || result.editsTracked === answer) return;
  await rewrite(result, {
    write: () =>
      core.rewriteMindExport(mindId, { ...optionsNow(mindId), trackChanges: answer }, result.path),
    ...wordSwitch("trackChanges", answer),
    said: (t, written) =>
      t(answer ? "export.rewritten.tracked" : "export.rewritten.untracked", {
        name: written.file.name,
      }),
  });
}

/**
 * "Include them" in the Saved line (#328): the file written again with the User's own comments,
 * under Undo. The core keeps it for their own Note; someone else's file asks again next time.
 */
export async function includeMyComments(mindId: string): Promise<void> {
  const result = savedWord(mindId);
  if (!result || result.myCommentsLeftOut === 0) return;
  const count = result.myCommentsLeftOut;
  await rewrite(result, {
    write: () =>
      core.rewriteMindExport(
        mindId,
        { ...optionsNow(mindId), includeMyComments: true },
        result.path,
      ),
    said: (t) =>
      t(count === 1 ? "undo.includedMyComments.one" : "undo.includedMyComments", { count }),
  });
}

/** Writes a checked file's comments again with nothing of the User's Documents in them (#110). */
export async function saveWithoutSources(mindId: string): Promise<void> {
  const result = savedWord(mindId);
  if (!result?.checks.tells) return;
  await rewrite(result, {
    write: () =>
      core.rewriteMindExport(mindId, { ...optionsNow(mindId), withoutSources: true }, result.path),
    said: (t, { file: { name }, changedFile }) =>
      changedFile
        ? t("export.rewritten.withoutSources.copy", { name, changed: changedFile })
        : t("export.rewritten.withoutSources", { name }),
  });
}
