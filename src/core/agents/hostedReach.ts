import type { OwnAiRunner } from "../adapters";
import type { AgentPairing, Mind } from "../api";
import type { createEventHub } from "../events";
import { type Agents, serviceOf } from "./index";
import { type CheckTarget, ownAiClientOf } from "./ownRunPrompts";

export interface HostedReachDeps {
  agents: Pick<Agents, "askable" | "reads">;
  minds: { list(): readonly Mind[] };
  checkTargets: {
    mind(targetId: string): Mind | undefined;
    documentOf(targetId: string): { id: string } | null;
  };
  ownAi?: Pick<OwnAiRunner, "installed">;
  documents: { searchableBySize(documentIds?: readonly string[]): readonly { id: string }[] };
  embedding: { localOnly(): boolean };
  consent: { allows(flowId: "hosted-agents", service: ReturnType<typeof serviceOf>): boolean };
  events: Pick<ReturnType<typeof createEventHub>, "on">;
}

const REACH_EVENTS = [
  "agents.changed",
  "privacy.changed",
  "settings.changed",
  "dataFlows.changed",
  "minds.changed",
  "library.changed",
  "library.assignments",
] as const;

/** What a program IncarnaMind starts may reach in a Note or a check, and why it must stop. */
export function createHostedReach(deps: HostedReachDeps) {
  const askable = (mindId: string | null) =>
    deps.agents.askable(mindId, undefined, { hosted: true });
  const folderOf = (mindId: string) =>
    (deps.minds.list().find((each) => each.id === mindId) ?? deps.checkTargets.mind(mindId))
      ?.folderId;

  // A Check the User presses sends a Note or Canvas in no Folder to a program that may run though
  // it may not ask there (#4292, ADR-0013): access admits it to that pressed Check's grant alone,
  // and a Folder it wasn't given or a walled one stays out. The programs that may read it come
  // first. A file stays out: its check would send a Document the program was never given.
  const checkable = (mindId: string) => {
    const reading = askable(mindId);
    if (folderOf(mindId) !== null || deps.checkTargets.documentOf(mindId)) return reading;
    const first = new Set(reading.map((each) => each.id));
    return [...reading, ...askable(null).filter((each) => !first.has(each.id))];
  };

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

    /** Calls `listener` whenever what a program may reach, or whether it may run, can have changed. */
    onReachChange: (listener: () => void) => {
      const off = REACH_EVENTS.map((event) => deps.events.on(event, listener));
      return () => {
        for (const each of off) each();
      };
    },

    /** The programs a Check of this target may run on now, the one connected or used last first. */
    checkAskable: (target: CheckTarget) =>
      pressed(target) ? checkable(target.scopeMindId) : askable(target.scopeMindId),

    checkHeldBack: (pairing: AgentPairing, target: CheckTarget) =>
      heldBack(pairing, target.scopeMindId, pressed(target)),

    checkReach,

    /**
     * The program a Check of `mindId` would run on, the first that can run one here, and how many
     * Documents it may search, when that is fewer than every Document; null otherwise.
     */
    async reachOf(mindId: string): Promise<{ agent: string; documents: number } | null> {
      for (const pairing of checkable(mindId)) {
        const client = ownAiClientOf(pairing);
        if (!client || !(await deps.ownAi?.installed(client))) continue;
        const every = deps.documents.searchableBySize(undefined).length;
        const documents = checkReach(pairing.id, mindId).size;
        return documents < every ? { agent: pairing.name, documents } : null;
      }
      return null;
    },
  };
}
