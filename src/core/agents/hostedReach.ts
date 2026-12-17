import type { AgentPairing, Mind } from "../api";
import { type Agents, serviceOf } from "./index";
import type { CheckTarget } from "./ownRunPrompts";

export interface HostedReachDeps {
  agents: Pick<Agents, "askable" | "reads">;
  minds: { list(): readonly Mind[] };
  checkTargets: { mind(targetId: string): Mind | undefined };
  documents: { searchableBySize(documentIds?: readonly string[]): readonly { id: string }[] };
  embedding: { localOnly(): boolean };
  consent: { allows(flowId: "hosted-agents", service: ReturnType<typeof serviceOf>): boolean };
}

/** What a program IncarnaMind starts may reach in a Note or a check, and why it must stop. */
export function createHostedReach(deps: HostedReachDeps) {
  const askable = (mindId: string | null) =>
    deps.agents.askable(mindId, undefined, { hosted: true });
  const folderOf = (mindId: string) =>
    (deps.minds.list().find((each) => each.id === mindId) ?? deps.checkTargets.mind(mindId))
      ?.folderId;

  // A Check the User presses sends a Note, file or Canvas in no Folder to a program that may run
  // though it may not ask there (#4292, ADR-0013): access admits it to that pressed Check's grant
  // alone, and a Folder it wasn't given or a walled one stays out.
  const checkable = (mindId: string) => askable(folderOf(mindId) === null ? null : mindId);

  // A Check a program in the Note's conversation starts itself keeps to the Note's own reach.
  const pressed = (target: CheckTarget) => target.kind === "note" && target.pressed === true;

  const heldBack = (pairing: AgentPairing, mindId: string, pressedCheck = false) => {
    // Local mode pauses every pairing, so it comes before the reach it takes away.
    if (deps.embedding.localOnly()) return "local-mode" as const;
    const may = pressedCheck ? checkable(mindId) : askable(mindId);
    if (!may.some((each) => each.id === pairing.id)) return "access" as const;
    // An acceptance from before the flow grew still counts for what was allowed then.
    return deps.consent.allows("hosted-agents", serviceOf(pairing))
      ? null
      : ("taken-back" as const);
  };

  /** The Documents this program may search in a Check of `mindId`. */
  const checkReach = (pairingId: string, mindId: string): Set<string> => {
    const all = deps.documents.searchableBySize(undefined).map((each) => each.id);
    const named = { folderIds: [], documentIds: all };
    return new Set(deps.agents.reads(pairingId, named, mindId, { hosted: true }).documentIds);
  };

  return {
    heldBack,

    /** The programs a Check of this target may run on now, the one connected or used last first. */
    checkAskable: (target: CheckTarget) =>
      pressed(target) ? checkable(target.scopeMindId) : askable(target.scopeMindId),

    checkHeldBack: (pairing: AgentPairing, target: CheckTarget) =>
      heldBack(pairing, target.scopeMindId, pressed(target)),

    checkReach,

    /**
     * The program a Check of `mindId` would run on and how many Documents it may search, when that
     * is fewer than every Document; null otherwise.
     */
    reachOf(mindId: string): { agent: string; documents: number } | null {
      const pairing = checkable(mindId)[0];
      if (!pairing) return null;
      const every = deps.documents.searchableBySize(undefined).length;
      const documents = checkReach(pairing.id, mindId).size;
      return documents < every ? { agent: pairing.name, documents } : null;
    },
  };
}
