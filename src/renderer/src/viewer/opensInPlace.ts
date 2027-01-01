import { useEffect } from "react";
import { create } from "zustand";
import type { FileCheckView } from "../fileCheck";
import type { ListKind } from "./FileCheckList";

/** Whether the file's own text has each result beside it. */
export const marksBesideText = (kind: ListKind): boolean =>
  kind === "word" || kind === "pdf" || kind === "web";

/** Whether the file itself opens a result's card: not a Canvas or plain text, nor a workbook checked before its cells kept their addresses. */
export const opensInPlace = (kind: ListKind, { verification }: FileCheckView): boolean =>
  marksBesideText(kind) ||
  kind === "deck" ||
  (kind === "workbook" && !!verification?.workbook?.cells);

/** The tabs whose file is too large to draw: its check's results have no place there to go to. */
const useTabs = create<{ tabs: ReadonlySet<string> }>(() => ({ tabs: new Set() }));

export const useNotDrawn = (tabId: string): boolean => useTabs(({ tabs }) => tabs.has(tabId));

/** Says, while it is mounted, that `tabId`'s file isn't drawn. */
export function useSaysNotDrawn(tabId: string | null | undefined): void {
  useEffect(() => {
    if (!tabId) return;
    useTabs.setState(({ tabs }) => ({ tabs: new Set([...tabs, tabId]) }));
    return () =>
      useTabs.setState(({ tabs }) => ({ tabs: new Set([...tabs].filter((id) => id !== tabId)) }));
  }, [tabId]);
}
