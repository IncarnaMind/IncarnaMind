import {
  type FormEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { SavedNotesExport } from "../../../core/api";
import type { MessageKey } from "../../../shared/i18n";
import { mindName } from "../../../shared/naming";
import { core, files } from "../core";
import { saveErrorMessage } from "../errors";
import { leftInFilesLine, unnamedSourcesPart } from "../exportChecks";
import { showFileLabelKey } from "../fileInfo";
import { useLanguage, useT } from "../i18n";
import { folderName, formatCount } from "../linkedFolders";
import { useNotesExport } from "../notesExport";
import { savedFolderLabel, useSavedFileActions } from "../outputFiles";
import { useAppStore } from "../store";
import { ExportSheetBody, exportRowClass, FormatField } from "./ExportSheet";
import { AttentionDot, ProblemLine } from "./ProblemLine";
import { SaveToRow } from "./SaveToRow";
import { ToldSources } from "./ToldSources";
import {
  buttonClass,
  dialogActionsClass,
  dialogFrameClass,
  dialogTitleClass,
  primaryButtonClass,
} from "./ui";
import { useModal } from "./useModal";

const FORMATS = ["docx", "markdown"] as const;
type NotesFormat = (typeof FORMATS)[number];
type Saved = Extract<SavedNotesExport, { status: "saved" }>;

const titleClass = `${dialogTitleClass} shrink-0 px-6 pt-5 pb-2.5`;
const saidClass = "py-2.5 text-ui text-ink-secondary";
const actionsClass = `${dialogActionsClass} shrink-0 px-6 pt-5 pb-6`;

/** Asks in which format several Notes are exported and where to, one file for each, and says how it went. */
export function NotesExportDialog() {
  const { asked, close } = useNotesExport();
  const dialog = useModal(asked !== null);
  const exporting = useRef<string | null>(null);
  return (
    <dialog
      ref={dialog}
      onClose={close}
      onCancel={(event) => {
        if (!exporting.current) return;
        event.preventDefault();
        void core.stopNotesExport(exporting.current);
      }}
      data-testid="notes-export"
      aria-labelledby="notes-export-title"
      className={`${dialogFrameClass} max-h-[calc(100vh-48px)] w-[min(480px,calc(100vw-48px))] overflow-hidden open:flex open:flex-col`}
    >
      {asked && (
        <NotesExport
          key={asked.mindIds.join(" ")}
          mindIds={asked.mindIds}
          folderId={asked.folderId}
          onDone={close}
          exporting={exporting}
        />
      )}
    </dialog>
  );
}

function NotesExport({
  mindIds,
  folderId,
  onDone,
  exporting,
}: {
  mindIds: readonly string[];
  folderId: string | null;
  onDone(): void;
  /** The export under way, which Stop and Esc stop; null when none is. */
  exporting: RefObject<string | null>;
}) {
  const t = useT();
  const language = useLanguage();
  const formatId = useId();
  const [format, setFormat] = useState<NotesFormat>("docx");
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const stage = saved ? "saved" : done !== null ? "running" : "form";
  const prevStage = useRef(stage);
  useLayoutEffect(() => {
    if (prevStage.current === stage) return;
    prevStage.current = stage;
    const target =
      stage === "running"
        ? stopButton.current
        : stage === "saved"
          ? closeButton.current
          : startButton.current;
    target?.focus();
  }, [stage]);
  // As they were named when asked for: one deleted meanwhile is still named if it fails.
  const [names] = useState(
    () => new Map(useAppStore.getState().minds.map((mind) => [mind.id, mindName(mind)])),
  );
  const count = formatCount(mindIds.length, language);

  const nameFolder = () => {
    core
      .notesExportFolderName(folderId)
      .then(setNewFolder, (error: unknown) => useAppStore.getState().reportError(error));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once for each opening, and again when the Output location changes.
  useEffect(nameFolder, []);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    const exportId = crypto.randomUUID();
    exporting.current = exportId;
    const stopListening = core.on("notesExport.progress", (progress) => {
      if (progress.exportId === exportId) setDone(progress.done);
    });
    setProblem(null);
    setDone(0);
    try {
      const result = await core.exportNotes({ exportId, mindIds: [...mindIds], format, folderId });
      if (result.status === "saved") setSaved(result);
      else if (result.status === "not-allowed") {
        const folder = folderName(result.linkedFolderPath);
        setProblem(t("export.failed.notAllowed", { folder }));
      }
    } catch (failure) {
      setProblem(saveErrorMessage(failure, t));
    } finally {
      stopListening();
      exporting.current = null;
      setDone(null);
    }
  };

  if (saved)
    return (
      <Exported
        saved={saved}
        total={mindIds.length}
        names={names}
        onDone={onDone}
        closeButton={closeButton}
      />
    );
  const title = t(mindIds.length === 1 ? "export.notes.title.one" : "export.notes.title.other", {
    count,
  });
  if (done !== null) {
    return (
      <div className="flex min-h-0 flex-col">
        <h2 id="notes-export-title" className={titleClass}>
          {title}
        </h2>
        <p role="status" data-testid="notes-export-progress" className="px-6 text-ui text-ink">
          {t("export.notes.running", {
            done: formatCount(Math.min(done + 1, mindIds.length), language),
            count,
          })}
        </p>
        <div className={actionsClass}>
          <button
            ref={stopButton}
            type="button"
            data-testid="notes-export-stop"
            onClick={() =>
              exporting.current &&
              void core.stopNotesExport(exporting.current).catch(useAppStore.getState().reportError)
            }
            className={buttonClass}
          >
            {t("export.notes.stop")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={(event) => void start(event)} className="flex min-h-0 flex-col">
      <h2 id="notes-export-title" className={titleClass}>
        {title}
      </h2>
      <ExportSheetBody testId="notes-export-body">
        <div>
          <div className={exportRowClass}>
            <label htmlFor={formatId} className="text-ui text-ink">
              {t("export.format")}
            </label>
            <FormatField
              id={formatId}
              format={format}
              formats={FORMATS}
              onChange={(next) => setFormat(next === "markdown" ? "markdown" : "docx")}
            />
          </div>
          <p className="pb-3 text-small leading-[18px] text-ink-secondary">
            {t("export.notes.each")}
          </p>
        </div>
        <SaveToRow newFolder={newFolder} onChanged={nameFolder} />
      </ExportSheetBody>
      {problem && (
        <ProblemLine testId="notes-export-problem" className="mx-6 mt-3 shrink-0">
          {t("export.failed.save", { reason: problem })}
        </ProblemLine>
      )}
      <div className={actionsClass}>
        <button type="button" onClick={onDone} className={buttonClass}>
          {t("export.cancel")}
        </button>
        <button
          ref={startButton}
          type="submit"
          data-testid="notes-export-start"
          className={primaryButtonClass}
        >
          {t("export.notes.start")}
        </button>
      </div>
    </form>
  );
}

function Exported({
  saved,
  total,
  names,
  onDone,
  closeButton,
}: {
  saved: Saved;
  total: number;
  names: ReadonlyMap<string, string>;
  onDone(): void;
  closeButton: RefObject<HTMLButtonElement | null>;
}) {
  const t = useT();
  const language = useLanguage();
  const { problem, run } = useSavedFileActions(t);
  const { failures, file, leftFigures, stopped, tells, written } = saved;
  const unnamed = unnamedSourcesPart(saved.unnamedSources, t, language);
  const left = leftFigures && leftInFilesLine(leftFigures, t, language);
  const said = (count: number, one: MessageKey, other: MessageKey) =>
    t(count === 1 ? one : other, { count: formatCount(count, language) });
  return (
    <div className="flex min-h-0 flex-col" data-testid="notes-exported">
      <h2 id="notes-export-title" className={titleClass}>
        {written === 0
          ? t("export.notes.none")
          : said(written, "export.notes.done.one", "export.notes.done.other")}
      </h2>
      <ExportSheetBody testId="notes-exported-body">
        {written > 0 && (
          <p data-testid="notes-exported-where" className={saidClass}>
            {`${savedFolderLabel(file, t)} › ${file.name}`}
          </p>
        )}
        {tells && (
          <p data-testid="notes-export-tells" className={saidClass}>
            <ToldSources tells={tells} as="export.notes.tells" />
          </p>
        )}
        {unnamed && (
          <p data-testid="notes-export-unnamed-sources" className={saidClass}>
            {unnamed}
          </p>
        )}
        {left && (
          <ProblemLine role="status" testId="notes-export-left-figures" className="py-2.5">
            <AttentionDot />
            {left}
          </ProblemLine>
        )}
        {stopped && (
          <p className={saidClass}>
            {t("export.notes.stopped", {
              done: formatCount(written + failures.length, language),
              count: formatCount(total, language),
            })}
          </p>
        )}
        {failures.length > 0 && (
          <div className="flex flex-col gap-1 py-2.5">
            <ProblemLine testId="notes-export-failed">
              {said(failures.length, "export.notes.failed.one", "export.notes.failed.other")}
            </ProblemLine>
            <ul className="flex flex-col gap-1 text-ui text-ink-secondary">
              {failures.map(({ mindId, message, wording }) => (
                <li key={mindId} data-testid="notes-export-failure">
                  {t("export.notes.failed.each", {
                    name: names.get(mindId) || t("mind.untitled"),
                    reason: wording ? t(wording.key, wording.values) : saveErrorMessage(message, t),
                  })}
                </li>
              ))}
            </ul>
          </div>
        )}
      </ExportSheetBody>
      {problem && (
        <ProblemLine testId="notes-export-problem" className="mx-6 mt-3 shrink-0">
          {problem}
        </ProblemLine>
      )}
      <div className={actionsClass}>
        {written > 0 && (
          <button
            type="button"
            data-testid="notes-export-show"
            onClick={() => run(() => files.showSavedFile(file.path), "export.failed.show")}
            className={buttonClass}
          >
            {t(showFileLabelKey(navigator.platform))}
          </button>
        )}
        <button
          ref={closeButton}
          type="button"
          data-testid="notes-export-close"
          onClick={onDone}
          className={primaryButtonClass}
        >
          {t("export.notes.close")}
        </button>
      </div>
    </div>
  );
}
