import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import type { ItemVersion, ItemVersionList, VersionTarget } from "../../../../core/api";
import { core } from "../../core";
import { logCaught } from "../../errorLog";
import { languageNow } from "../../i18n";
import { useAppStore } from "../../store";
import { makeInTurn, UndoRefused, useUndo } from "../../undo";
import { forget as forgetDeckHandVersions } from "../../viewer/slides/handVersions";
import { versionTitle } from "./versionLabels";

export interface ViewingVersion {
  target: VersionTarget;
  version: ItemVersion;
  numbered: boolean;
  totalVersions: number;
  comparing: boolean;
}

interface VersionViewStore {
  /** Active read-only version being viewed inside each tab, keyed by tabId. */
  byTab: Readonly<Record<string, ViewingVersion>>;
  /** Signal counter per tabId incremented by ⌘K "Versions" to open that tab's version list. */
  openSignal: Readonly<Record<string, number>>;
  open(
    tabId: string,
    target: VersionTarget,
    version: ItemVersion,
    numbered: boolean,
    totalVersions: number,
  ): void;
  close(tabId: string): void;
  toggleCompare(tabId: string): void;
  updateVersion(tabId: string, version: ItemVersion): void;
  requestOpen(tabId: string): void;
  consumeOpen(tabId: string): void;
}

export const useVersionView = create<VersionViewStore>()((set) => ({
  byTab: {},
  openSignal: {},
  open: (tabId, target, version, numbered, totalVersions) =>
    set((state) => ({
      byTab: {
        ...state.byTab,
        [tabId]: { target, version, numbered, totalVersions, comparing: false },
      },
    })),
  close: (tabId) =>
    set((state) => {
      if (!(tabId in state.byTab)) return state;
      const { [tabId]: _, ...rest } = state.byTab;
      return { byTab: rest };
    }),
  toggleCompare: (tabId) =>
    set((state) => {
      const current = state.byTab[tabId];
      if (!current) return state;
      return {
        byTab: { ...state.byTab, [tabId]: { ...current, comparing: !current.comparing } },
      };
    }),
  updateVersion: (tabId, version) =>
    set((state) => {
      const current = state.byTab[tabId];
      if (!current) return state;
      return { byTab: { ...state.byTab, [tabId]: { ...current, version } } };
    }),
  requestOpen: (tabId) =>
    set((state) => ({
      openSignal: { ...state.openSignal, [tabId]: (state.openSignal[tabId] ?? 0) + 1 },
    })),
  consumeOpen: (tabId) =>
    set((state) => {
      if (!(tabId in state.openSignal)) return state;
      const { [tabId]: _, ...rest } = state.openSignal;
      return { openSignal: rest };
    }),
}));

const versionListCache = new Map<string, ItemVersionList>();

function versionKey(kind: VersionTarget["kind"], id: string): string {
  return `${kind}:${id}`;
}

/** Preloads an item's version list so `VersionChip` renders on first paint without shifting controls (#5269). */
export async function preloadItemVersions(target: VersionTarget): Promise<void> {
  try {
    const loaded = await core.listVersions(target);
    versionListCache.set(versionKey(target.kind, target.id), loaded);
  } catch (error) {
    logCaught(error);
  }
}

/** Loads and stays subscribed to the unified version list for a Note, Canvas, or Document. */
export function useItemVersions(target: VersionTarget | null): {
  list: ItemVersionList | null;
  loading: boolean;
  problem: unknown | null;
  reload(userAsked?: boolean): void;
} {
  const kind = target?.kind ?? null;
  const id = target?.id ?? null;
  const key = kind && id ? versionKey(kind, id) : null;
  const [list, setList] = useState<ItemVersionList | null>(() =>
    key ? (versionListCache.get(key) ?? null) : null,
  );
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<unknown | null>(null);

  const load = useCallback(
    (userAsked = false) => {
      if (!kind || !id) {
        setList(null);
        setProblem(null);
        return;
      }
      const cached = versionListCache.get(versionKey(kind, id));
      if (cached) setList(cached);
      let active = true;
      setLoading(true);
      if (userAsked) setProblem(null);
      core
        .listVersions({ kind, id })
        .then(
          (loaded) => {
            versionListCache.set(versionKey(kind, id), loaded);
            if (active) {
              setList(loaded);
              setProblem(null);
            }
          },
          (error: unknown) => {
            logCaught(error);
            if (active && userAsked) setProblem(error);
          },
        )
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
      };
    },
    [kind, id],
  );

  useEffect(() => {
    const cancel = load();
    if (!kind || !id) return cancel;
    const stopVersions = core.on("versions.changed", (event) => {
      if (event.target.kind === kind && event.target.id === id) load();
    });
    const stopCanvases =
      kind === "canvas" ? core.on("canvases.changed", () => load()) : () => undefined;
    const stopDoc =
      kind === "document"
        ? core.on("document.status", (doc) => {
            if (doc.id === id) load();
          })
        : () => undefined;
    const stopCheckDoc =
      kind === "canvas" || kind === "document"
        ? core.on("checkDoc.changed", (event) => {
            const match =
              (kind === "canvas" && event.of.kind === "canvas" && event.of.canvasId === id) ||
              (kind === "document" && event.of.kind === "file" && event.of.documentId === id);
            if (match) load();
          })
        : () => undefined;
    return () => {
      cancel?.();
      stopVersions();
      stopCanvases();
      stopDoc();
      stopCheckDoc();
    };
  }, [kind, id, load]);

  return { list, loading, problem, reload: load };
}

