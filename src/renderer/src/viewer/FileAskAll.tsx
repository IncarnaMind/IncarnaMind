import { EditorContent } from "@tiptap/react";
import { type ReactNode, useMemo, useState } from "react";
import type { SourcesTold } from "../../../core/api";
import { useReadAgentsToAsk } from "../askYourAi";
import { ToldSources } from "../components/ToldSources";
import { buttonStyle } from "../components/ui";
import { copyText } from "../copied";
import { core } from "../core";
import { AskAgentAllButton, useAskAll } from "../editor/AskAgentAll";
import { MindIdContext } from "../editor/mindContext";
import type { FileCheckView } from "../fileCheck";
import { useHandedFile } from "../handedFiles";
import { useT } from "../i18n";
import { differsOf } from "../noteState";
import { useAppStore } from "../store";
import { type CheckPlace, useCheckEditor } from "./checkEditor";
import { needsLook } from "./fileClaims";

/**
 * What a file's or a Canvas's check card offers for the lines that need a look: "Copy corrections",
 * for whoever changes the file (#4992), and the one request to the User's own AI (#3419, #4170). The
 * main button is Copy for a PDF, which nobody writes in, and Ask for the rest.
 */
export function FileAskAll({
  file,
  place,
  neutralCount = false,
  leads = true,
  last = null,
  editAsNote = null,
  again = null,
  againFirst = false,
  onAsked,
}: {
  file: FileCheckView;
  place: CheckPlace;
  neutralCount?: boolean;
  /** Whether one of these is the card's main button: not while Check the rest is. */
  leads?: boolean;
  /** The card's other action, after these. */
  last?: ReactNode;
  /** Edit as a note button, when offered for this file. */
  editAsNote?: { working: boolean; run(): void } | null;
  /** Check again / Check the rest button, rendered inside the same left-aligned actions row. */
  again?: ReactNode;
  /** Put `again` first when Check the rest leads. */
  againFirst?: boolean;
  onAsked(): void;
}) {
  const t = useT();
  const { item } = place;
  const { editor, doc, targetId } = useCheckEditor(file, place, true);
  const mindId = targetId ?? file.checkDoc.targetId;
  useReadAgentsToAsk(mindId);
  const skipIds = useMemo(() => {
    const ids = file.marks.filter((mark) => mark.notFoundApart).map((mark) => mark.checkId);
    return ids.length > 0 ? new Set(ids) : undefined;
  }, [file.marks]);
  // A file's claim cards are read only, so even one sentence is asked about from here.
  const ask = useAskAll(editor, mindId, false, 1, skipIds);
  const isPdf = useAppStore(
    (state) =>
      item.kind === "file" &&
      state.documents.find((each) => each.id === item.documentId)?.kind === "pdf",
  );
  const copies =
    item.kind === "file" && (file.marks.some(needsLook) || differsOf(file.verification) > 0);
  const [tells, setTells] = useState<SourcesTold | null>(null);
  const copyCorrections = async (withoutSources = false) => {
    const corrections = await core.fileCorrections(mindId, withoutSources);
    await copyText(corrections.text);
    setTells(corrections.tells ?? null);
  };
  const press = (withoutSources?: boolean) =>
    void copyCorrections(withoutSources).catch((error: unknown) =>
      useAppStore.getState().reportError(error),
    );
  const [said = ""] = t("corrections.copied", { tells: "\u0000" }).split("\u0000");
  const copyLeads = copies && (isPdf || !ask);
  const copy = copies && (
    <button
      key="copy"
      type="button"
      data-testid="file-check-copy-corrections"
      className={buttonStyle(copyLeads && leads ? "primary" : "secondary", "sm")}
      onClick={() => press()}
    >
      {t("corrections.copy")}
    </button>
  );
  return (
    <MindIdContext.Provider value={mindId}>
      <div hidden>
        <EditorContent editor={editor} />
      </div>
      {(ask || copy || last || editAsNote || again) && (
        <div className="check-card-actions">
          {againFirst && again}
          {copyLeads && copy}
          {ask && doc && (
            <AskFileButton
              editor={editor}
              doc={doc}
              mindId={mindId}
              ask={ask}
              ofFile={item.kind === "file"}
              primary={!copyLeads && leads}
              neutralCount={neutralCount}
              skipIds={skipIds}
              onAsked={onAsked}
            />
          )}
          {!copyLeads && copy}
          {last}
          {editAsNote && (
            <button
              type="button"
              data-testid="file-check-edit-as-note"
              disabled={editAsNote.working}
              className={buttonStyle("secondary", "sm")}
              onClick={() => editAsNote.run()}
            >
              {t("checks.file.editAsNote")}
            </button>
          )}
          {!againFirst && again}
        </div>
      )}
      {copy && tells && (
        <p role="status" data-testid="file-check-copied-tells" className="check-card-note">
          {said}
          <ToldSources tells={tells} /> ·{" "}
          <button
            type="button"
            data-testid="file-check-copy-without-sources"
            onClick={() => press(true)}
            className="text-ink-secondary hover:text-ink hover:underline"
          >
            {t("export.tells.copyWithout")}
          </button>
        </p>
      )}
    </MindIdContext.Provider>
  );
}

/** A file an agent handed over is changed by it, so its request keeps the words of a fix (#3412). */
function AskFileButton({
  doc,
  ofFile,
  ...button
}: Omit<Parameters<typeof AskAgentAllButton>[0], "corrections" | "disabled"> & {
  doc: Parameters<typeof useHandedFile>[1];
  ofFile: boolean;
}) {
  const handed = useHandedFile(button.mindId, doc) !== null;
  return <AskAgentAllButton {...button} disabled={false} corrections={ofFile && !handed} />;
}
