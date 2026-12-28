import {
  type AgentPairing,
  ALL_SHARED_ID,
  type LibraryGroup,
  NOT_IN_A_FOLDER_ID,
  type SearchScope,
} from "../../core/api";
import { TranslatableError } from "../../core/errors";
import { hasSearchScope, oneFolderOf } from "../../shared/searchScope";
import { decideNoneNotice, folderReachable } from "./askYourAiStore";
import { core } from "./core";
import { folderWallOf } from "./folders";
import { setHomeAskScope } from "./home";
import { useNotices } from "./notices";
import { useAppStore } from "./store";

type GroupRow = Pick<LibraryGroup, "id" | "name" | "parentId" | "keepInside">;

export function targetFolderForScope(
  agent: AgentPairing,
  scope: SearchScope | null,
  groups: readonly GroupRow[],
  folderByDoc: ReadonlyMap<string, string | null>,
): string | null {
  if (!scope || !hasSearchScope(scope)) return null;
  const singleFolder = oneFolderOf(scope);
  if (singleFolder !== null) return singleFolder;
  const sharesAll = agent.folderIds.includes(ALL_SHARED_ID);
  for (const id of scope.folderIds) {
    if (folderWallOf(groups, id) !== null) return id;
  }
  for (const id of scope.documentIds) {
    const folderId = folderByDoc.get(id);
    if (folderId && folderWallOf(groups, folderId) !== null) return folderId;
  }
  if (sharesAll) return null;
  const firstFolder = scope.folderIds.find((id) => folderReachable(groups, agent.folderIds, id));
  if (firstFolder) return firstFolder;
  for (const id of scope.documentIds) {
    const folderId = folderByDoc.get(id);
    if (folderId && folderReachable(groups, agent.folderIds, folderId)) return folderId;
  }
  return null;
}

export interface OpenNewNoteOptions {
  /** Optional title for the new Note; when given, opens headed with that title. */
  title?: string;
  /** Explicit Folder to file the Note in (`null` for unfiled); omit to follow `scope`. */
  folderId?: string | null;
}

const openingNotesByScope = new Map<string, Promise<string | null>>();

function scopeGuardKey(scope: SearchScope): string {
  const norm = (ids: readonly string[]) => [...new Set(ids)].sort();
  return JSON.stringify({
    f: norm(scope.folderIds),
    t: norm(scope.tagIds),
    d: norm(scope.documentIds),
  });
}

/**
 * Opens a new Note scoped to `scope`, filed in `options.folderId` when given or its Folder when
 * `scope` names an organized Folder (unfiled for Documents or an unbound Linked folder), with
 * focus in its ask box. Guards against concurrent repeats of the same scope so only one Note is
 * made per scope while distinct scopes each create their own Note (#822).
 */
export function openNewNoteForScope(
  scope: SearchScope,
  options?: OpenNewNoteOptions,
): Promise<string | null> {
  const key = scopeGuardKey(scope);
  const existing = openingNotesByScope.get(key);
  if (existing) return existing;
  const run = (async (): Promise<string | null> => {
    const store = useAppStore.getState();
    const groups = store.library?.groups ?? [];
    const singleFolder = oneFolderOf(scope);
    const folderId =
      options?.folderId !== undefined
        ? options.folderId
        : singleFolder !== null && groups.some((each) => each.id === singleFolder)
          ? singleFolder
          : null;
    try {
      const mind = await core.createMind({
        ...(options?.title && { title: options.title, headed: true }),
        ...(folderId !== null && { folderId }),
        ...(hasSearchScope(scope) && { scope }),
      });
      useAppStore.setState({ questionToStart: { mindId: mind.id, scope } });
      if (!(await store.showNewMind(mind))) {
        if (useAppStore.getState().questionToStart?.mindId === mind.id) store.questionStarted();
        return null;
      }
      return mind.id;
    } catch (error) {
      store.reportError(error);
      return null;
    } finally {
      openingNotesByScope.delete(key);
    }
  })();
  openingNotesByScope.set(key, run);
  return run;
}

function wallsInScope(
  scope: SearchScope,
  groups: readonly GroupRow[],
  folderByDoc: ReadonlyMap<string, string | null>,
): Set<string | null> {
  const walls = new Set<string | null>();
  for (const id of scope.folderIds) walls.add(folderWallOf(groups, id));
  for (const id of scope.documentIds) {
    const folderId = folderByDoc.get(id);
    walls.add(folderId ? folderWallOf(groups, folderId) : null);
  }
  return walls;
}

