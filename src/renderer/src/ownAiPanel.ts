/**
 * Asking goes to the User's own AI (#3373, #3612, #3767): a Note asks it from its foot, or says
 * there how to connect one (#3764), and ⌘J hands it the Note or the Document in front.
 */
import { create } from "zustand";
import type { AgentPairing, ChatReadiness, Meeting } from "../../core/api";
import {
  agentsToAsk,
  loadConnectedAgents,
  noteAgentsNow,
  preloadAgentsToAsk,
  useAgentsToAsk,
  useConnectedAgentsRead,
  useNoModel,
  useNoteAgentsRead,
  useReadAgentsToAsk,
} from "./askYourAi";
import { askableKeyOf, useAskable } from "./askYourAiStore";
import { useClaudeCodeInstallAvailability } from "./claudeCodeInstall";
import { assistantTabOf, documentsOnScreenOf, groupsMerged } from "./layoutSlice";
import { useAppStore } from "./store";
import { useGroupsMerged } from "./useWindowWidth";

/** Why a request that needs a model set up in IncarnaMind can't run: its own reason when it has one, else that none is set up (#4255). */
export function ownAiNotReady(
  readiness: ChatReadiness | null,
): Extract<ChatReadiness, { ready: false }> {
  if (readiness && !readiness.ready) return readiness;
  return { ready: false, reason: "no-provider" };
}

