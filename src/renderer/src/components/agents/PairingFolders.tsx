import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  type LibraryGroup,
  NOT_IN_A_FOLDER_ID,
} from "../../../../core/api";
import { unitsOf } from "../../../../shared/i18n/join";
import { choiceOfAll, leftOutOfAll, sharedInside } from "../../agentFolders";
import { core } from "../../core";
import { useLanguage, useT } from "../../i18n";
import { useAppStore } from "../../store";
import { buttonStyle } from "../ui";
import { useAgentFolderRows } from "./AgentFolderList";
import { AgentShareChoice } from "./AgentShareChoice";
import { pairingInSentence, readsLine } from "./agentWords";
import { ProposeChoice } from "./ProposeChoice";

/** Shared Folders state for a connected pairing or a switched-on CLI program. */
export function usePairingFolders(
  pairing: AgentPairing,
  folders: readonly LibraryGroup[],
  open: boolean,
) {
  const t = useT();
  const reportError = useAppStore((state) => state.reportError);
  const [chosen, setChosen] = useState(pairing.folderIds);
  const said = useRef(pairing.folderIds);
  useEffect(() => {
    said.current = pairing.folderIds;
    setChosen(pairing.folderIds);
  }, [pairing.folderIds]);
  const [propose, setPropose] = useState(pairing.propose);
  useEffect(() => setPropose(pairing.propose), [pairing.propose]);

  const changePropose = (value: boolean) => {
    setPropose(value);
    core.updateAgent(pairing.id, { propose: value }).catch((error: unknown) => {
      setPropose(pairing.propose);
      reportError(error);
    });
  };

  const all = chosen.includes(ALL_SHARED_ID);
  // Keep "Not in a Folder" in place while the picker stays open so unticking it never vanishes under the pointer.
  const [unfiledShown, setUnfiledShown] = useState(false);
  useEffect(() => {
    if (!open) {
      setUnfiledShown(false);
    } else if (all || chosen.includes(NOT_IN_A_FOLDER_ID)) {
      setUnfiledShown(true);
    }
  }, [open, all, chosen]);
  const rows = useAgentFolderRows(open, unfiledShown || all || chosen.includes(NOT_IN_A_FOLDER_ID));
  const names = [
    ...folders.filter((folder) => chosen.includes(folder.id)).map((folder) => folder.name),
    ...(chosen.includes(NOT_IN_A_FOLDER_ID) ? [t("library.unsorted")] : []),
  ];
  const inside = all ? [] : sharedInside(folders, chosen);
  const leftOut = leftOutOfAll(folders);
  const insideNames = folders
    .filter((folder) => inside.includes(folder.id))
    .map((folder) => folder.name);

  const share = (next: string[]) => {
    setChosen(next);
    core.updateAgent(pairing.id, { folderIds: next }).catch((error: unknown) => {
      setChosen(said.current);
      reportError(error);
    });
  };
  const setFolder = (folderId: string, on: boolean) =>
    share(on ? [...chosen, folderId] : chosen.filter((id) => id !== folderId));
  const setAll = (value: boolean) => share(value ? [ALL_SHARED_ID] : choiceOfAll(folders, rows));

  return {
    chosen,
    all,
    leftOut,
    rows,
    names,
    insideNames,
    propose,
    changePropose,
    setFolder,
    setAll,
  };
}

const READS_ALL = {
  none: "agents.pairing.readsAll",
  walled: "agents.pairing.readsAll.walled",
} as const;

/** What this pairing or switched-on program reads, plus any Folders shared inside them (#3394). */
export function PairingReadsLines({
  all,
  leftOut = "none",
  names,
  insideNames,
}: {
  all: boolean;
  leftOut?: "none" | "walled";
  names: readonly string[];
  insideNames: readonly string[];
}) {
  const t = useT();
  const language = useLanguage();
  return (
    <>
      <span data-testid="agent-pairing-reads" className="block">
        {all ? t(READS_ALL[leftOut]) : readsLine(names, t, language)}
      </span>
      {insideNames.length > 0 && (
        <span data-testid="agent-pairing-inside" className="block">
          {t("agents.pairing.inside", { folders: unitsOf(insideNames, language) })}
        </span>
      )}
    </>
  );
}

/** Button that toggles the Folders picker for a pairing or switched-on CLI program. */
export function PairingFoldersButton({ open, onToggle }: { open: boolean; onToggle(): void }) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="agent-folders"
      aria-expanded={open}
      onClick={onToggle}
      className={buttonStyle("secondary", "sm")}
    >
      {t("agents.pairing.folders")}
    </button>
  );
}

/** Collapsible Folders picker fieldset shared by AgentPairingRow and switched-on CLI programs. */
export function PairingFoldersFieldset({
  pairing,
  state,
  children,
}: {
  pairing: AgentPairing;
  state: ReturnType<typeof usePairingFolders>;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <fieldset data-testid="agent-pairing-folders" className="mb-2 flex min-w-0 flex-col">
      <legend className="text-ui leading-5 text-ink">
        {t("agents.pairing.foldersTitle", { agent: pairingInSentence(pairing, t) })}
      </legend>
      <AgentShareChoice
        all={state.all}
        onAll={state.setAll}
        rows={state.rows}
        chosen={new Set(state.chosen)}
        onToggle={state.setFolder}
      />
      {children}
    </fieldset>
  );
}

/**
 * Reads line + Folders… button + collapsible picker shown under the consent line of a switched-on
 * CLI program row (built-in or "Another program…").
 */
export function ProgramFoldersControl({
  pairing,
  folders,
  showPropose = false,
}: {
  pairing: AgentPairing;
  folders: readonly LibraryGroup[];
  showPropose?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const state = usePairingFolders(pairing, folders, open);
  return (
    <div className="ps-11">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 text-small leading-[18px] text-ink-meta">
          <PairingReadsLines
            all={state.all}
            leftOut={state.leftOut}
            names={state.names}
            insideNames={state.insideNames}
          />
        </div>
        <PairingFoldersButton open={open} onToggle={() => setOpen((was) => !was)} />
      </div>
      {open && (
        <div className="mt-2">
          <PairingFoldersFieldset pairing={pairing} state={state}>
            {showPropose && (
              <div className="mt-2">
                <ProposeChoice
                  checked={state.propose}
                  onChange={state.changePropose}
                  noFolders={state.all}
                />
              </div>
            )}
          </PairingFoldersFieldset>
        </div>
      )}
    </div>
  );
}