/** Whether `agent` can read every Folder and Document named by `scope` (ignoring new-note reach). */
export function agentReachesScopeItems(
  agent: AgentPairing,
  scope: SearchScope | null,
  groups: readonly GroupRow[],
  folderByDoc: ReadonlyMap<string, string | null>,
): boolean {
  if (!scope || !hasSearchScope(scope)) return agent.folderIds.includes(ALL_SHARED_ID);
  const walls = wallsInScope(scope, groups, folderByDoc);
  if (walls.size > 1 && [...walls].some((each) => each !== null)) return false;
  const reachesFolders = scope.folderIds.every((id) =>
    folderReachable(groups, agent.folderIds, id),
  );
  if (!reachesFolders) return false;
  return scope.documentIds.every((id) => {
    const folderId = folderByDoc.get(id) ?? NOT_IN_A_FOLDER_ID;
    return folderId === NOT_IN_A_FOLDER_ID
      ? agent.folderIds.includes(ALL_SHARED_ID) || agent.folderIds.includes(NOT_IN_A_FOLDER_ID)
      : folderReachable(groups, agent.folderIds, folderId);
  });
}

/**
 * Whether `agent` can read every item in `scope` AND a new Note filed for it (#4275, #4292).
 * A new unfiled Note (`target === null`) needs `ALL_SHARED_ID`, matching `filedReach` in core.
 */
export function agentReachesScopeForNote(
  agent: AgentPairing,
  scope: SearchScope | null,
  groups: readonly GroupRow[],
  folderByDoc: ReadonlyMap<string, string | null>,
): boolean {
  if (!agentReachesScopeItems(agent, scope, groups, folderByDoc)) return false;
  if (!scope || !hasSearchScope(scope)) return agent.folderIds.includes(ALL_SHARED_ID);
  const target = targetFolderForScope(agent, scope, groups, folderByDoc);
  return target !== null
    ? folderReachable(groups, agent.folderIds, target)
    : agent.folderIds.includes(ALL_SHARED_ID);
}

export function isTargetWalled(
  target: { documentId?: string; scope?: SearchScope },
  groups: readonly GroupRow[],
  folderByDoc: ReadonlyMap<string, string | null>,
): boolean {
  if (target.documentId !== undefined) {
    const folderId = folderByDoc.get(target.documentId);
    return folderId ? folderWallOf(groups, folderId) !== null : false;
  }
  if (!target.scope) return false;
  return [...wallsInScope(target.scope, groups, folderByDoc)].some((each) => each !== null);
}

export function folderByDocumentMap(
  assignments?: readonly { documentId: string; groupId: string | null }[],
): Map<string, string | null> {
  return new Map((assignments ?? []).map((each) => [each.documentId, each.groupId]));
}

export async function openHomeIfHostedReaches(scope: SearchScope): Promise<boolean> {
  const raw = typeof core.listNoteAgents === "function" ? await core.listNoteAgents(null) : [];
  const hosted = Array.isArray(raw) ? raw : [];
  const state = useAppStore.getState();
  const groups = state.library?.groups ?? [];
  const folderByDoc = folderByDocumentMap(state.library?.assignments);
  if (!hosted.some((agent) => agentReachesScopeItems(agent, scope, groups, folderByDoc))) {
    return false;
  }
  setHomeAskScope(scope, true);
  await state.openHome();
  return true;
}

export async function showNoAskableAgentNotice(
  allExternal: readonly AgentPairing[] | undefined,
  target: { documentId?: string; scope?: SearchScope },
): Promise<void> {
  const [askable, hosted, agents] = await Promise.all([
    allExternal !== undefined ? Promise.resolve(allExternal) : core.listAgentsToAsk(null),
    typeof core.listNoteAgents === "function" ? core.listNoteAgents(null) : Promise.resolve([]),
    core.getAgents(),
  ]);
  const library = useAppStore.getState().library;
  const walled = isTargetWalled(
    target,
    library?.groups ?? [],
    folderByDocumentMap(library?.assignments),
  );
  const decision = decideNoneNotice(
    {
      pairings: Array.isArray(agents?.pairings) ? agents.pairings : [],
      askable: Array.isArray(askable) ? askable : [],
      hosted: Array.isArray(hosted) ? hosted : [],
      enabled: agents?.enabled ?? true,
      paused: agents?.paused ?? null,
      tickedOnly: Array.isArray(agents?.tickedOnly) ? agents.tickedOnly : [],
      consentTakenBack: Array.isArray(agents?.consentTakenBack) ? agents.consentTakenBack : [],
      listenerUnavailable: agents?.listenerUnavailable === true,
    },
    walled ? { ...target, walled: true } : target,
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
  } else {
    useNotices.getState().showError(new TranslatableError(decision.wording), {
      label: (t) => t(decision.actionLabel),
      run: () => useAppStore.getState().openSettings(decision.settings),
    });
  }
}

export async function eligibleAgentsFor(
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