/** Escapes an id for a CSS attribute selector, tolerating Node test environments without `CSS`. */
const cssEscape = (value: string): string =>
  typeof CSS !== "undefined" ? CSS.escape(value) : value.replace(/["\\]/g, "\\$&");

/** The first action at the foot of a Note none of the User's AIs reads (Move to…, Settings or Connect). */
export function noteConnectOf(mindId: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const id = cssEscape(mindId);
  const f = `[data-testid="note-foot-ask"][data-mind-id="${id}"]`;
  return document.querySelector<HTMLElement>(
    `${f} [data-testid="note-ask-connect"], .example-line[data-mind-id="${id}"] [data-testid="note-ask-connect"], ${f} [data-testid="note-ask-move"], ${f} [data-testid="note-ask-settings"]`,
  );
}

/** Keeps the User's own AIs read for the window: who may be asked, and about what ⌘J asks. */
export function useOwnAiRead(): void {
  useReadAgentsToAsk(null);
  useReadAskedOn();
  useClaudeCodeInstallAvailability();
}

export interface OwnAiPill {
  /** The Note the User is in, which the request names; null on a Document. */
  mindId: string | null;
  /** The Document in front, with no Note on screen. */
  documentId: string | null;
  /** The one connected or used last first. */
  agents: readonly AgentPairing[];
}

/**
 * What ⌘J asks about: the Note the assistant reads, else the Document in front. A Note no
 * connected AI may read gives way to the Document opened beside it, so ⌘J still asks when the User
 * opens one there.
 */
interface AskedOn {
  mindId: string | null;
  documentId: string | null;
}

const NOTHING: AskedOn = { mindId: null, documentId: null };

/** `noteAgents`: the agents that may read `mindId`; null until they are read, when the Note stands. */
const askedOn = (
  mindId: string | null,
  documentId: string | null,
  noteAgents: readonly AgentPairing[] | null,
): AskedOn =>
  mindId !== null && (noteAgents === null || noteAgents.length > 0 || documentId === null)
    ? { mindId, documentId: null }
    : documentId !== null
      ? { mindId: null, documentId }
      : NOTHING;

const askedOnOf = (merged: boolean): AskedOn => {
  const { layout } = useAppStore.getState();
  const tab = assistantTabOf(layout, merged);
  const mindId = tab?.item.kind === "mind" ? tab.item.mindId : null;
  const [documentId = null] = documentsOnScreenOf(layout, merged);
  return askedOn(mindId, documentId, mindId === null ? null : agentsToAsk(mindId));
};

/**
 * An agent IncarnaMind can run in the background, its command line on this computer: a Note it can
 * read has its own input (#3627).
 */
export const runsInBackground = (pairing: AgentPairing, runsHere: readonly string[]): boolean =>
  pairing.client !== null && runsHere.includes(pairing.client);

const pillOf = (
  on: AskedOn,
  agents: readonly AgentPairing[],
  noteAgents: readonly AgentPairing[],
): OwnAiPill | null =>
  (on.mindId !== null || on.documentId !== null) &&
  agents.length > 0 &&
  // The Note's own input asks in its place.
  !(on.mindId !== null && noteAgents.length > 0)
    ? { ...on, agents }
    : null;

/** The Note or Document the pill asks about, followed. */
function useAskedOn(): AskedOn {
  const merged = useGroupsMerged();
  const mindId = useAppStore((state) => {
    const tab = assistantTabOf(state.layout, merged);
    return tab?.item.kind === "mind" ? tab.item.mindId : null;
  });
  const documentId = useAppStore((state) => documentsOnScreenOf(state.layout, merged)[0] ?? null);
  useReadAgentsToAsk(mindId);
  const noteAgents = useConnectedAgentsRead(mindId);
  return askedOn(mindId, documentId, mindId === null ? null : noteAgents);
}

/** Reads the agents of what ⌘J asks about, which `ownAiPillNow` takes from what was read. */
function useReadAskedOn(): void {
  const on = useAskedOn();
  useReadAgentsToAsk(on.mindId, on.documentId ?? undefined);
}

/**
 * Whether who ⌘J should ask hasn't answered yet: either the connected AIs haven't loaded at all,
 * or at least one is connected and the Note or Document in front hasn't answered yet (#1741).
 */
export function askablePendingNow(): boolean {
  const { byMind } = useAskable.getState();
  const all = byMind[""];
  if (all === undefined) return true;
  if (all.length === 0) return false;
  const { layout } = useAppStore.getState();
  const merged = groupsMerged();
  const tab = assistantTabOf(layout, merged);
  const mindId = tab?.item.kind === "mind" ? tab.item.mindId : null;
  const [documentId = null] = documentsOnScreenOf(layout, merged);
  if (mindId !== null && byMind[askableKeyOf(mindId)] === undefined) return true;
  const on = askedOn(mindId, documentId, mindId === null ? null : agentsToAsk(mindId));
  if (on.mindId === null && on.documentId === null) return false;
  return byMind[askableKeyOf(on.mindId, on.documentId ?? undefined)] === undefined;
}

/** Reads now who can be asked, and about what ⌘J asks about. */
export async function readAskedOnNow(): Promise<void> {
  const { layout } = useAppStore.getState();
  const merged = groupsMerged();
  const tab = assistantTabOf(layout, merged);
  const mindId = tab?.item.kind === "mind" ? tab.item.mindId : null;
  const [documentId = null] = documentsOnScreenOf(layout, merged);
  await Promise.all([
    loadConnectedAgents(),
    mindId !== null && preloadAgentsToAsk(mindId),
    documentId !== null && preloadAgentsToAsk(null, documentId),
  ]);
}

interface PickedAgent {
  pairingId: string;
  whenTopId: string;
}

const usePickedPill = create<{ byMind: Readonly<Record<string, PickedAgent>> }>()(() => ({
  byMind: {},
}));

/** Remembers the AI the User picked from a Note's Ask pill menu (#4120). */
export function pickPillAgent(mindId: string, pairingId: string): void {
  const topId = agentsToAsk(mindId)[0]?.id;
  if (!topId) return;
  usePickedPill.setState(({ byMind }) => {
    const next = { ...byMind };
    if (pairingId === topId) delete next[mindId];
    else next[mindId] = { pairingId, whenTopId: topId };
    return { byMind: next };
  });
}

export function clearPickedPillAgents(): void {
  usePickedPill.setState({ byMind: {} });
}

function withPickedFirst(
  agents: readonly AgentPairing[],
  picked: PickedAgent | undefined,
): readonly AgentPairing[] {
  if (!picked || agents[0]?.id !== picked.whenTopId) return agents;
  const chosen = agents.find((each) => each.id === picked.pairingId);
  if (!chosen || chosen.id === agents[0].id) return agents;
  return [chosen, ...agents.filter((each) => each.id !== chosen.id)];
}

/**
 * The Ask pill at the foot of Note `mindId`, which asks their own AI about that Note; null when
 * no AI of theirs can be asked or the Note's own input asks in its place. Each Note on screen has
 * its own, as each has its own input, and none stands over a Document (#3764).
 */
export function useOwnAiPillAt(mindId: string): OwnAiPill | null {
  useReadAgentsToAsk(mindId);
  const agents = useAgentsToAsk(mindId);
  const noteAgents = useNoteAgentsRead(mindId);
  const picked = usePickedPill((state) => state.byMind[mindId]);
  if (noteAgents === null) return null;
  return pillOf({ mindId, documentId: null }, withPickedFirst(agents, picked), noteAgents);
}

/**
 * What ⌘J hands their own AI, read once: the Note the pill asks about, or the Document in front
 * with no Note to ask from, as the viewer's Ask about this names ⌘J.
 */
export function ownAiPillNow(): OwnAiPill | null {
  const on = askedOnOf(groupsMerged());
  const outside = agentsToAsk(on.mindId, on.documentId ?? undefined);
  const picked = on.mindId === null ? undefined : usePickedPill.getState().byMind[on.mindId];
  return pillOf(
    on,
    withPickedFirst(outside, picked),
    on.mindId !== null ? noteAgentsNow(on.mindId) : outside,
  );
}

/**
 * None of the User's AIs reads this Note, disconnected or never
 * given its Folder: its foot says so, with the one way to fix it (#3764).
 */
export function useNoAiForNote(mindId: string): boolean {
  useReadAgentsToAsk(mindId);
  const agents = useConnectedAgentsRead(mindId);
  const noteAgents = useNoteAgentsRead(mindId);
  return agents !== null && noteAgents !== null && agents.length === 0 && noteAgents.length === 0;
}

/**
 * No AI of theirs could read a stopped meeting's Note at Stop, and one can now, given its Folder
 * since: Write notes can ask it. A model set up here answers in its place, as Try again does.
 */
export function useNoteReadSinceStop(meeting: Meeting): boolean {
  const { mindId, kind, fill } = meeting;
  useReadAgentsToAsk(mindId);
  const readers = useConnectedAgentsRead(mindId);
  const noteReaders = useNoteAgentsRead(mindId);
  const noModel = useNoModel();
  const unread =
    kind === "meeting" && fill?.state === "off" && fill.problem?.kind === "no-model" && noModel;
  return (
    unread &&
    fill.problem?.agent !== undefined &&
    ((readers?.length ?? 0) > 0 || (noteReaders?.length ?? 0) > 0)
  );
}

/** None of the User's AIs is connected: nothing offers to ask. */
export function useNoAiConnected(): boolean {
  const agents = useConnectedAgentsRead(null);
  const noteAgents = useNoteAgentsRead(null);
  return agents !== null && noteAgents !== null && agents.length === 0 && noteAgents.length === 0;
}
