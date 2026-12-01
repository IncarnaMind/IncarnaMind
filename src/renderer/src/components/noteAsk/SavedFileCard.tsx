import type { AgentHandedFileInfo, AgentSavedFile } from "../../../../core/api";
import { files } from "../../core";
import { KIND_LABELS, showFileLabelKey } from "../../fileInfo";
import { useT } from "../../i18n";
import { SAVED_OPEN_BUTTON, useSavedFileActions } from "../../outputFiles";
import { useAppStore } from "../../store";
import { CheckLineIcon, DocumentLineIcon, FolderLineIcon } from "../icons";
import { ProblemLine } from "../ProblemLine";

export type SavedFileCardProps =
  | { file: AgentSavedFile; handed?: undefined }
  | { handed: AgentHandedFileInfo; file?: undefined };

const showNamedFileLabelKey = (platform: string) =>
  /Mac|iPhone|iPad/.test(platform)
    ? ("noteColumn.saved.showLabel.mac" as const)
    : ("noteColumn.saved.showLabel.other" as const);

/**
 * A file the AI saved in the Output location (#3751) or handed over to the Library (#3653):
 * one card with the file's kind icon, name, actions, and any problem or unchecked reason below.
 */
export function SavedFileCard(props: SavedFileCardProps) {
  const t = useT();
  const { problem, run } = useSavedFileActions(t);
  const liveDocument = useAppStore((state) => {
    const id = props.handed?.documentId;
    return id ? state.documents.find((each) => each.id === id) : undefined;
  });
  const liveMind = useAppStore((state) => {
    const id = props.handed?.mindId;
    return id ? state.minds.some((each) => each.id === id) : false;
  });

  const kind = props.handed ? props.handed.kind : "docx";
  const title = props.handed
    ? liveDocument?.name || props.handed.title
    : props.file.name.replace(/\.docx$/i, "");
  const deleted =
    props.handed !== undefined && props.handed.documentId !== null && liveDocument === undefined;
  const noteLine = deleted ? t("noteColumn.saved.deleted") : (props.handed?.why ?? null);
  const platform = navigator.platform ?? "";
  const showTip = t(showFileLabelKey(platform));
  const showLabel = t(showNamedFileLabelKey(platform), { title });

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
              {!deleted && props.handed.documentId !== null && (
                <button
                  type="button"
                  data-testid="note-column-saved-open"
                  aria-label={t("noteColumn.saved.openLabel", { title })}
                  onClick={() => {
                    const documentId = props.handed.documentId;
                    if (!documentId) return;
                    void useAppStore
                      .getState()
                      .openDocument({ documentId })
                      .catch(useAppStore.getState().reportError);
                  }}
                  className={`${SAVED_OPEN_BUTTON} shrink-0 whitespace-nowrap`}
                >
                  {t("export.open")}
                </button>
              )}
              {props.handed.mindId !== null && liveMind && (
                <button
                  type="button"
                  data-testid="note-column-saved-check"
                  aria-label={t("noteColumn.saved.checkLabel", { title })}
                  onClick={() => {
                    if (props.handed.mindId) useAppStore.getState().openMind(props.handed.mindId);
                  }}
                  className="note-column-saved-check"
                >
                  <CheckLineIcon className="note-column-saved-check-icon" />
                  <span>{t("mindCheck.check")}</span>
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                data-testid="note-column-saved-open"
                aria-label={t("noteColumn.saved.openLabel", { title })}
                onClick={() =>
                  run(() => files.openSavedFile(props.file.path), "export.failed.open")
                }
                className={`${SAVED_OPEN_BUTTON} shrink-0 whitespace-nowrap`}
              >
                {t("export.open")}
              </button>
              <button
                type="button"
                data-testid="note-column-saved-show"
                title={showTip}
                aria-label={showLabel}
                onClick={() =>
                  run(() => files.showSavedFile(props.file.path), "export.failed.show")
                }
                className="note-column-saved-show"
              >
                <FolderLineIcon />
              </button>
            </>
          )}
        </span>
      </div>
      {noteLine && (
        <p data-testid="note-column-saved-why" title={noteLine} className="note-column-saved-why">
          {noteLine}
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
