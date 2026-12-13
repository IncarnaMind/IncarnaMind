/**
 * The assistant for a User who set up no model in IncarnaMind (#3373, #3612, #3767): their own AI
 * is the way to ask, connected or not yet, so its panel is never shown, whatever place was kept,
 * and a Note asks their own AI from its foot, or says there how to connect one (#3764). The one
 * exception is a Conversation they already have, opened to be read: the panel shows it until they
 * fold it. Folded for their AI, it opens as it was once a model is set up.
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { AgentPairing, ChatReadiness } from "../../core/api";
import {
  agentsToAsk,
  noModel,
  noteAgentsNow,
  useAgentsToAsk,
  useConnectedAgentsRead,
  useNoModel,
  useNoteAgents,
  useNoteAgentsRead,
  useReadAgentsToAsk,
} from "./askYourAi";
import { useClaudeCodeInstallAvailability } from "./claudeCodeInstall";
import { assistantTabOf, documentsOnScreenOf, groupsMerged } from "./layoutSlice";
import { useAppStore } from "./store";
import { useGroupsMerged } from "./useWindowWidth";

/**
 * Test-only switch (#4255): in test builds launched with `--incarnamind-test-assistant-panel`,
 * specs that exercise the retired right-hand assistant panel still see it as before. In every
 * real build (`MODE !== "test"`) this compiles to `false` so no profile ever sees the old panel.
 */
export const legacyAssistantPanelAllowed = (): boolean =>
  import.meta.env.MODE === "test" &&
  typeof window !== "undefined" &&
  new URLSearchParams(window.location?.search ?? "").has("testAssistantPanel");

/** Only their own AI asks for the User: always true unless the test-only panel switch is on (#4255). */
export function useOwnAiOnly(): boolean | null {
  const known = useAppStore((state) => state.chatReadiness !== null);
  const without = useNoModel();
  if (!legacyAssistantPanelAllowed()) return true;
  return known ? without : null;
}

export const ownAiOnlyNow = (): boolean => (!legacyAssistantPanelAllowed() ? true : noModel());

/** Readiness shown when asking needs an AI: uses chatReadiness when not ready, else no-provider in own-AI-only mode (#4255). */
export function ownAiNotReady(
  readiness: ChatReadiness | null,
): Extract<ChatReadiness, { ready: false }> | null {
  if (readiness && !readiness.ready) return readiness;
  return ownAiOnlyNow() ? { ready: false, reason: "no-provider" } : null;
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

/** A Conversation the User opened to read, which the panel shows until they fold it. */
const useReading = create<{ reading: boolean }>(() => ({ reading: false }));

export const readConversationForOwnAi = (): void => {
  if (!legacyAssistantPanelAllowed()) return;
  useReading.setState({ reading: true });
};

/** The panel is out of sight for every real profile (and for no-model profiles in panel specs). */
export function useHiddenForOwnAi(): boolean {
  const only = useOwnAiOnly();
  const reading = useReading((state) => state.reading);
  if (!legacyAssistantPanelAllowed()) return true;
  return only === true && !reading;
}

export const hiddenForOwnAiNow = (): boolean =>
  !legacyAssistantPanelAllowed() ? true : ownAiOnlyNow() && !useReading.getState().reading;

/**
 * Keeps own-AI agents read for the window; when the test-only panel switch is on, also folds the
 * assistant for a User with only their own AI unless reading a Conversation (#3612).
 */
export function useFoldForOwnAi(): void {
  useReadAgentsToAsk(null);
  useReadAskedOn();
  useClaudeCodeInstallAvailability();
  const only = useOwnAiOnly();
  const reading = useReading((state) => state.reading);
  const place = useAppStore((state) => state.layout?.assistant ?? null);
  useEffect(() => {
    if (!legacyAssistantPanelAllowed()) return;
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
  const noteAgents = useConnectedAgentsRead(mindId);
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
  const agents = useConnectedAgentsRead(mindId);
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
  const agents = useConnectedAgentsRead(null);
  const noteAgents = useNoteAgentsRead(null);
  return (
    only === true &&
    agents !== null &&
    noteAgents !== null &&
    agents.length === 0 &&
    noteAgents.length === 0
  );
}
