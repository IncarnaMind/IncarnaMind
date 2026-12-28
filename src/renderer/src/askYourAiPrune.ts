import type { AgentPairing, AgentSettings } from "../../core/api";
import { NO_AGENTS, nextReadSeq, readSeqByKey, useAskable } from "./askYourAiStore";
import { core } from "./core";
import { pruneDisconnectedMissingPrograms } from "./noteAskMissing";

const keepLiveByKey = (
  held: Readonly<Record<string, readonly AgentPairing[]>>,
  liveIds: ReadonlySet<string>,
): Readonly<Record<string, readonly AgentPairing[]>> => {
  let changed = false;
  const next: Record<string, readonly AgentPairing[]> = {};
  for (const [key, list] of Object.entries(held)) {
    const filtered = liveIds.size === 0 ? NO_AGENTS : list.filter((each) => liveIds.has(each.id));
    const kept =
      filtered.length === list.length ? list : filtered.length === 0 ? NO_AGENTS : filtered;
    if (kept !== list) changed = true;
    next[key] = kept;
  }
  return changed ? next : held;
};

/**
 * Drops disconnected AIs (or all AIs when disabled) from cached askable lists and retained
 * missing-program pills immediately on `agents.changed`, and invalidates in-flight reads so
 * failed or stale reads never restore them.
 */
export function pruneOnAgentsChanged(next?: Pick<AgentSettings, "enabled" | "pairings">): void {
  if (!next || !Array.isArray(next.pairings)) return;
  const liveIds = next.enabled ? new Set(next.pairings.map((each) => each.id)) : new Set<string>();
  for (const key of readSeqByKey.keys()) nextReadSeq(key);
  useAskable.setState((held) => {
    const byMind = keepLiveByKey(held.byMind, liveIds);
    const noteByMind = keepLiveByKey(held.noteByMind, liveIds);
    const connectedByMind = keepLiveByKey(held.connectedByMind, liveIds);
    const fallbackNoteByMind = keepLiveByKey(held.fallbackNoteByMind, liveIds);
    return byMind === held.byMind &&
      noteByMind === held.noteByMind &&
      connectedByMind === held.connectedByMind &&
      fallbackNoteByMind === held.fallbackNoteByMind
      ? held
      : { byMind, noteByMind, connectedByMind, fallbackNoteByMind };
  });
  pruneDisconnectedMissingPrograms(liveIds);
}

let subscribedOn: unknown = null;

/** Keeps `useAskable` pruned on `agents.changed` even while no Note input is mounted. */
export function ensureAgentsChangedPruned(): void {
  if (typeof core.on !== "function" || subscribedOn === core.on) return;
  subscribedOn = core.on;
  core.on("agents.changed", pruneOnAgentsChanged);
}
