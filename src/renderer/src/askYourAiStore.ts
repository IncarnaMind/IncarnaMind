import { create } from "zustand";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  type LibraryGroup,
  type SearchScope,
} from "../../core/api";
import type { ErrorWording } from "../../core/errors";
import type { MessageKey } from "../../shared/i18n";
import { foldersReached } from "./agentFolders";

export const NO_AGENTS: readonly AgentPairing[] = [];
const NO_CLIENTS: readonly string[] = [];

/** The key of the agents for no Note: a question in the assistant with none in focus. */
export const askableKeyOf = (mindId: string | null, documentId?: string) =>
  documentId ? `${mindId}/${documentId}` : (mindId ?? "");

/**
 * What was held when a read finds the same: a Note's every mark and line shows the agents and the
 * requests, and a new list each time they are read again drew them all again (#3943).
 */
export const sameAsHeld = <T>(held: T, read: T): T =>
  JSON.stringify(held) === JSON.stringify(read) ? held : read;

/**
 * Combines hosted in-app AI pairings (e.g. switched on from Settings › AI) with external MCP
 * pairings, hosted first and deduplicated by id.
 */
export function mergeConnectedAgents(
  external: readonly AgentPairing[],
  hosted: readonly AgentPairing[],
): readonly AgentPairing[] {
  if (hosted.length === 0) return external;
  if (external.length === 0) return hosted;
  const seen = new Set(hosted.map((each) => each.id));
  return [...hosted, ...external.filter((each) => !seen.has(each.id))];
}

const filterByRunsHere = (
  agents: readonly AgentPairing[],
  runsHere: readonly string[],
): readonly AgentPairing[] => {
  if (agents.length === 0 || runsHere.length === 0) return NO_AGENTS;
  const filtered = agents.filter((each) => each.client !== null && runsHere.includes(each.client));
  return filtered.length === 0 ? NO_AGENTS : filtered;
};

const rebuildFallbackNote = (
  byMind: Readonly<Record<string, readonly AgentPairing[]>>,
  runsHere: readonly string[],
  held: Readonly<Record<string, readonly AgentPairing[]>>,
): Readonly<Record<string, readonly AgentPairing[]>> => {
  const next: Record<string, readonly AgentPairing[]> = {};
  for (const [key, agents] of Object.entries(byMind)) {
    next[key] = sameAsHeld(held[key] ?? NO_AGENTS, filterByRunsHere(agents, runsHere));
  }
  return next;
};

const mergeForKey = (
  held: Readonly<Record<string, readonly AgentPairing[]>>,
  key: string,
  external: readonly AgentPairing[] | undefined,
  hosted: readonly AgentPairing[] | undefined,
): Readonly<Record<string, readonly AgentPairing[]>> => {
  if (external === undefined || hosted === undefined) return held;
  const merged = sameAsHeld(held[key] ?? NO_AGENTS, mergeConnectedAgents(external, hosted));
  return merged === held[key] ? held : { ...held, [key]: merged };
};

export const useAskable = create<{
  byMind: Readonly<Record<string, readonly AgentPairing[]>>;
  /** Hosted Note candidates by mindId ("" for any Note), already filtered by core availability. */
  noteByMind: Readonly<Record<string, readonly AgentPairing[]>>;
  /** Merged hosted + external connected agents per key, cached with referential stability. */
  connectedByMind: Readonly<Record<string, readonly AgentPairing[]>>;
  /** Fallback for partial test proxies that omit `listNoteAgents`, derived from `byMind` + `runsHere`. */
  fallbackNoteByMind: Readonly<Record<string, readonly AgentPairing[]>>;
  /** True once `core.listNoteAgents` has answered with an array (false on partial test proxies). */
  noteAgentsKnown: boolean;
  /** The User's own command-line AIs that can run here in the background, as last read. */
  runsHere: readonly string[];
  /** True once `ownAiRunsHere()` has resolved at least once in this window. */
  runsHereRead: boolean;
}>()(() => ({
  byMind: {},
  noteByMind: {},
  connectedByMind: {},
  fallbackNoteByMind: {},
  noteAgentsKnown: false,
  runsHere: NO_CLIENTS,
  runsHereRead: false,
}));

export const putAgents = (key: string, agents: readonly AgentPairing[]) =>
  useAskable.setState((held) => {
    const kept = sameAsHeld(held.byMind[key] ?? NO_AGENTS, agents);
    const byMind = kept === held.byMind[key] ? held.byMind : { ...held.byMind, [key]: kept };
    const connectedByMind = mergeForKey(held.connectedByMind, key, kept, held.noteByMind[key]);
    if (byMind === held.byMind && connectedByMind === held.connectedByMind) return held;
    return held.noteAgentsKnown
      ? { byMind, connectedByMind }
      : {
          byMind,
          connectedByMind,
          fallbackNoteByMind: {
            ...held.fallbackNoteByMind,
            [key]: sameAsHeld(
              held.fallbackNoteByMind[key] ?? NO_AGENTS,
              filterByRunsHere(kept, held.runsHere),
            ),
          },
        };
  });

export const putNoteAgents = (key: string, agents: readonly AgentPairing[]) =>
  useAskable.setState((held) => {
    const kept = sameAsHeld(held.noteByMind[key] ?? NO_AGENTS, agents);
    const noteByMind =
      kept === held.noteByMind[key] ? held.noteByMind : { ...held.noteByMind, [key]: kept };
    const connectedByMind = mergeForKey(held.connectedByMind, key, held.byMind[key], kept);
    return noteByMind === held.noteByMind &&
      connectedByMind === held.connectedByMind &&
      held.noteAgentsKnown
      ? held
      : { noteByMind, connectedByMind, noteAgentsKnown: true };
  });

