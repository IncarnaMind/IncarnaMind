/**
 * A file's Check (#4170), at the right of its tab's toolbar (./ItemCheckButton). A deck's and a
 * workbook's card lists what needs a look; the other kinds show it beside their text.
 */
import type { Document } from "../../../core/api";
import { displayName } from "../../../shared/documentNames";
import { CheckButton } from "../editor/CheckButton";
import { useFileCheck } from "../fileCheck";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { useDocumentFolder } from "./checkEditor";
import type { ListKind } from "./FileCheckList";
import { FileCheckMenu } from "./FileCheckMenu";
import { ItemCheckButton } from "./ItemCheckButton";

/** The kinds of file a check reads: not a picture, nor a meeting's transcript. */
export const checksFile = (document: Document): boolean =>
  document.kind !== "image" && document.kind !== "transcript";

const listKindOf = (document: Document): ListKind | null => {
  if (document.kind === "pdf" || document.kind === "docx" || document.kind === "web") return null;
  if (document.kind === "pptx") return "deck";
  if (document.kind === "xlsx") return "workbook";
  return "file";
};

export function FileCheckButton({
  document,
  contentHash,
}: {
  document: Document;
  /** The version shown; null, the current one. */
  contentHash: string | null;
}) {
  const t = useT();
  if (!checksFile(document) || document.status === "failed" || document.status === "no-text") {
    return (
      <span data-testid="file-check" data-document-id={document.id} className="file-check">
        <CheckButton
          view={{
            kind: "unavailable",
            words: t("mindCheck.command"),
            count: null,
            short: null,
            title: t(
              document.status === "no-text"
                ? "checkButton.nothingToCheck"
                : "checkButton.cannotCheckFile",
            ),
            tone: "neutral",
            mark: "check",
            disabled: true,
            fresh: false,
            widest: t("checkButton.checking.uncounted"),
          }}
          open={false}
          place="strip"
          onPress={() => {}}
          onStop={null}
        />
      </span>
    );
  }
  return <CheckableFileButton document={document} contentHash={contentHash} />;
}

function CheckableFileButton({
  document,
  contentHash,
}: {
  document: Document;
  contentHash: string | null;
}) {
  const file = useFileCheck(document.id, contentHash);
  const folderId = useDocumentFolder(document.id);
  const item = {
    kind: "file",
    documentId: document.id,
    ...(contentHash !== null && { contentHash }),
  } as const;
  return (
    <span data-testid="file-check" data-document-id={document.id} className="file-check">
      <ItemCheckButton
        place={{ item, folderId }}
        version={contentHash ?? document.contentHash}
        file={file}
        wordFile={document.kind === "docx" ? displayName(document) : null}
        listKind={listKindOf(document)}
        more={
          document.kind === "docx" && file
            ? (close) => <FileCheckMenu targetId={file.checkDoc.targetId} onExported={close} />
            : undefined
        }
        goTo={(page, quote) =>
          void useAppStore.getState().openDocument(
            {
              documentId: document.id,
              ...(page !== null && { pageFrom: page }),
              ...(quote !== null && { quote }),
            },
            { as: "here" },
          )
        }
      />
    </span>
  );
}
