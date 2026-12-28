import { create } from "zustand";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  type LibraryGroup,
  NOT_IN_A_FOLDER_ID,
} from "../../core/api";
import { foldersReached } from "./agentFolders";

export { decideNoneNotice, type NoneNoticeDecision } from "./askNoneNotice";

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

export const putAgentsPair = (
  key: string,
  agents: readonly AgentPairing[],
  noteAgents?: readonly AgentPairing[],
) =>
  useAskable.setState((held) => {
    const kept = sameAsHeld(held.byMind[key] ?? NO_AGENTS, agents);
    const byMind = kept === held.byMind[key] ? held.byMind : { ...held.byMind, [key]: kept };
    const hasNote = Array.isArray(noteAgents);
    const keptNote = hasNote
      ? sameAsHeld(held.noteByMind[key] ?? NO_AGENTS, noteAgents)
      : undefined;
    const nextKnown = held.noteAgentsKnown || hasNote;
    const noteByMind =
      keptNote === undefined || keptNote === held.noteByMind[key]
        ? held.noteByMind
        : { ...held.noteByMind, [key]: keptNote };
    const connectedByMind = mergeForKey(
      held.connectedByMind,
      key,
      kept,
      keptNote ?? held.noteByMind[key],
    );
    if (
      byMind === held.byMind &&
      noteByMind === held.noteByMind &&
      connectedByMind === held.connectedByMind &&
      nextKnown === held.noteAgentsKnown
    ) {
      return held;
    }
    return {
      byMind,
      noteByMind,
      connectedByMind,
      noteAgentsKnown: nextKnown,
      ...(!nextKnown && {
        fallbackNoteByMind: {
          ...held.fallbackNoteByMind,
          [key]: sameAsHeld(
            held.fallbackNoteByMind[key] ?? NO_AGENTS,
            filterByRunsHere(kept, held.runsHere),
          ),
        },
      }),
    };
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

export const readSeqByKey = new Map<string, number>();

export const nextReadSeq = (key: string): number => {
  const next = (readSeqByKey.get(key) ?? 0) + 1;
  readSeqByKey.set(key, next);
  return next;
};

export const isLatestRead = (key: string, seq: number): boolean => readSeqByKey.get(key) === seq;

/** Waits at most `ms` for optional preload work so slow PATH scans never stall opening a Note. */
export function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    void work.then(done, done);
  });
}

/** Predicts a Note's hosted agents from already-verified `noteByMind[""]` while `listNoteAgents` runs. */
export function provisionalNoteAgents(
  key: string,
  folderId: string | null | undefined,
  groups: readonly Pick<LibraryGroup, "id" | "parentId" | "keepInside">[] | undefined,
): readonly AgentPairing[] | undefined {
  const { noteAgentsKnown, noteByMind } = useAskable.getState();
  const all = noteAgentsKnown && noteByMind[key] === undefined ? noteByMind[""] : undefined;
  if (all === undefined) return undefined;
  if (all.length === 0) return NO_AGENTS;
  if (folderId === undefined || (folderId !== null && groups === undefined)) return undefined;
  const matched = all.filter((each) =>
    folderId === null
      ? each.folderIds.includes(ALL_SHARED_ID) || each.folderIds.includes(NOT_IN_A_FOLDER_ID)
      : folderReachable(groups ?? [], each.folderIds, folderId),
  );
  return matched.length === 0 ? NO_AGENTS : matched;
}

/** Seeds a key's agents before a tab opens, optionally returning after `maxWaitMs` while finishing in the background. */
export function runPreloadAgents({
  key,
  readAgents,
  readNoteAgents,
  readRunsHere,
  reportError,
  folderId,
  groups,
  maxWaitMs,
}: {
  key: string;
  readAgents: () => Promise<readonly AgentPairing[]>;
  readNoteAgents: () => Promise<readonly AgentPairing[] | undefined>;
  readRunsHere: () => Promise<readonly string[]>;
  reportError: (error: unknown) => void;
  folderId?: string | null;
  groups?: readonly Pick<LibraryGroup, "id" | "parentId" | "keepInside">[];
  maxWaitMs?: number;
}): Promise<void> {
  const seq = nextReadSeq(key);
  const work = (async () => {
    try {
      let noteDone = false;
      const agentsPromise = readAgents();
      const notePromise = readNoteAgents().then((value) => {
        noteDone = true;
        return value;
      });
      void notePromise.catch(() => undefined);
      const agents = await agentsPromise;
      if (!isLatestRead(key, seq) || !Array.isArray(agents)) return;
      if (!noteDone) {
        const seeded = provisionalNoteAgents(key, folderId, groups);
        if (seeded !== undefined) putAgentsPair(key, agents, seeded);
        else if (useAskable.getState().noteAgentsKnown || agents.length === 0)
          putAgents(key, agents);
      }
      const noteAgents = await notePromise;
      if (!isLatestRead(key, seq)) return;
      const anyFound = agents.length > 0 || (noteAgents?.length ?? 0) > 0;
      if (!anyFound || useAskable.getState().runsHereRead || Array.isArray(noteAgents)) {
        putAgentsPair(key, agents, Array.isArray(noteAgents) ? noteAgents : undefined);
        if (anyFound && !useAskable.getState().runsHereRead) {
          void readRunsHere().then((runsHere) => {
            if (Array.isArray(runsHere)) putRunsHere(runsHere);
          }, reportError);
        }
        return;
      }
      const runsHere = await readRunsHere();
      if (isLatestRead(key, seq) && Array.isArray(runsHere)) {
        putAgentsAndRunsHere(key, agents, runsHere, noteAgents);
      }
    } catch (error) {
      reportError(error);
    }
  })();
  return maxWaitMs === undefined ? work : settleWithin(work, maxWaitMs);
}

/** Whether an agent given `chosen` can read `folderId` (using `foldersReached` when groups are loaded). */
export const folderReachable = (
  groups: readonly Pick<LibraryGroup, "id" | "parentId" | "keepInside">[],
  chosen: readonly string[],
  folderId: string,
): boolean =>
  groups.some((each) => each.id === folderId)
    ? foldersReached(groups, chosen).includes(folderId)
    : chosen.includes(ALL_SHARED_ID) || chosen.includes(folderId);
