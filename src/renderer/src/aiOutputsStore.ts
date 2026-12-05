import { useEffect } from "react";
import { create } from "zustand";
import type { AiOutput, AiOutputVersion } from "../../core/api";
import { core } from "./core";
import { useAppStore } from "./store";

export interface ConversationArtifactPreviewTarget {
  outputId: string;
  version: number | null;
}

interface AiOutputsState {
  items: readonly AiOutput[];
  loaded: boolean;
  failed: boolean;
  conversationPreview: ConversationArtifactPreviewTarget | null;
  load(options?: { report?: boolean }): Promise<void>;
  openConversationPreview(outputId: string, version: number | null): void;
  closeConversationPreview(): void;
}

let inFlight = 0;

export const useAiOutputsStore = create<AiOutputsState>((set, get) => ({
  items: [],
  loaded: false,
  failed: false,
  conversationPreview: null,

  async load(options) {
    if (typeof core.listAiOutputs !== "function") return;
    const seq = ++inFlight;
    try {
      const next = await core.listAiOutputs();
      if (seq !== inFlight) return;
      set({ items: next, loaded: true, failed: false });
    } catch (error) {
      if (seq !== inFlight) return;
      set({ failed: true });
      if (options?.report) useAppStore.getState().reportError(error);
    }
  },

  openConversationPreview(outputId, version) {
    set({ conversationPreview: { outputId, version } });
    const state = get();
    const hasOutput = state.items.some((each) => each.id === outputId);
    const hasVersion =
      version === null ||
      state.items
        .find((each) => each.id === outputId)
        ?.versions.some((each) => each.version === version);
    if (!state.loaded || !hasOutput || !hasVersion) {
      void state.load();
    }
  },

  closeConversationPreview() {
    if (get().conversationPreview !== null) {
      set({ conversationPreview: null });
    }
  },
}));

let subscribers = 0;
let stopCore: (() => void) | null = null;

function subscribeCore(): () => void {
  subscribers += 1;
  if (subscribers === 1 && typeof core.on === "function") {
    const refresh = () => {
      void useAiOutputsStore.getState().load();
    };
    const stops = [
      core.on("aiOutputs.changed", refresh),
      core.on("canvases.changed", refresh),
      core.on("minds.changed", refresh),
      core.on("agents.noteConversationsChanged", refresh),
      core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") refresh();
      }),
      core.on("document.status", refresh),
      core.on("documents.renamed", refresh),
      core.on("documents.removed", refresh),
    ];
    stopCore = () => {
      for (const stop of stops) stop();
      stopCore = null;
    };
  }
  return () => {
    subscribers = Math.max(0, subscribers - 1);
    if (subscribers === 0 && stopCore) {
      stopCore();
    }
  };
}

/** Keeps `useAiOutputsStore` loaded and live-updated while any consumer is mounted. */
export function useAiOutputsSubscription(options?: { report?: boolean }): void {
  const report = options?.report ?? false;
  useEffect(() => {
    const stop = subscribeCore();
    void useAiOutputsStore.getState().load({ report });
    return stop;
  }, [report]);
}

/** Resolves a requested 1-based version on `item`, falling back to its latest version. */
export function resolveOutputVersion(
  item: AiOutput,
  requested: number | null | undefined,
): AiOutputVersion | null {
  if (item.versions.length === 0) return null;
  if (typeof requested === "number") {
    const exact = item.versions.find((each) => each.version === requested);
    if (exact) return exact;
  }
  return item.versions.at(-1) ?? null;
}

/** One entry per item made or changed by `turnId`, carrying the version created in that turn. */
export function outputsForTurn(
  items: readonly AiOutput[],
  turnId: string,
): { output: AiOutput; version: AiOutputVersion }[] {
  if (!turnId) return [];
  const entries: { output: AiOutput; version: AiOutputVersion }[] = [];
  for (const output of items) {
    let matched: AiOutputVersion | null = null;
    for (const version of output.versions) {
      if (version.turnId === turnId) matched = version;
    }
    if (matched) entries.push({ output, version: matched });
  }
  entries.sort(
    (a, b) =>
      a.version.createdAt.localeCompare(b.version.createdAt) ||
      a.output.id.localeCompare(b.output.id),
  );
  return entries;
}
