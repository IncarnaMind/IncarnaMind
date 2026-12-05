/**
 * Ask your AI (#3373): the agents the User can ask about a Note, kept as they change, and the one
 * action that hands one of them a request. Its app opens with the request's line typed where it
 * has a link for that; otherwise the line is copied. Either way the sidebar's foot says where the
 * line went: a link's app can open behind this window, and Claude Code's opens a new terminal
 * window, not the session the User has.
 * Nothing is sent: the User presses send in their own AI. The rest of the request waits in
 * IncarnaMind for that agent, and a check's card says whether it read it (#3419).
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { AgentAsk, AgentPairing, AgentRequest, SearchScope } from "../../core/api";
import { TranslatableError } from "../../core/errors";
import { type AskedFor, checkInBackground, rememberAsked } from "./askedAgent";
import { writeClipboardText } from "./clipboard";
import { core } from "./core";
import { documentsOnScreen } from "./documentsOnScreen";
import { noModelSetUp } from "./noModelSetUp";
import { useNotices } from "./notices";
import { useAppStore } from "./store";

const NONE: readonly AgentPairing[] = [];
const NO_CLIENTS: readonly string[] = [];
/** The key of the agents for no Note: a question in the assistant with none in focus. */
const keyOf = (mindId: string | null, documentId?: string) =>
  documentId ? `${mindId}/${documentId}` : (mindId ?? "");

/**
 * What was held when a read finds the same: a Note's every mark and line shows the agents and the
 * requests, and a new list each time they are read again drew them all again (#3943).
 */
const sameAsHeld = <T>(held: T, read: T): T =>
  JSON.stringify(held) === JSON.stringify(read) ? held : read;

const filterByRunsHere = (
  agents: readonly AgentPairing[],
  runsHere: readonly string[],
): readonly AgentPairing[] => {
  if (agents.length === 0 || runsHere.length === 0) return NONE;
  const filtered = agents.filter((each) => each.client !== null && runsHere.includes(each.client));
  return filtered.length === 0 ? NONE : filtered;
};

const rebuildFallbackNote = (
  byMind: Readonly<Record<string, readonly AgentPairing[]>>,
  runsHere: readonly string[],
  held: Readonly<Record<string, readonly AgentPairing[]>>,
): Readonly<Record<string, readonly AgentPairing[]>> => {
  const next: Record<string, readonly AgentPairing[]> = {};
  for (const [key, agents] of Object.entries(byMind)) {
    next[key] = sameAsHeld(held[key] ?? NONE, filterByRunsHere(agents, runsHere));
  }
  return next;
};

const useAskable = create<{
  byMind: Readonly<Record<string, readonly AgentPairing[]>>;
  /** Hosted Note candidates by mindId ("" for any Note), already filtered by core availability. */
  noteByMind: Readonly<Record<string, readonly AgentPairing[]>>;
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
  fallbackNoteByMind: {},
  noteAgentsKnown: false,
  runsHere: NO_CLIENTS,
  runsHereRead: false,
}));

const putAgents = (key: string, agents: readonly AgentPairing[]) =>
  useAskable.setState((held) => {
    const kept = sameAsHeld(held.byMind[key] ?? NONE, agents);
    if (kept === held.byMind[key]) return held;
    const byMind = { ...held.byMind, [key]: kept };
    return held.noteAgentsKnown
      ? { byMind }
      : {
          byMind,
          fallbackNoteByMind: {
            ...held.fallbackNoteByMind,
            [key]: sameAsHeld(
              held.fallbackNoteByMind[key] ?? NONE,
              filterByRunsHere(kept, held.runsHere),
            ),
          },
        };
  });

const putNoteAgents = (key: string, agents: readonly AgentPairing[]) =>
  useAskable.setState((held) => {
    const kept = sameAsHeld(held.noteByMind[key] ?? NONE, agents);
    return kept === held.noteByMind[key] && held.noteAgentsKnown
      ? held
      : { noteByMind: { ...held.noteByMind, [key]: kept }, noteAgentsKnown: true };
  });

