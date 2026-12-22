/**
 * What the undo line of an add offers beside Undo: Open the file, or show the batch, and Ask about
 * it. With a draft among them, Check takes Ask's place, or stands beside it for a workbook, which is
 * as often a source (#4972).
 */
import { useMemo } from "react";
import type { Document } from "../../../core/api";
import { nameInLine } from "../../../shared/naming";
import { addedDraft, linkedDraft } from "../addedDraft";
import { useAllView } from "../allView";
import { commands } from "../commands/registry";
import { useT } from "../i18n";
import { pressCheckFrom } from "../itemCard";
import { addedFilesRead } from "../itemCheck";
import { useLastChecked, waitingFile } from "../lastChecked";
import { useAppStore } from "../store";

export const addedActionClass =
  "h-6 shrink-0 rounded-md px-1 text-small leading-5 text-ink-secondary hover:bg-hover hover:text-ink";

const report = (error: unknown) => useAppStore.getState().reportError(error);

export function useAddedDraft(ids: ReadonlySet<string>): Document | undefined {
  const waiting = useLastChecked(waitingFile);
  return useAppStore((state) => addedDraft(state.documents, ids, waiting));
}

/** Opens the file and checks it, once the files added with it are read. */
export async function checkAdded(file: Document, ids: ReadonlySet<string>): Promise<void> {
  const item = { kind: "file", documentId: file.id } as const;
  await useAppStore.getState().openDocument({ documentId: file.id }, { as: "list", focus: true });
  if (await addedFilesRead(item, ids)) await pressCheckFrom(item);
}

function CheckButton({
  file,
  ids,
  named,
}: {
  file: Document;
  ids: ReadonlySet<string>;
  named: boolean;
}) {
  const t = useT();
  const whole = t("undo.checkAdded", { name: file.name });
  return (
    <button
      type="button"
      data-testid="check-added-document"
      aria-label={whole}
      title={whole}
      className={`${addedActionClass} min-w-0 max-w-full truncate`}
      onClick={() => void checkAdded(file, ids).catch(report)}
    >
      {named ? t("undo.checkAdded", { name: nameInLine(file.name) }) : t("mindCheck.command")}
    </button>
  );
}

/** Check, with the file's name on a line of its own, unless it is the only one added. */
export function CheckAddedFile({ ids }: { ids: ReadonlySet<string> }) {
  const file = useAddedDraft(ids);
  if (!file || (ids.size === 1 && ids.has(file.id))) return null;
  return <CheckNamedFile file={file} ids={ids} />;
}

export function CheckNamedFile({ file, ids }: { file: Document; ids: ReadonlySet<string> }) {
  return (
    <span className="-mb-1 -ml-1 flex">
      <CheckButton file={file} ids={ids} named />
    </span>
  );
}

/** What a new Linked folder's line offers to check; null for a line of anything else. */
export function useLinkedDraft(linkedFolderId: (() => string) | undefined) {
  const documents = useAppStore((state) => state.documents);
  const linked = useAppStore((state) =>
    state.linkedFolders.find((each) => each.id === linkedFolderId?.()),
  );
  const waiting = useLastChecked(waitingFile);
  return useMemo(() => linkedDraft(documents, linked, waiting), [documents, linked, waiting]);
}

export function AddedFileActions({ ids }: { ids: ReadonlySet<string> }) {
  const t = useT();
  const file = useAppStore((state) =>
    ids.size === 1 ? state.documents.find((doc) => ids.has(doc.id)) : undefined,
  );
  const draft = useAddedDraft(ids);
  const label = file ? t("undo.openAdded", { name: file.name }) : t("undo.showAdded");
  const open = () => {
    const store = useAppStore.getState();
    if (file) {
      void store.openDocument({ documentId: file.id }, { as: "list", focus: true });
    } else {
      store.openLibrary("all");
      useAllView.setState({ batchIds: ids });
    }
  };
  const ask = () => {
    const selection = Array.from(ids, (id) => ({ kind: "document" as const, id }));
    commands
      .run("document.ask", { surface: "library", selection, focus: selection[0] ?? null })
      .catch(report);
  };
  return (
    <>
      <button
        type="button"
        title={label}
        data-testid="open-added-documents"
        className={`${addedActionClass} min-w-0 shrink! truncate`}
        onClick={open}
      >
        {label}
      </button>
      {draft && draft === file && (
        <>
          <span aria-hidden="true">·</span>
          <CheckButton file={draft} ids={ids} named={false} />
        </>
      )}
      {(!draft || draft.kind === "xlsx") && (
        <>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            data-testid="ask-added-documents"
            aria-label={file ? t("documents.ask") : t("library.ask.documents", { count: ids.size })}
            className={addedActionClass}
            onClick={ask}
          >
            {t("undo.askAdded")}
          </button>
        </>
      )}
    </>
  );
}
