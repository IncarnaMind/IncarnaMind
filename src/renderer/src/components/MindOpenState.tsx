import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import { openMindCopy } from "../mindCopies";
import { showMindSaveNotice } from "../mindSaveRetry";
import { holdTabCopy, type TabCopy, tabCopyNow } from "../tabCopies";
import { ViewerMessage } from "../viewer/ViewerMessage";

/**
 * Opens and holds a Mind's Yjs copy for an editor, distinguishing an open failure (shown inline
 * with Try again where the page would be) from a later save failure (shown as one notice that
 * clears once the edit lands).
 */
export function useMindDocument(
  mindId: string,
  tabId: string | undefined,
  whenUnavailable: () => void,
): { opened: TabCopy | null; openError: unknown | null; retry(): void } {
  const [opened, setOpened] = useState<TabCopy | null>(() =>
    tabId ? tabCopyNow(tabId, mindId) : null,
  );
  const [openError, setOpenError] = useState<unknown | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setOpenError(null);
    setAttempt((count) => count + 1);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` retries opening the Note.
  useEffect(() => {
    let isOpen = tabId ? tabCopyNow(tabId, mindId) !== null : false;
    let clearNotice: (() => void) | null = null;
    const clearSaveNotice = () => {
      clearNotice?.();
      clearNotice = null;
    };
    const onOpened = (copy: TabCopy) => {
      isOpen = true;
      setOpenError(null);
      setOpened(copy);
    };
    const failed = (error: unknown) => {
      if (!isOpen) {
        whenUnavailable();
        setOpenError(error);
        return;
      }
      clearSaveNotice();
      clearNotice = showMindSaveNotice(error);
    };
    if (tabId) return holdTabCopy(tabId, mindId, onOpened, failed);
    const close = openMindCopy(mindId, (copy) => onOpened({ copy, history: null }), failed, {
      onRecovered: clearSaveNotice,
    });
    return () => {
      close();
      setOpened(null);
    };
  }, [mindId, tabId, whenUnavailable, attempt]);

  return { opened, openError, retry };
}

/** Problem shown in place of a Note tab whose `openMind` failed, in the same shape as a Document tab. */
export function MindOpenProblem({ error, retry }: { error: unknown; retry(): void }) {
  const t = useT();
  return (
    <ViewerMessage
      tone="error"
      action={{ label: t("library.fix.retry"), testId: "viewer-retry", onClick: retry }}
    >
      {errorMessage(error, t)}
    </ViewerMessage>
  );
}
