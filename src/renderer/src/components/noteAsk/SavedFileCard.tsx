import type {
  AgentHandedFileInfo,
  AgentSavedFile,
  AiOutput,
  AiOutputVersion,
} from "../../../../core/api";
import { useAiOutputsStore } from "../../aiOutputsStore";
import { files } from "../../core";
import { KIND_LABELS, showFileLabelKey } from "../../fileInfo";
import { useT } from "../../i18n";
import { useSavedFileActions } from "../../outputFiles";
import { setColumnOpen } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { CheckLineIcon, FolderLineIcon, MoreLineIcon } from "../icons";
import { ProblemLine } from "../ProblemLine";
import { menuClass, menuItemClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import { ArtifactReplyCard } from "./ArtifactReplyCard";

export interface SavedFileCardProps {
  file?: AgentSavedFile;
  handed?: AgentHandedFileInfo;
  persisted?: { output: AiOutput; version: AiOutputVersion };
  outputId?: string | null;
  version?: number | null;
  inPanel?: boolean;
}

const showNamedFileLabelKey = (platform: string) =>
  /Mac|iPhone|iPad/.test(platform)
    ? ("noteColumn.saved.showLabel.mac" as const)
    : ("noteColumn.saved.showLabel.other" as const);

/**
 * A file the AI saved in the Output location (#3751) or handed over to the Library (#3653):
 * uses the shared `ArtifactReplyCard` shell so clicking previews beside the conversation at that
 * version, while every file card offers the same actions in the same order: Open, quiet Check
 * when the file has text not yet checked, and Show in folder inside its menu.
 */
export function SavedFileCard(props: SavedFileCardProps) {
  const t = useT();
  const { problem, run } = useSavedFileActions(t);
  const menu = usePopoverMenu({ align: "end" });
  const persistedFile = props.persisted?.version.file ?? null;
  const isWord = props.file !== undefined || props.persisted?.output.kind === "word";
  const kind = props.handed?.kind ?? persistedFile?.fileKind ?? "docx";
  const savedPath = props.file?.path ?? persistedFile?.savedPath ?? null;
  const documentId = props.handed?.documentId ?? persistedFile?.documentId ?? null;
  const fileId = props.handed?.fileId ?? persistedFile?.fileId ?? null;
  const version =
    props.version ?? props.persisted?.version.version ?? props.handed?.version ?? null;
  const resolvedOutputId =
    props.outputId ??
    props.persisted?.output.id ??
    (fileId ? `${isWord ? "word" : "file"}:${fileId}` : null);

  const liveDocument = useAppStore((state) =>
    documentId ? state.documents.find((each) => each.id === documentId) : undefined,
  );
  const liveOutput = useAiOutputsStore((state) =>
    resolvedOutputId ? (state.items.find((each) => each.id === resolvedOutputId) ?? null) : null,
  );
  const liveFileVersion = (() => {
    if (!liveOutput) return null;
    const matched =
      version != null
        ? liveOutput.versions.find((each) => each.version === version)
        : liveOutput.versions.at(-1);
    return matched?.file ?? liveOutput.file ?? null;
  })();
  const canPreview = Boolean(resolvedOutputId && (props.persisted || liveOutput));
  const checkMindId =
    props.handed?.mindId ?? persistedFile?.mindId ?? liveFileVersion?.mindId ?? null;
  const liveMind = useAppStore((state) =>
    checkMindId ? state.minds.some((each) => each.id === checkMindId) : false,
  );

  const deleted =
    props.file === undefined &&
    (Boolean(props.persisted?.output.deleted) ||
      (documentId !== null && liveDocument === undefined));
  const title = props.file
    ? props.file.name.replace(/\.docx$/i, "")
    : props.handed
      ? liveDocument?.name || props.handed.title
      : liveDocument?.name ||
        props.persisted?.version.name ||
        props.persisted?.output.name ||
        t("artifacts.untitled");
  const noteLine = deleted ? t("noteColumn.saved.deleted") : (props.handed?.why ?? null);
  const platform = navigator.platform ?? "";
  const showTip = t(showFileLabelKey(platform));
  const showLabel = t(showNamedFileLabelKey(platform), { title });
  const baseKind = t(KIND_LABELS[kind]);
  const subtitle =
    version !== null && version > 1
      ? t("noteColumn.made.version", { what: baseKind, version })
      : baseKind;

  const needsCheck =
    checkMindId !== null &&
    liveMind &&
    (liveFileVersion !== null
      ? liveFileVersion.needsCheck
      : props.handed !== undefined
        ? props.handed.status === "not-checked"
        : persistedFile !== null
          ? persistedFile.needsCheck
          : false);
  const canOpen = (isWord && savedPath !== null) || (!deleted && documentId !== null);
  const canShow = savedPath !== null || (!deleted && documentId !== null);

  return (
    <ArtifactReplyCard
      testId="note-column-saved"
      kind={isWord ? "word" : "file"}
      fileKind={kind}
      title={title}
      subtitle={subtitle}
      subtitleTestId="note-column-saved-kind"
      outputId={resolvedOutputId}
      version={version}
      disabled={deleted && !canPreview}
      onPreview={
        canPreview && resolvedOutputId
          ? () => useAiOutputsStore.getState().openConversationPreview(resolvedOutputId, version)
          : undefined
      }
      extraData={{ "data-handed-file": fileId ?? undefined }}
      actions={
        <>
          {canOpen && (
            <button
              type="button"
              data-testid="note-column-saved-open"
              aria-label={t("noteColumn.saved.openLabel", { title })}
              onClick={() => {
                useAiOutputsStore.getState().closeConversationPreview();
                if (isWord && savedPath !== null) {
                  run(() => files.openSavedFile(savedPath), "export.failed.open");
                  return;
                }
                if (!documentId) return;
                if (props.inPanel) setColumnOpen(false);
                void useAppStore
                  .getState()
                  .openDocument({ documentId })
                  .catch(useAppStore.getState().reportError);
              }}
              className="note-column-made-open"
            >
              {t("export.open")}
            </button>
          )}
          {needsCheck && checkMindId !== null && (
            <button
              type="button"
              data-testid="note-column-saved-check"
              aria-label={t("noteColumn.saved.checkLabel", { title })}
              onClick={() => {
                useAiOutputsStore.getState().closeConversationPreview();
                if (props.inPanel) setColumnOpen(false);
                useAppStore.getState().openMind(checkMindId);
              }}
              className="note-column-saved-check"
            >
              <CheckLineIcon className="note-column-saved-check-icon" />
              <span>{t("mindCheck.check")}</span>
            </button>
          )}
          {canShow && (
            <>
              <button
                {...menu.buttonProps}
                type="button"
                data-testid="note-column-saved-more"
                aria-label={t("artifacts.actions.more", { name: title })}
                title={t("artifacts.actions.more", { name: title })}
                className="note-column-saved-more"
              >
                <MoreLineIcon />
              </button>
              <div
                {...menu.menuProps}
                role="menu"
                aria-label={t("artifacts.actions.more", { name: title })}
                data-testid="note-column-saved-menu"
                className={menuClass}
              >
                {menu.open && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="note-column-saved-show"
                    aria-label={showLabel}
                    onClick={() => {
                      menu.close();
                      if (savedPath !== null) {
                        run(() => files.showSavedFile(savedPath), "export.failed.show");
                      } else if (documentId !== null) {
                        run(() => files.showDocumentInFolder(documentId), "export.failed.show");
                      }
                    }}
                    className={`${menuItemClass} pl-2`}
                  >
                    <FolderLineIcon className="shrink-0 text-ink-meta" />
                    <span className="min-w-0 flex-1 truncate">{showTip}</span>
                  </button>
                )}
              </div>
            </>
          )}
        </>
      }
      footer={
        <>
          {noteLine && (
            <p
              data-testid="note-column-saved-why"
              title={noteLine}
              className="note-column-saved-why"
            >
              {noteLine}
            </p>
          )}
          {problem && (
            <ProblemLine testId="note-column-saved-problem" className="w-full">
              {problem}
            </ProblemLine>
          )}
        </>
      }
    />
  );
}
