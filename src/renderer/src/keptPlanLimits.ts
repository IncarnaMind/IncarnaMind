/**
 * Why a check stopped at the limit of the User's plan, and when that resets, kept on this computer
 * so closing the app doesn't lose it: until that time, the item's next check, or its removal. Ids
 * and times alone, none of the User's words or the AI's.
 */
import type { AgentPairing } from "../../core/api";
import { isRecord } from "../../shared/record";
import { type AgentAsked, useAgentAsked } from "./askedAgent";
import { core } from "./core";
import { itemOfTarget } from "./fileCheckStore";
import { useAppStore } from "./store";

const KEY = "incarnamind.planLimits";
const MOST = 200;
const ASKED = "mind:";

interface KeptLimit {
  targetId: string;
  /** What was checked; null for a file or a Canvas this window didn't show. */
  item: { kind: "note" | "file" | "canvas"; id: string } | null;
  pairingId: string;
  at: string;
  resetsAt: string;
  ofPlan: boolean;
  marked: boolean;
}

const isKept = (value: unknown): value is KeptLimit =>
  isRecord(value) &&
  [value.targetId, value.pairingId, value.at, value.resetsAt].every(
    (each) => typeof each === "string",
  ) &&
  (value.item === null || (isRecord(value.item) && typeof value.item.id === "string")) &&
  typeof value.ofPlan === "boolean" &&
  typeof value.marked === "boolean";

const toCome = ({ resetsAt }: Pick<KeptLimit, "resetsAt">): boolean =>
  Date.parse(resetsAt) > Date.now();

function read(): KeptLimit[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isKept).filter(toCome) : [];
  } catch {
    return [];
  }
}

function keepOnly(stays: (kept: KeptLimit) => boolean, added: readonly KeptLimit[] = []): void {
  try {
    const next = [...read().filter(stays), ...added].slice(-MOST);
    if (next.length > 0) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    // Not remembered, then: the card says Partly checked, as it did before the reason was kept.
  }
}

function itemOf(targetId: string): KeptLimit["item"] {
  if (!targetId.startsWith("file:")) return { kind: "note", id: targetId };
  const item = itemOfTarget(targetId);
  if (!item) return null;
  return item.kind === "file"
    ? { kind: "file", id: item.documentId }
    : { kind: "canvas", id: item.canvasId };
}

function keptOf(targetId: string, asked: AgentAsked | undefined): KeptLimit | null {
  const problem = asked?.state === "failed" ? asked.problem : undefined;
  const resetsAt = problem?.problem === "plan-limit" ? problem.limit?.resetsAt : undefined;
  if (!asked?.background || resetsAt === undefined || !toCome({ resetsAt })) return null;
  return {
    targetId,
    item: itemOf(targetId),
    pairingId: asked.agent.id,
    at: asked.at,
    resetsAt,
    ofPlan: problem?.limit?.kind === "plan",
    marked: problem?.marked === true,
  };
}

const askedOf = (kept: KeptLimit, agent: AgentPairing): AgentAsked => ({
  agent,
  for: { kind: "check", mindId: kept.targetId },
  copied: false,
  state: "failed",
  at: kept.at,
  seen: true,
  background: true,
  // Said before the app closed: the card waits to be opened.
  toldThere: true,
  problem: {
    problem: "plan-limit",
    limit: { resetsAt: kept.resetsAt, ...(kept.ofPlan && { kind: "plan" }) },
    ...(kept.marked && { marked: true }),
  },
});

function show(kept: KeptLimit, agent: AgentPairing): void {
  const key = `${ASKED}${kept.targetId}`;
  if (useAgentAsked.getState().byKey[key]) return;
  const asked = askedOf(kept, agent);
  useAgentAsked.setState(({ byKey }) => ({ byKey: { ...byKey, [key]: asked } }));
  setTimeout(
    () =>
      useAgentAsked.setState(({ byKey }) => {
        if (byKey[key] !== asked) return { byKey };
        const { [key]: _passed, ...rest } = byKey;
        return { byKey: rest };
      }),
    Math.min(Date.parse(kept.resetsAt) - Date.now(), 2 ** 31 - 1),
  );
}

export function installKeptPlanLimits(): void {
  useAgentAsked.subscribe(({ byKey }, { byKey: before }) => {
    for (const key of new Set([...Object.keys(byKey), ...Object.keys(before)])) {
      if (byKey[key] === before[key] || !key.startsWith(ASKED)) continue;
      const targetId = key.slice(ASKED.length);
      const kept = keptOf(targetId, byKey[key]);
      keepOnly((each) => each.targetId !== targetId, kept ? [kept] : []);
    }
  });
  core.on("documents.removed", (ids) => keepOnly(({ item }) => !item || !ids.includes(item.id)));
  const onlyThere = (kind: "note" | "canvas") => (all: readonly { id: string }[]) => {
    const there = new Set(all.map(({ id }) => id));
    keepOnly(({ item }) => item?.kind !== kind || there.has(item.id));
  };
  core.on("minds.changed", onlyThere("note"));
  core.on("canvases.changed", onlyThere("canvas"));
  if (read().length === 0) return;
  void core.getAgents().then(({ pairings }) => {
    for (const kept of read()) {
      const agent = pairings.find(({ id }) => id === kept.pairingId);
      if (agent) show(kept, agent);
    }
  }, useAppStore.getState().reportError);
}