/**
 * Puts back an earlier version for any kind of item, pushing a shared `useUndo` step so ⌘Z undoes
 * and redoes it without deleting any version.
 */
export function putBackItemVersion(
  target: VersionTarget,
  version: ItemVersion,
  numbered: boolean,
  onDone?: () => void,
): Promise<void> {
  const isDeck =
    target.kind === "document" &&
    useAppStore.getState().documents.some((doc) => doc.id === target.id && doc.kind === "pptx");
  const afterPutBack = () => {
    if (target.kind === "document") forgetDeckHandVersions(target.id);
  };
  const refused = () => new UndoRefused((t) => t("viewer.deck.undoRefused"), null);
  return makeInTurn(async () => {
    const result = await core.putBackVersion(target, version.id);
    afterPutBack();
    const at = new Date();
    const lang = languageNow();
    const checkedLeftOut = result.checkedLeftOut ?? 0;
    let beforeId = result.beforeVersionId;
    let currentHash = result.contentHash;
    const restoredId = result.restoredVersionId;
    useUndo.getState().push({
      said: (t) => {
        const label = versionTitle({ ...version, current: false }, numbered, lang, t, at);
        if (checkedLeftOut === 0) return t("versions.putBack.done", { version: label });
        return t(
          checkedLeftOut === 1 ? "versions.putBack.leftOut.one" : "versions.putBack.leftOut.other",
          { version: label, count: checkedLeftOut },
        );
      },
      name: (t) => t("versions.putBack.name"),
      undo: async () => {
        const call = currentHash
          ? core.putBackVersion(target, beforeId, { expectedHash: currentHash })
          : core.putBackVersion(target, beforeId);
        const undone = await call.catch((error: unknown) => {
          if (isDeck) {
            console.error("Putting the deck back couldn't be undone.", error);
            throw refused();
          }
          throw error;
        });
        beforeId = undone.beforeVersionId;
        currentHash = undone.contentHash;
        afterPutBack();
      },
      redo: async () => {
        const call = currentHash
          ? core.putBackVersion(target, restoredId, { expectedHash: currentHash })
          : core.putBackVersion(target, restoredId);
        const redone = await call.catch((error: unknown) => {
          if (isDeck) {
            console.error("Putting the deck back couldn't be done again.", error);
            throw refused();
          }
          throw error;
        });
        beforeId = redone.beforeVersionId;
        currentHash = redone.contentHash;
        afterPutBack();
      },
    });
    onDone?.();
  });
}

/** Names or clears a Note version's name, in turn with Undo/Redo (#1933). */
export function renameItemVersion(
  target: VersionTarget,
  versionId: string,
  name: string | null,
): Promise<boolean> {
  return makeInTurn(async () => {
    try {
      const {
        versionId: resolvedId,
        name: saved,
        was,
      } = await core.renameVersion(target, versionId, name);
      if (saved === was) return true;
      useUndo.getState().push({
        said: (t) =>
          saved !== null ? t("versions.name.saved", { name: saved }) : t("versions.name.cleared"),
        undo: async () => {
          await core.renameVersion(target, resolvedId, was);
        },
        redo: async () => {
          await core.renameVersion(target, resolvedId, saved);
        },
      });
      return true;
    } catch (error) {
      useAppStore.getState().reportError(error);
      return false;
    }
  });
}