export const putRunsHere = (runsHere: readonly string[]) =>
  useAskable.setState((held) => {
    const kept = sameAsHeld(held.runsHere, runsHere);
    if (kept === held.runsHere && held.runsHereRead) return held;
    return held.noteAgentsKnown
      ? { runsHere: kept, runsHereRead: true }
      : {
          runsHere: kept,
          runsHereRead: true,
          fallbackNoteByMind: rebuildFallbackNote(held.byMind, kept, held.fallbackNoteByMind),
        };
  });

export const putAgentsAndRunsHere = (
  key: string,
  agents: readonly AgentPairing[],
  runsHere: readonly string[],
  noteAgents?: readonly AgentPairing[],
) =>
  useAskable.setState((held) => {
    const kept = sameAsHeld(held.byMind[key] ?? NO_AGENTS, agents);
    const keptRuns = sameAsHeld(held.runsHere, runsHere);
    const byMind = kept === held.byMind[key] ? held.byMind : { ...held.byMind, [key]: kept };
    const hasNote = Array.isArray(noteAgents);
    const keptNote = hasNote
      ? sameAsHeld(held.noteByMind[key] ?? NO_AGENTS, noteAgents)
      : undefined;
    const nextKnown = held.noteAgentsKnown || hasNote;
    const connectedByMind = mergeForKey(
      held.connectedByMind,
      key,
      kept,
      keptNote ?? held.noteByMind[key],
    );
    return {
      byMind,
      connectedByMind,
      ...(keptNote !== undefined && {
        noteByMind:
          keptNote === held.noteByMind[key]
            ? held.noteByMind
            : { ...held.noteByMind, [key]: keptNote },
        noteAgentsKnown: true,
      }),
      ...(!nextKnown && {
        fallbackNoteByMind: rebuildFallbackNote(byMind, keptRuns, held.fallbackNoteByMind),
      }),
      runsHere: keptRuns,
      runsHereRead: true,
    };
  });

const readSeqByKey = new Map<string, number>();

export const nextReadSeq = (key: string): number => {
  const next = (readSeqByKey.get(key) ?? 0) + 1;
  readSeqByKey.set(key, next);
  return next;
};

export const isLatestRead = (key: string, seq: number): boolean => readSeqByKey.get(key) === seq;

/** Whether an agent given `chosen` can read `folderId` (using `foldersReached` when groups are loaded). */
export const folderReachable = (
  groups: readonly Pick<LibraryGroup, "id" | "parentId" | "keepInside">[],
  chosen: readonly string[],
  folderId: string,
): boolean =>
  groups.some((each) => each.id === folderId)
    ? foldersReached(groups, chosen).includes(folderId)
    : chosen.includes(ALL_SHARED_ID) || chosen.includes(folderId);

type CantReadTarget = "note" | "document" | "documents" | "folder";

const CANT_READ_KEY: Record<CantReadTarget, { one: MessageKey; many: MessageKey }> = {
  note: { one: "noteAsk.cantRead.one", many: "noteAsk.cantRead" },
  document: { one: "noteAsk.cantReadDocument.one", many: "noteAsk.cantReadDocument" },
  documents: { one: "noteAsk.cantReadDocuments.one", many: "noteAsk.cantReadDocuments" },
  folder: { one: "noteAsk.cantReadFolder.one", many: "noteAsk.cantReadFolder" },
};

function cantReadWordingOf(
  askable: readonly AgentPairing[],
  target: { documentId?: string; scope?: SearchScope },
): ErrorWording {
  const kind: CantReadTarget =
    target.documentId !== undefined
      ? "document"
      : target.scope?.folderIds.length
        ? "folder"
        : target.scope?.documentIds.length
          ? target.scope.documentIds.length === 1
            ? "document"
            : "documents"
          : "note";
  const [only] = askable;
  return askable.length === 1 && only
    ? { key: CANT_READ_KEY[kind].one, values: { agent: only.name } }
    : { key: CANT_READ_KEY[kind].many };
}

export type NoneNoticeDecision =
  | { kind: "connect" }
  | { kind: "cant-read"; wording: ErrorWording }
  | { kind: "cant-ask-document" }
  | { kind: "silent" };

/**
 * Decides what to show when `askFirstAgent` finds no AI that can read the target:
 * 1. No pairing of any kind: the connect-AI notice.
 * 2. At least one AI can be asked from here now, and none of them reaches the target: the not-given notice.
 * 3. A pairing exists but none can be asked from here now (ticked only, outside access off, Local mode,
 *    or consent revoked): keep main's behaviour (#4275) — one-Document sentence, nothing elsewhere.
 */
export function decideNoneNotice(
  {
    pairings,
    askable,
    enabled = true,
    paused = null,
    tickedOnly = [],
  }: {
    pairings: readonly AgentPairing[];
    askable: readonly AgentPairing[];
    enabled?: boolean;
    paused?: "local-mode" | null;
    tickedOnly?: readonly string[];
  },
  target: { documentId?: string; scope?: SearchScope },
): NoneNoticeDecision {
  const usable =
    !enabled || paused !== null
      ? []
      : tickedOnly.length > 0
        ? askable.filter((each) => !tickedOnly.includes(each.id))
        : askable;
  if (usable.length > 0) {
    return { kind: "cant-read", wording: cantReadWordingOf(usable, target) };
  }
  if (pairings.length === 0) {
    return { kind: "connect" };
  }
  // #4275: a pairing exists, but none can be asked from here now; keep main's behaviour for each entry.
  const oneDocument =
    target.documentId !== undefined ||
    (target.scope?.folderIds.length === 0 && target.scope?.documentIds.length === 1);
  return oneDocument ? { kind: "cant-ask-document" } : { kind: "silent" };
}
