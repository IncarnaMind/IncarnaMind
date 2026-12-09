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
import { type AskedFor, rememberAsked } from "./askedAgent";
import {
  askableKeyOf,
  decideNoneNotice,
  folderReachable,
  isLatestRead,
  mergeConnectedAgents,
  NO_AGENTS,
  nextReadSeq,
  putAgents,
  putAgentsAndRunsHere,
  putNoteAgents,
  putRunsHere,
  sameAsHeld,
  useAskable,
} from "./askYourAiStore";
import { writeClipboardText } from "./clipboard";
import { core } from "./core";
import { documentsOnScreen } from "./documentsOnScreen";
import { noModelSetUp } from "./noModelSetUp";
import { useNotices } from "./notices";
import { useAppStore } from "./store";

export { mergeConnectedAgents };

const NONE = NO_AGENTS;
const keyOf = askableKeyOf;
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
  const seq = nextReadSeq("");
  try {
    const [agents, noteAgents] = await Promise.all([
      core.listAgentsToAsk(null),
      hasNoteAgentsApi() ? core.listNoteAgents(null) : Promise.resolve(undefined),
    ]);
    if (!isLatestRead("", seq)) return;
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
  const key = keyOf(mindId, documentId);
  const seq = nextReadSeq(key);
  try {
    const readHosted = documentId === undefined && hasNoteAgentsApi();
    const [agents, noteAgents] = await Promise.all([
      core.listAgentsToAsk(mindId, documentId),
      readHosted ? core.listNoteAgents(mindId) : Promise.resolve(undefined),
    ]);
    if (!isLatestRead(key, seq) || !Array.isArray(agents)) return;
    const anyFound = agents.length > 0 || (noteAgents?.length ?? 0) > 0;
    if (!anyFound || useAskable.getState().runsHereRead) {
      putAgents(key, agents);
      if (Array.isArray(noteAgents)) putNoteAgents(key, noteAgents);
      return;
    }
    const runsHere = await readRunsHere();
    if (isLatestRead(key, seq) && Array.isArray(runsHere)) {
      putAgentsAndRunsHere(key, agents, runsHere, noteAgents);
    }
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

/** As `useAgentsToAsk`, and null until they are first read so nothing paints that would change. */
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

/**
 * Connected AIs for `mindId` (or at all when null), combining hosted in-app and external pairings,
 * and null until they are first read so nothing paints that would change.
 */
export const useConnectedAgentsRead = (mindId: string | null): readonly AgentPairing[] | null =>
  useAskable((state) => {
    const key = keyOf(mindId);
    const connected = state.connectedByMind[key];
    if (connected !== undefined) return connected;
    if (!state.noteAgentsKnown) {
      const known = state.byMind[key];
      if (known !== undefined) return known;
      return state.byMind[""]?.length === 0 ? NONE : null;
    }
    return state.connectedByMind[""]?.length === 0 ? NONE : null;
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
      const seq = nextReadSeq(key);
      const readHosted = documentId === undefined && hasNoteAgentsApi();
      // Read with the agents, as a Note opens: their command line may have been installed since.
      // Only hold `byMind` behind `ownAiRunsHere` on the first unread check when an agent can read
      // this Note (so the Ask pill never flashes before the Note's own input); once `runsHere` is
      // known or no agent reads the Note, `byMind` updates immediately without stalling on PATH
      // lookups (#1741).
      const runs = readRunsHere();
      if (useAskable.getState().runsHereRead) {
        core.listAgentsToAsk(mindId, documentId).then((agents) => {
          if (current && isLatestRead(key, seq)) putAgents(key, agents);
        }, reportError);
        if (readHosted) {
          core.listNoteAgents(mindId).then((noteAgents) => {
            if (current && isLatestRead(key, seq) && Array.isArray(noteAgents)) {
              putNoteAgents(key, noteAgents);
            }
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
          if (current && isLatestRead(key, seq) && agents.length === 0 && !readHosted) {
            putAgents(key, agents);
          }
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
          if (current && isLatestRead(key, seq)) {
            putAgentsAndRunsHere(key, agents, runsHere, noteAgents);
          }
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

async function eligibleAgentsFor(
  mindId: string | null,
  documentId: string | undefined,
  scope: SearchScope | undefined,
): Promise<{ eligible: readonly AgentPairing[]; allExternal?: readonly AgentPairing[] }> {
  if (mindId !== null || documentId !== undefined) {
    return { eligible: await core.listAgentsToAsk(mindId, ...(documentId ? [documentId] : [])) };
  }
  const allExternal = await core.listAgentsToAsk(null);
  if (!scope || (scope.folderIds.length === 0 && scope.documentIds.length === 0)) {
    return { eligible: allExternal, allExternal };
  }
  if (allExternal.length === 0) return { eligible: [], allExternal };
  const docReaderIds =
    scope.documentIds.length > 0
      ? new Set(
          (await Promise.all(scope.documentIds.map((id) => core.listAgentsToAsk(null, id))))
            .flat()
            .map((each) => each.id),
        )
      : null;
  const groups = useAppStore.getState().library?.groups ?? [];
  const eligible = allExternal.filter(
    (agent) =>
      docReaderIds?.has(agent.id) ||
      scope.folderIds.some((id) => folderReachable(groups, agent.folderIds, id)),
  );
  return { eligible, allExternal };
}

/**
 * Hands `ask` to the User's own AI the Ask pill asks, connected or used last, among those that can
 * read the Note, Document (`documentId`), or `scope`. "none": no AI of theirs reads it (when
 * `reportNone` is set, shows the connect-AI notice if none is connected, or the not-given notice
 * naming the connected AI with Settings › AI); "failed": the notice says why.
 */
export async function askFirstAgent(
  mindId: string | null,
  ask: AgentAsk,
  {
    documentId,
    scope,
    onScreen,
    reportNone = false,
  }: {
    documentId?: string;
    scope?: SearchScope;
    onScreen?: readonly string[];
    reportNone?: boolean;
  } = {},
): Promise<"asked" | "failed" | "none"> {
  try {
    const { eligible, allExternal } = await eligibleAgentsFor(mindId, documentId, scope);
    const [agent] = eligible;
    if (!agent) {
      if (reportNone) {
        const [askable, agents] = await Promise.all([
          allExternal !== undefined ? Promise.resolve(allExternal) : core.listAgentsToAsk(null),
          core.getAgents(),
        ]);
        const decision = decideNoneNotice(
          {
            pairings: Array.isArray(agents?.pairings) ? agents.pairings : [],
            askable: Array.isArray(askable) ? askable : [],
            enabled: agents?.enabled ?? true,
            paused: agents?.paused ?? null,
            tickedOnly: Array.isArray(agents?.tickedOnly) ? agents.tickedOnly : [],
          },
          { documentId, scope },
        );
        if (decision.kind === "connect") {
          useNotices.getState().showError(new TranslatableError({ key: "noteAsk.noAi" }), {
            label: (t) => t("agents.install.connectYourAi"),
            run: () => useAppStore.getState().openSettings("ai"),
          });
        } else if (decision.kind === "cant-read") {
          useNotices.getState().showError(new TranslatableError(decision.wording), {
            label: (t) => t("meetings.notesAgent.settings"),
            run: () => useAppStore.getState().openSettings("ai"),
          });
        } else if (decision.kind === "cant-ask-document") {
          // #4275: keep main's one-Document sentence while no pairing can be asked from here now.
          useAppStore
            .getState()
            .reportError(new TranslatableError({ key: "error.agent.cantAskDocument" }));
        }
      }
      return "none";
    }
    return (await askAgent(agent, mindId, ask, scope, { onScreen })) ? "asked" : "failed";
  } catch (error) {
    useAppStore.getState().reportError(error);
    return "failed";
  }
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
 * names them, one Document as the one in front, and the User types their question there.
 */
export async function askOwnAiAbout(scope: SearchScope): Promise<void> {
  const [only, ...more] = scope.documentIds;
  const one = only !== undefined && more.length === 0 && scope.folderIds.length === 0;
  await askFirstAgent(
    null,
    { kind: "question", text: "" },
    one
      ? { documentId: only, onScreen: [only], reportNone: true }
      : { scope, onScreen: [], reportNone: true },
  );
}
