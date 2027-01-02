import { useEffect } from "react";
import { create } from "zustand";
import type { AiOutput, AiOutputVersion } from "../../core/api";
import { core } from "./core";
import { logCaught } from "./errorLog";
import { useAppStore } from "./store";

interface AiOutputsState {
  items: readonly AiOutput[];
  loaded: boolean;
  failed: boolean;
  load(options?: { report?: boolean }): Promise<void>;
}

let inFlight = 0;

export const useAiOutputsStore = create<AiOutputsState>((set, get) => ({
  items: [],
  loaded: false,
  failed: false,

  async load(options) {
    if (typeof core.listAiOutputs !== "function") return;
    const seq = ++inFlight;
    try {
      const next = await core.listAiOutputs();
      if (seq !== inFlight) return;
      const prev = get();
      if (
        prev.loaded &&
        !prev.failed &&
        prev.items.length === next.length &&
        (next.length === 0 || JSON.stringify(prev.items) === JSON.stringify(next))
      ) {
        return;
      }
      set({ items: next, loaded: true, failed: false });
    } catch (error) {
      if (seq !== inFlight) return;
      set({ failed: true });
      if (options?.report) useAppStore.getState().reportError(error);
      else logCaught(error);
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