const putRunsHere = (runsHere: readonly string[]) =>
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

const putAgentsAndRunsHere = (
  key: string,
  agents: readonly AgentPairing[],
  runsHere: readonly string[],
  noteAgents?: readonly AgentPairing[],
) =>
  useAskable.setState((held) => {
    const kept = sameAsHeld(held.byMind[key] ?? NONE, agents);
    const keptRuns = sameAsHeld(held.runsHere, runsHere);
    const byMind = kept === held.byMind[key] ? held.byMind : { ...held.byMind, [key]: kept };
    const hasNote = Array.isArray(noteAgents);
    const keptNote = hasNote ? sameAsHeld(held.noteByMind[key] ?? NONE, noteAgents) : undefined;
    const nextKnown = held.noteAgentsKnown || hasNote;
    return {
      byMind,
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

const hasNoteAgentsApi = () => typeof core.listNoteAgents === "function";

let pendingRunsHere: Promise<readonly string[]> | null = null;
const readRunsHere = (): Promise<readonly string[]> => {
  if (!pendingRunsHere) {
    const read = core.ownAiRunsHere();
    pendingRunsHere = read;
    const clear = () => {
      if (pendingRunsHere === read) pendingRunsHere = null;
    };
    read.then(clear, clear);
  }
  return pendingRunsHere;
};

/** Seeds all connected agents at window startup without waiting on `ownAiRunsHere` (#1741). */
export async function loadConnectedAgents(): Promise<void> {
  try {
    const [agents, noteAgents] = await Promise.all([
      core.listAgentsToAsk(null),
      hasNoteAgentsApi() ? core.listNoteAgents(null) : Promise.resolve(undefined),
    ]);
    if (Array.isArray(agents)) putAgents("", agents);
    if (Array.isArray(noteAgents)) putNoteAgents("", noteAgents);
  } catch (error) {
    useAppStore.getState().reportError(error);
  }
}

/** Starts reading which command-line AIs run here in the background without blocking startup. */
export function refreshRunsHere(): void {
  readRunsHere().then((runsHere) => {
    if (Array.isArray(runsHere)) putRunsHere(runsHere);
  }, useAppStore.getState().reportError);
}

/**
 * Seeds a Note's askable agents before opening its tab so its foot paints in its settled place on
 * frame 0 (#1741). Never waits behind `ownAiRunsHere` when no agent reads the Note or when
 * `ownAiRunsHere` has already resolved once.
 */
export async function preloadAgentsToAsk(
  mindId: string | null,
  documentId?: string,
): Promise<void> {
  try {
    const readHosted = documentId === undefined && hasNoteAgentsApi();
    const [agents, noteAgents] = await Promise.all([
      core.listAgentsToAsk(mindId, documentId),
      readHosted ? core.listNoteAgents(mindId) : Promise.resolve(undefined),
    ]);
    if (!Array.isArray(agents)) return;
    const key = keyOf(mindId, documentId);
    const anyFound = agents.length > 0 || (noteAgents?.length ?? 0) > 0;
    if (!anyFound || useAskable.getState().runsHereRead) {
      putAgents(key, agents);
      if (Array.isArray(noteAgents)) putNoteAgents(key, noteAgents);
      return;
    }
    const runsHere = await readRunsHere();
    if (Array.isArray(runsHere)) putAgentsAndRunsHere(key, agents, runsHere, noteAgents);
  } catch (error) {
    useAppStore.getState().reportError(error);
  }
}

/** The clients a Note's own input can run here (ADR-0034), as last read. */
export const ownAiRunsHereNow = (): readonly string[] => useAskable.getState().runsHere;
export const useOwnAiRunsHere = (): readonly string[] => useAskable((state) => state.runsHere);

/** The outside agents the User can hand a request about `mindId` or `documentId` to, newest first. */
export const agentsToAsk = (mindId: string | null, documentId?: string): readonly AgentPairing[] =>
  useAskable.getState().byMind[keyOf(mindId, documentId)] ?? NONE;

export const useAgentsToAsk = (
  mindId: string | null,
  documentId?: string,
): readonly AgentPairing[] =>
  useAskable((state) => state.byMind[keyOf(mindId, documentId)] ?? NONE);

export const useAgentsByMind = (): Readonly<Record<string, readonly AgentPairing[]>> =>
  useAskable((state) => state.byMind);

/** As `useAgentsToAsk`, and null until they are first read, so nothing shows that would change. */
export const useAgentsToAskRead = (
  mindId: string | null,
  documentId?: string,
): readonly AgentPairing[] | null =>
  useAskable((state) => {
    const known = state.byMind[keyOf(mindId, documentId)];
    if (known !== undefined) return known;
    // A Note or Document's readers are a subset of all connected agents: if none is connected,
    // this Note has none either, so its foot paints on the first frame without shifting (#1741).
    return state.byMind[""]?.length === 0 ? NONE : null;
  });

/** The available hosted Note candidates for `mindId`, ordered and filtered by the core. */
export const noteAgentsNow = (mindId: string | null): readonly AgentPairing[] => {
  const state = useAskable.getState();
  const key = keyOf(mindId);
  return state.noteAgentsKnown
    ? (state.noteByMind[key] ?? NONE)
    : (state.fallbackNoteByMind[key] ?? NONE);
};

export const useNoteAgents = (mindId: string | null): readonly AgentPairing[] =>
  useAskable((state) => {
    const key = keyOf(mindId);
    return state.noteAgentsKnown
      ? (state.noteByMind[key] ?? NONE)
      : (state.fallbackNoteByMind[key] ?? NONE);
  });

/** As `useNoteAgents`, and null until first read. */
export const useNoteAgentsRead = (mindId: string | null): readonly AgentPairing[] | null =>
  useAskable((state) => {
    const key = keyOf(mindId);
    if (state.noteAgentsKnown) {
      const known = state.noteByMind[key];
      if (known !== undefined) return known;
      return state.noteByMind[""]?.length === 0 ? NONE : null;
    }
    const fallback = state.fallbackNoteByMind[key];
    if (fallback !== undefined) return fallback;
    return state.byMind[""]?.length === 0 ? NONE : null;
  });

/**
 * Reads the agents for `mindId` while it is shown, and again as agents change and as the Note
 * or the Folders around it move or gain a wall, which change what an agent reads (#3394), so a
 * card or a line has them before it is opened.
 */
export function useReadAgentsToAsk(mindId: string | null, documentId?: string): void {
  const folderId = useAppStore((state) =>
    mindId === null ? null : (state.minds.find((mind) => mind.id === mindId)?.folderId ?? null),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a Note moved to another Folder can be read by other agents.
  useEffect(() => {
    let current = true;
    const read = () => {
      const reportError = useAppStore.getState().reportError;
      const key = keyOf(mindId, documentId);
      const readHosted = documentId === undefined && hasNoteAgentsApi();
      // Read with the agents, as a Note opens: their command line may have been installed since.
      // Only hold `byMind` behind `ownAiRunsHere` on the first unread check when an agent can read
      // this Note (so the Ask pill never flashes before the Note's own input); once `runsHere` is
      // known or no agent reads the Note, `byMind` updates immediately without stalling on PATH
      // lookups (#1741).
      const runs = readRunsHere();
      if (useAskable.getState().runsHereRead) {
        core.listAgentsToAsk(mindId, documentId).then((agents) => {
          if (current) putAgents(key, agents);
        }, reportError);
        if (readHosted) {
          core.listNoteAgents(mindId).then((noteAgents) => {
            if (current && Array.isArray(noteAgents)) putNoteAgents(key, noteAgents);
          }, reportError);
        }
        runs.then((runsHere) => {
          if (current) putRunsHere(runsHere);
        }, reportError);
        return;
      }
      let listFailed = false;
      const list = core.listAgentsToAsk(mindId, documentId).then(
        (agents) => {
          if (current && agents.length === 0 && !readHosted) putAgents(key, agents);
          return agents;
        },
        (error: unknown) => {
          listFailed = true;
          if (current) reportError(error);
          throw error;
        },
      );
      const noteList = readHosted
        ? core.listNoteAgents(mindId).catch((error: unknown) => {
            if (current) reportError(error);
            return NONE;
          })
        : Promise.resolve(undefined);
      Promise.all([list, noteList, runs]).then(
        ([agents, noteAgents, runsHere]) => {
          if (current) putAgentsAndRunsHere(key, agents, runsHere, noteAgents);
        },
        (error: unknown) => {
          if (current && !listFailed) reportError(error);
        },
      );
    };
    read();
    const stop = core.on("agents.changed", read);
    const stopLibrary = core.on("library.changed", read);
    return () => {
      current = false;
      stop();
      stopLibrary();
    };
  }, [mindId, folderId, documentId]);
}

const NO_REQUESTS: readonly AgentRequest[] = [];

const useRequests = create<{ byMind: Readonly<Record<string, readonly AgentRequest[]>> }>()(() => ({
  byMind: {},
}));

const keepRequest = (request: AgentRequest & { mindId: string }) =>
  useRequests.setState(({ byMind }) => {
    const list = byMind[request.mindId];
    if (!list) return { byMind };
    // A request read keeps its place: the newest made comes first.
    const known = list.some((each) => each.id === request.id);
    return {
      byMind: {
        ...byMind,
        [request.mindId]: known
          ? list.map((each) => (each.id === request.id ? request : each))
          : [request, ...list],
      },
    };
  });

/** Reads the requests made of the User's own AI about `mindId` while it is shown (#3419). */
export function useReadAgentRequests(mindId: string): void {
  useEffect(() => {
    let current = true;
    core.listAgentRequests(mindId).then((list) => {
      if (!current) return;
      useRequests.setState(({ byMind }) => {
        const kept = sameAsHeld(byMind[mindId] ?? NO_REQUESTS, list);
        return { byMind: kept === byMind[mindId] ? byMind : { ...byMind, [mindId]: kept } };
      });
    }, useAppStore.getState().reportError);
    const stop = core.on("agents.request", (request) => {
      if (request.mindId === mindId) keepRequest({ ...request, mindId });
    });
    return () => {
      current = false;
      stop();
    };
  }, [mindId]);
}

/** The requests made about `mindId`, the newest first, as last read. */
export const useAgentRequests = (mindId: string | null): readonly AgentRequest[] =>
  useRequests((state) => (mindId === null ? NO_REQUESTS : (state.byMind[mindId] ?? NO_REQUESTS)));

/**
 * Whom the User last asked to fix this sentence, on the check result it shows now, and whether
 * that agent read the request: null once the sentence is edited or checked again, or for an agent
 * that can't read the Note now.
 */
export function askedAbout(
  requests: readonly AgentRequest[],
  agents: readonly AgentPairing[],
  checkId: string,
  sentence: string,
): { agent: string; read: boolean } | null {
  for (const request of requests) {
    const on = request.sentences.some(
      (each) => each.checkId === checkId && each.sentence === sentence,
    );
    if (!on) continue;
    const agent = agents.find((each) => each.id === request.pairingId);
    return agent ? { agent: agent.name, read: request.readAt !== null } : null;
  }
  return null;
}

const noModelIn = (state: ReturnType<typeof useAppStore.getState>) =>
  noModelSetUp(state.chatReadiness);

/** No model is set up in IncarnaMind: the User's own AI is the way to ask, where one is connected. */
export const noModel = (): boolean => noModelIn(useAppStore.getState());
export const useNoModel = (): boolean => useAppStore(noModelIn);

/**
 * Hands `ask` to `agent`. A question goes with what the User is looking at, as the assistant is
 * told it: the Documents open on screen and the chat box's Search scope (#3533), or the Documents
 * a Library ask names (`onScreen`, #3612). `openChat`: for the chat the User has open there, the
 * line copied and no new chat opened (#3588). Resolves to whether it went: a failure is a notice.
 */
export async function askAgent(
  agent: AgentPairing,
  mindId: string | null,
  ask: AgentAsk,
  scope?: SearchScope,
  { openChat = false, onScreen }: { openChat?: boolean; onScreen?: readonly string[] } = {},
): Promise<boolean> {
  try {
    const at = new Date().toISOString();
    const result = await core.askAgent({
      pairingId: agent.id,
      mindId,
      ask,
      ...(ask.kind === "question" && {
        onScreen: onScreen ? [...onScreen] : documentsOnScreen(),
        scope: scope ?? null,
      }),
      ...(openChat && { openChat: true }),
    });
    if (result.kind === "copy") await writeClipboardText(result.text);
    // Only once it is copied: the app can take the focus the copy needs.
    const fronted = openChat && (await core.frontAgent(agent.id));
    const about: AskedFor | null =
      ask.kind === "check" && mindId !== null
        ? { kind: "check", mindId }
        : ask.kind === "organize"
          ? { kind: "organize", target: ask.target }
          : ask.kind === "selection" && mindId !== null
            ? { kind: ask.action === "explain" ? "explain" : "change", mindId }
            : null;
    if (about) rememberAsked(agent, about, { copied: result.kind === "copy", at });
    useNotices
      .getState()
      .confirm(
        result.kind === "opened"
          ? "agents.ask.opened"
          : !openChat
            ? "agents.ask.copied"
            : fronted
              ? "agents.ask.continued"
              : "agents.ask.continueCopied",
        { agent: agent.name },
      );
    return true;
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  }
}

/**
 * Hands `ask` to the User's own AI the Ask pill asks, connected or used last, among those that can
 * read the Note, or the Document (`documentId`). "none": no AI of theirs reads it; "failed": the
 * notice says why.
 */
export async function askFirstAgent(
  mindId: string | null,
  ask: AgentAsk,
  {
    documentId,
    scope,
    onScreen,
  }: { documentId?: string; scope?: SearchScope; onScreen?: readonly string[] } = {},
): Promise<"asked" | "failed" | "none"> {
  try {
    const [agent] = await core.listAgentsToAsk(mindId, ...(documentId ? [documentId] : []));
    if (!agent) return "none";
    return (await askAgent(agent, mindId, ask, scope, { onScreen })) ? "asked" : "failed";
  } catch (error) {
    useAppStore.getState().reportError(error);
    return "failed";
  }
}

/**
 * A Check with no model set up goes to the User's own AI at once (#3587): in the background where
 * their command-line AI can run it (#3606), else by the link. Whether it went.
 */
export async function askToCheck(mindId: string): Promise<boolean> {
  try {
    if (await checkInBackground(mindId)) return true;
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  }
  return (await askFirstAgent(mindId, { kind: "check" })) === "asked";
}

/**
 * What the Ask pill and ⌘J hand over (#3612): the Note the User is in, or else the Document in
 * front, with no question yet: the User types it in their own AI.
 */
export const askOnPill = (
  agent: AgentPairing,
  on: { mindId: string | null; documentId: string | null },
  openChat = false,
): Promise<boolean> =>
  on.mindId !== null || on.documentId === null
    ? askAgent(agent, on.mindId, { kind: "note" }, undefined, { openChat })
    : askAgent(agent, null, { kind: "question", text: "" }, undefined, {
        openChat,
        onScreen: [on.documentId],
      });

/**
 * Ask about these Documents or this Folder, for a User with only their own AI (#3612): the line
 * names them, one Document as the one in front, and the User types their question there. With no
 * AI of theirs that reads the one Document, a notice says so.
 */
export async function askOwnAiAbout(scope: SearchScope): Promise<void> {
  const [only, ...more] = scope.documentIds;
  const one = only !== undefined && more.length === 0 && scope.folderIds.length === 0;
  const went = await askFirstAgent(
    null,
    { kind: "question", text: "" },
    one ? { documentId: only, onScreen: [only] } : { scope, onScreen: [] },
  );
  if (went === "none" && one) {
    useAppStore
      .getState()
      .reportError(new TranslatableError({ key: "error.agent.cantAskDocument" }));
  }
}
