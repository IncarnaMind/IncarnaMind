import { useEffect, useState } from "react";
import type { Document } from "../../../core/api";
import { nameInLine } from "../../../shared/naming";
import { newVersionMade } from "../changes";
import { core } from "../core";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import { useLastChecked } from "../lastChecked";
import { currentTabOf } from "../layoutSlice";
import { useAppStore } from "../store";
import { makeInTurn, useUndo } from "../undo";
import { addedActionClass, checkAdded, useAddedDraft } from "./AddedFileActions";
import { ProblemLine } from "./ProblemLine";

const NONE: ReadonlySet<string> = new Set();
const report = (error: unknown) => useAppStore.getState().reportError(error);

export interface NewVersionOffered {
  added: Document;
  older: Document;
}

/**
 * The file the User checked whose corrected draft was just added (#5011), once that draft is read;
 * null for none, and once the draft has a check of its own.
 */
export function useNewVersionOffered(
  ids: ReadonlySet<string> | undefined,
): NewVersionOffered | null {
  const draft = useAddedDraft(ids ?? NONE);
  const only = useAppStore((state) =>
    ids?.size === 1 ? state.documents.find((doc) => ids.has(doc.id)) : undefined,
  );
  const added = only ?? (draft && ids?.has(draft.id) ? draft : undefined);
  const pressed = useLastChecked((last) => last.documentId === added?.id);
  const [older, setOlder] = useState<Document | null>(null);
  const { id, status } = added ?? {};
  useEffect(() => {
    if (id === undefined || status === undefined || pressed) return setOlder(null);
    let current = true;
    core.olderVersionOf(id).then((found) => current && setOlder(found), report);
    return () => {
      current = false;
    };
  }, [id, status, pressed]);
  return added && older ? { added, older } : null;
}

async function makeNewVersion({ added, older }: NewVersionOffered): Promise<void> {
  await makeInTurn(async () => {
    const make = async () => {
      const tab = currentTabOf(useAppStore.getState().layout);
      const reading = tab?.item.kind === "document" && tab.item.documentId === added.id;
      const made = await core.makeNewVersion({ documentId: older.id, addedId: added.id });
      // The draft's own tab closes with it.
      if (reading) await useAppStore.getState().openDocument({ documentId: older.id });
      return made;
    };
    const made = await make();
    useUndo.getState().push(
      newVersionMade(older.name, made, {
        make,
        check: (file) => void checkAdded(file, new Set([file.id])).catch(report),
      }),
    );
  });
}

export function NewVersionOffer({ offered }: { offered: NewVersionOffered }) {
  const t = useT();
  const key = `${offered.added.id}:${offered.older.id}`;
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(null);
  const [busy, setBusy] = useState(false);
  const problem = failed?.key === key ? failed.error : null;
  const whole = t("undo.newVersionOf", { name: offered.older.name });
  const run = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await makeNewVersion(offered);
    } catch (error) {
      setFailed({ key, error });
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="-mb-1 -ml-1 flex flex-col items-start">
      <button
        type="button"
        data-testid="make-new-version"
        aria-label={whole}
        title={whole}
        disabled={busy}
        className={`${addedActionClass} min-w-0 max-w-full truncate`}
        onClick={() => void run()}
      >
        {t("undo.newVersionOf", { name: nameInLine(offered.older.name) })}
      </button>
      {problem !== null && (
        <ProblemLine
          testId="make-new-version-problem"
          className="ml-1 pt-0.5 text-small leading-[18px] text-ink-meta"
        >
          {errorMessage(problem, t)}
        </ProblemLine>
      )}
    </span>
  );
}
