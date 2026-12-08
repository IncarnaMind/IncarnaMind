/**
 * The assistant for a User who set up no model in IncarnaMind (#3373, #3612, #3767): their own AI
 * is the way to ask, connected or not yet, so its panel is never shown, whatever place was kept,
 * and a Note asks their own AI from its foot, or says there how to connect one (#3764). The one
 * exception is a Conversation they already have, opened to be read: the panel shows it until they
 * fold it. Folded for their AI, it opens as it was once a model is set up.
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { AgentPairing } from "../../core/api";
import {
  agentsToAsk,
  noModel,
  noteAgentsNow,
  useAgentsToAsk,
  useAgentsToAskRead,
  useNoModel,
  useNoteAgents,
  useNoteAgentsRead,
  useReadAgentsToAsk,
} from "./askYourAi";
import { useClaudeCodeInstallAvailability } from "./claudeCodeInstall";
import { assistantTabOf, documentsOnScreenOf, groupsMerged } from "./layoutSlice";
import { useAppStore } from "./store";
import { useGroupsMerged } from "./useWindowWidth";

/** Only their own AI asks for the User: no model in IncarnaMind; null until that is known. */
export function useOwnAiOnly(): boolean | null {
  const known = useAppStore((state) => state.chatReadiness !== null);
  const without = useNoModel();
  return known ? without : null;
}

export const ownAiOnlyNow = (): boolean => noModel();

/** A Conversation the User opened to read, which the panel shows until they fold it. */
const useReading = create<{ reading: boolean }>(() => ({ reading: false }));

export const readConversationForOwnAi = (): void => useReading.setState({ reading: true });

/** The panel is out of sight for a User with only their own AI: no rail, no commands, no keys. */
export function useHiddenForOwnAi(): boolean {
  const only = useOwnAiOnly();
  const reading = useReading((state) => state.reading);
  return only === true && !reading;
}

export const hiddenForOwnAiNow = (): boolean => ownAiOnlyNow() && !useReading.getState().reading;

/**
 * Folds the assistant for a User with only their own AI, unless they are reading a Conversation
 * in it, so a window opened again doesn't show it before their AI is known (#3612), and ends the
 * reading when they fold it; unfolds it again when that ends, if it was folded for that alone.
 */
export function useFoldForOwnAi(): void {
  useReadAgentsToAsk(null);
  useReadAskedOn();
  useClaudeCodeInstallAvailability();
  const only = useOwnAiOnly();
  const reading = useReading((state) => state.reading);
  const place = useAppStore((state) => state.layout?.assistant ?? null);
  useEffect(() => {
    if (only === null || !place) return;
    // Folded by the User, the Conversation they were reading goes out of sight with it.
    if (reading && place.folded) {
      useReading.setState({ reading: false });
      return;
    }
    const { placeAssistant } = useAppStore.getState();
    if (only && !place.folded && !reading) void placeAssistant({ folded: true, foldedBy: "agent" });
    else if (!only && place.folded && place.foldedBy === "agent") {
      void placeAssistant({ folded: false, foldedBy: null });
    }
  }, [only, place, reading]);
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
  hidden: boolean,
  on: AskedOn,
  agents: readonly AgentPairing[],
  noteAgents: readonly AgentPairing[],
): OwnAiPill | null =>
  hidden &&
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
  const noteAgents = useAgentsToAskRead(mindId);
  return askedOn(mindId, documentId, mindId === null ? null : noteAgents);
}

/** Reads the agents of what ⌘J asks about, which `ownAiPillNow` takes from what was read. */
function useReadAskedOn(): void {
  const on = useAskedOn();
  useReadAgentsToAsk(on.mindId, on.documentId ?? undefined);
}

/** Whether ⌘J asks the User's own AI, as `ownAiPillNow` reads it, followed. */
export function useKeyAsksOwnAi(): boolean {
  const hidden = useHiddenForOwnAi();
  const on = useAskedOn();
  const outside = useAgentsToAsk(on.mindId, on.documentId ?? undefined);
  const hosted = useNoteAgents(on.mindId);
  return pillOf(hidden, on, outside, on.mindId !== null ? hosted : outside) !== null;
}

/**
 * The Ask pill at the foot of Note `mindId`, which asks their own AI about that Note, with the
 * panel out of sight for a User with only their own AI; null otherwise. Each Note on screen has
 * its own, as each has its own input, and none stands over a Document (#3764).
 */
export function useOwnAiPillAt(mindId: string): OwnAiPill | null {
  const hidden = useHiddenForOwnAi();
  useReadAgentsToAsk(mindId);
  return pillOf(
    hidden,
    { mindId, documentId: null },
    useAgentsToAsk(mindId),
    useNoteAgents(mindId),
  );
}

/**
 * What ⌘J hands their own AI, read once: the Note the pill asks about, or the Document in front
 * with no Note to ask from, as the viewer's Ask about this names ⌘J.
 */
export function ownAiPillNow(): OwnAiPill | null {
  const on = askedOnOf(groupsMerged());
  const outside = agentsToAsk(on.mindId, on.documentId ?? undefined);
  return pillOf(
    hiddenForOwnAiNow(),
    on,
    outside,
    on.mindId !== null ? noteAgentsNow(on.mindId) : outside,
  );
}

/**
 * With only their own AI as the way to ask, none of theirs reads this Note, disconnected or never
 * given its Folder: its foot says so, with the one way to fix it (#3764).
 */
export function useNoAiForNote(mindId: string): boolean {
  const only = useOwnAiOnly();
  useReadAgentsToAsk(mindId);
  const agents = useAgentsToAskRead(mindId);
  const noteAgents = useNoteAgentsRead(mindId);
  return (
    only === true &&
    agents !== null &&
    noteAgents !== null &&
    agents.length === 0 &&
    noteAgents.length === 0
  );
}

/** With only their own AI as the way to ask, none of theirs is connected: nothing offers to ask. */
export function useNoAiConnected(): boolean {
  const only = useOwnAiOnly();
  const agents = useAgentsToAskRead(null);
  const noteAgents = useNoteAgentsRead(null);
  return (
    only === true &&
    agents !== null &&
    noteAgents !== null &&
    agents.length === 0 &&
    noteAgents.length === 0
  );
}

/**
 * Combines hosted in-app AI pairings (e.g. turned on from Settings › AI) with external MCP
 * pairings, hosted first and deduplicated by id; null until both reads have settled.
 */
export function mergeConnectedAgents(
  external: readonly AgentPairing[] | null,
  hosted: readonly AgentPairing[] | null,
): readonly AgentPairing[] | null {
  if (external === null || hosted === null) return null;
  if (hosted.length === 0) return external;
  if (external.length === 0) return hosted;
  const seen = new Set(hosted.map((each) => each.id));
  return [...hosted, ...external.filter((each) => !seen.has(each.id))];
}

/** Every AI app connected for `mindId` (or at all when null), both hosted in-app and external. */
export function useConnectedAiRead(mindId: string | null): readonly AgentPairing[] | null {
  const external = useAgentsToAskRead(mindId);
  const hosted = useNoteAgentsRead(mindId);
  return useMemo(() => mergeConnectedAgents(external, hosted), [external, hosted]);
}
