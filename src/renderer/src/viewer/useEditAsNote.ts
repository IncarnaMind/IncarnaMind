/**
 * Edit as a note (#4956), from a checked Word file's card and from ⌘K: opens the Note that holds
 * the file's text with every result on its sentence, or says in the card that the file has changed.
 * Check it as a note does the same where the User's AI checks only Notes, and then checks the Note.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import type { CheckItem } from "../../../core/api";
import { useViewerHandle } from "../commands/handles";
import { useTabPlace } from "../components/tabs/tabItems";
import { core } from "../core";
import { clearPendingClaimInMind, requestOpenClaimInMind } from "../editor/showClaimCard";
import { translateNow } from "../i18n";
import { openCardOf } from "../itemCard";
import { itemKey } from "../itemCheck";
import { startCheckAsking } from "../mindCheck";
import { useNotices } from "../notices";
import { useAppStore } from "../store";
import { refusalKey } from "../wordImport";

type FileItem = Extract<CheckItem, { kind: "file" }>;

/** The files that were not what their check read any more, by `itemKey`: a new version draws its viewer anew. */
const useChangedFiles = create<Readonly<Record<string, true>>>(() => ({}));

export const useFileChanged = (key: string): boolean =>
  useChangedFiles((changed) => changed[key] === true);

export const forgetFileChanged = (key: string): void =>
  useChangedFiles.setState(({ [key]: _changed, ...rest }) => rest, true);

/** The notice a file's last try left, by `itemKey`: the next try answers it, from a tab opened anew too. */
const noticeOf = new Map<string, number>();

/** Checks a Note made from a file, or leaves it to say how its own check stands. */
async function checkIfWaiting(mindId: string): Promise<void> {
  const [state] = await core.checkStates([{ kind: "note", mindId }]);
  if (state?.kind === "not-checked" || (state?.kind === "checked" && state.partly)) {
    await startCheckAsking(mindId);
  }
}

/** `item`: the file as its tab shows it; `version`: the version its check read; null, not offered. */
export function useEditAsNote(
  item: CheckItem,
  version: string | null,
  {
    name,
    onOpened,
    check = false,
    registerHandle = true,
  }: { name: string; onOpened(): void; check?: boolean; registerHandle?: boolean },
): { run(checkId?: string): void; working: boolean } | null {
  const [working, setWorking] = useState(false);
  const tabId = useTabPlace()?.tabId;
  const file: FileItem | null =
    item.kind === "file" && version !== null ? { ...item, contentHash: version } : null;
  const latest = useRef({ file, item, name, onOpened, check, tabId });
  latest.current = { file, item, name, onOpened, check, tabId };

  const run = useCallback((checkId?: string) => {
    const now = latest.current;
    const { file: checked } = now;
    if (!checked) return;
    setWorking(true);
    const key = itemKey(now.item);
    const left = noticeOf.get(key);
    if (left !== undefined) useNotices.getState().dismissError(left);
    noticeOf.delete(key);
    const report = (error: unknown) => {
      useNotices.getState().showError(error);
      const shown = useNotices.getState().errors.at(-1);
      if (shown) noticeOf.set(key, shown.id);
    };
    void (async () => {
      const store = useAppStore.getState();
      try {
        const made = await core.editFileAsNote(checked);
        if (made.kind === "refused") {
          report(new Error(translateNow(refusalKey(made.refusal), { name: now.name })));
        } else if (made.kind === "changed") {
          now.onOpened();
          useChangedFiles.setState({ [key]: true });
          openCardOf(now.item);
        } else {
          now.onOpened();
          const targetCheck = typeof checkId === "string" && checkId !== "" ? checkId : undefined;
          if (targetCheck) requestOpenClaimInMind(made.mind.id, targetCheck);
          const sameTab =
            now.tabId &&
            useAppStore
              .getState()
              .layout?.groups.some((group) =>
                group.tabs.some(
                  (tab) =>
                    tab.id === now.tabId &&
                    tab.item.kind === "document" &&
                    tab.item.documentId === checked.documentId,
                ),
              )
              ? now.tabId
              : undefined;
          const shown = await store.showNewMind(made.mind, undefined, sameTab);
          if (!shown && targetCheck) clearPendingClaimInMind(made.mind.id);
          if (shown && now.check) await checkIfWaiting(made.mind.id);
        }
      } catch (error) {
        report(error);
      } finally {
        setWorking(false);
      }
    })();
  }, []);

  const offered = file !== null;
  useViewerHandle(
    check ? "checkAsNote" : "editAsNote",
    useMemo(
      () => (registerHandle && offered && !working ? { run: () => run() } : null),
      [registerHandle, offered, working, run],
    ),
  );
  return useMemo(() => (offered ? { run, working } : null), [offered, run, working]);
}
