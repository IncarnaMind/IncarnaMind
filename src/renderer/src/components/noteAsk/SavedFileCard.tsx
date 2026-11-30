import type { AgentHandedFileInfo, AgentSavedFile } from "../../../../core/api";
import { files } from "../../core";
import { KIND_LABELS, showFileLabelKey } from "../../fileInfo";
import { useT } from "../../i18n";
import { SAVED_OPEN_BUTTON, SAVED_SHOW_BUTTON, useSavedFileActions } from "../../outputFiles";
import { useAppStore } from "../../store";
import { DocumentLineIcon } from "../icons";
import { ProblemLine } from "../ProblemLine";

export type SavedFileCardProps =
  | { file: AgentSavedFile; handed?: undefined }
  | { handed: AgentHandedFileInfo; file?: undefined };

/**
 * A file the AI saved in the Output location (#3751) or handed over to the Library (#3653):
 * one card with the file's kind icon, name, actions, and any problem or unchecked reason below.
 */
export function SavedFileCard(props: SavedFileCardProps) {
  const t = useT();
  const { problem, run } = useSavedFileActions(t);
  const liveName = useAppStore((state) => {
    const id = props.handed?.documentId;
    return id ? state.documents.find((each) => each.id === id)?.name : undefined;
  });

  const kind = props.handed ? props.handed.kind : "docx";
  const title = props.handed
    ? liveName || props.handed.title
    : props.file.name.replace(/\.docx$/i, "");
  const why = props.handed && props.handed.mindId === null ? props.handed.why : null;

  return (
    <div
      data-testid="note-column-saved"
      data-handed-file={props.handed?.fileId}
      className="note-column-made-card note-column-saved"
    >
      <div className="note-column-saved-row">
        <span className="note-column-made-icon" aria-hidden="true">
          <DocumentLineIcon kind={kind} />
        </span>
        <span className="note-column-saved-what">
          <span className="note-column-made-title" title={title}>
            {title}
          </span>
          <span data-testid="note-column-saved-kind" className="note-column-made-kind">
            {t(KIND_LABELS[kind])}
          </span>
        </span>
        <span className="note-column-saved-actions">
          {props.handed ? (
            <>
              {props.handed.documentId !== null && (
                <button
                  type="button"
                  data-testid="note-column-saved-open"
                  onClick={() => {
                    const documentId = props.handed.documentId;
                    if (!documentId) return;
                    void useAppStore
                      .getState()
                      .openDocument({ documentId })
                      .catch(useAppStore.getState().reportError);
                  }}
                  className={SAVED_OPEN_BUTTON}
                >
                  {t("export.open")}
                </button>
              )}
              {props.handed.mindId !== null && (
                <button
                  type="button"
                  data-testid="note-column-saved-check"
                  onClick={() => {
                    if (props.handed.mindId) useAppStore.getState().openMind(props.handed.mindId);
                  }}
                  className={SAVED_SHOW_BUTTON}
                >
                  {t("mindCheck.check")}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                data-testid="note-column-saved-open"
                onClick={() =>
                  run(() => files.openSavedFile(props.file.path), "export.failed.open")
                }
                className={SAVED_OPEN_BUTTON}
              >
                {t("export.open")}
              </button>
              <button
                type="button"
                data-testid="note-column-saved-show"
                onClick={() =>
                  run(() => files.showSavedFile(props.file.path), "export.failed.show")
                }
                className={SAVED_SHOW_BUTTON}
              >
                {t(showFileLabelKey(navigator.platform))}
              </button>
            </>
          )}
        </span>
      </div>
      {why && (
        <p data-testid="note-column-saved-why" title={why} className="note-column-saved-why">
          {why}
        </p>
      )}
      {problem && (
        <ProblemLine testId="note-column-saved-problem" className="w-full">
          {problem}
        </ProblemLine>
      )}
    </div>
  );
}
