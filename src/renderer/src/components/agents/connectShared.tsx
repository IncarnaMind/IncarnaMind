import { useState } from "react";
import { type AgentSetupPreview, ALL_SHARED_ID, NOT_IN_A_FOLDER_ID } from "../../../../core/api";
import {
  type ConnectAgent,
  type ConnectManyAgents,
  createAgentConnectors,
} from "../../agentConnection";
import { leftOutOfAll, onlyNotInAFolder } from "../../agentFolders";
import { core } from "../../core";
import { useT } from "../../i18n";
import { readAskedOnNow } from "../../ownAiPanel";
import { useAppStore } from "../../store";
import { InlinePath } from "../PathText";
import { SecretStorageNotice } from "../providers/ProviderForm";
import { SLOT, Slotted } from "../Slotted";
import { dialogTextClass } from "../ui";
import { SecretStorageProblem, type useSecretStorage } from "../useSecretStorage";
import { useAgentFolderRows } from "./AgentFolderList";

/** Shared one-app and many-app connectors so their in-flight enable/rollback counter is one (#3644). */
const { connectOne, connectMany } = createAgentConnectors(core, (error) => {
  console.error("Couldn't turn connecting agents off again after a failed setup", error);
  useAppStore.getState().reportError(error);
});

/**
 * Done only once the window knows the app can be asked: ⌘J pressed as the setup closes asks it,
 * where it would otherwise still lead to connecting one (#1741).
 */
export const connectAgent: ConnectAgent = async (...given) => {
  const setUp = await connectOne(...given);
  await readAskedOnNow();
  return setUp;
};

export const connectManyAgents: ConnectManyAgents = async (...given) => {
  const outcomes = await connectMany(...given);
  await readAskedOnNow();
  return outcomes;
};

const ALL_UNFILED: ReadonlySet<string> = new Set([NOT_IN_A_FOLDER_ID]);
const NOTHING: ReadonlySet<string> = new Set();

/** Shared Folder-share state for the one-app and many-app consent sheets. */
export function useShareFolders() {
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const rows = useAgentFolderRows(true);
  const leftOut = leftOutOfAll(useAppStore((state) => state.library?.groups) ?? []);
  const anyFolder = rows.some((row) => row.id !== NOT_IN_A_FOLDER_ID);
  const shared = all || !anyFolder;
  const chosen = picked ?? (onlyNotInAFolder(rows) ? ALL_UNFILED : NOTHING);
  const toggle = (folderId: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(folderId);
    else next.delete(folderId);
    setPicked(next);
  };
  const allowed = shared
    ? [ALL_SHARED_ID]
    : rows.filter((row) => chosen.has(row.id)).map((row) => row.id);
  /** Back to all, or to the Folders a connection reads now, so connecting it again widens nothing. */
  const reset = (folderIds?: readonly string[]) => {
    const all = folderIds === undefined || folderIds.includes(ALL_SHARED_ID);
    setAll(all);
    setPicked(all ? null : new Set(folderIds));
  };
  return { all, setAll, rows, leftOut, anyFolder, shared, chosen, toggle, allowed, reset };
}

export { useSecretStorage } from "../useSecretStorage";

export function AgentSecretNotice({ state }: { state: ReturnType<typeof useSecretStorage> }) {
  const { storage, accept } = state;
  return (
    <>
      <SecretStorageProblem state={state} />
      {storage && !storage.canSave && <SecretStorageNotice status={storage} onAccept={accept} />}
    </>
  );
}

/** The exact settings-file change and backup paths shown under Details before connecting. */
export function FileChangePreview({
  preview,
  testIdPrefix,
}: {
  preview: AgentSetupPreview;
  testIdPrefix: string;
}) {
  const t = useT();
  return (
    <div data-testid={`${testIdPrefix}-change`} className="flex flex-col gap-1">
      <p className={dialogTextClass}>
        <Slotted
          message={t("agents.connect.fileChange", { path: SLOT })}
          slot={<InlinePath path={preview.path} />}
        />
      </p>
      <details data-testid={`${testIdPrefix}-change-lines`}>
        <summary className="cursor-pointer text-ui leading-5 text-ink-secondary">
          {t("agents.connect.showChange")}
        </summary>
        <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-frame p-2 font-mono text-small leading-[18px] break-all whitespace-pre-wrap text-ink">
          {preview.change}
        </pre>
      </details>
      {preview.backup && (
        <p data-testid={`${testIdPrefix}-backup`} className={dialogTextClass}>
          <Slotted
            message={t("agents.connect.backup", { path: SLOT })}
            slot={<InlinePath path={preview.backup} />}
          />
        </p>
      )}
    </div>
  );
}
