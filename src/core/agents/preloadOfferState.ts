import type { Effect } from "../api";
import { type AgentCheckTask, AgentRefusedError } from "./access";
import type { ConversationHears } from "./askedChecks";
import {
  createPreparedPreloadDelivery,
  type PreparedPreloadDelivery,
  resolvePreparedPreloadDelivery,
} from "./preloadCheckPassages";
import {
  buildOfferPreloadState,
  type PendingPreloadOffer,
  type SilentPreloadState,
} from "./preloadCheckTask";

export interface PreloadOfferActivity {
  pairingId: string;
  tool: "check_mind_yourself";
  summary: string;
  outcome: "done";
  problem: null;
  count: number;
  documentIds: string[];
  effects: Effect[];
  durationMs: 0;
}

export function createPreloadOfferState<R>(deps: {
  pairingId: string;
  readDocumentsEffect: Effect;
  clipSummary: (title: string) => string;
  liveReach: () => ReadonlySet<string>;
  documentsNamed: (documentIds: readonly string[]) => { id: string; contentHash?: string }[];
  passage: (passageId: string) => { contentHash?: string } | null;
  /** How a Transcript's speakers are named now: a rename changes what its Passages show (#4341). */
  speakersOf: (documentId: string) => string;
  recordDisclosure: (docIds: readonly string[]) => void;
  recordActivity: (entry: PreloadOfferActivity) => void;
  reportError: (error: unknown) => void;
}) {
  const withSpeakers = (versions: Map<string, string | undefined>) => {
    for (const [id, hash] of versions) {
      if (hash !== undefined) versions.set(id, `${hash}\u0002${deps.speakersOf(id)}`);
    }
    return versions;
  };
  const drawnVersions = (passages: readonly { passageId: string; documentId: string }[]) => {
    const ids = [...new Set(passages.map((each) => each.documentId))];
    const versions = new Map(deps.documentsNamed(ids).map((doc) => [doc.id, doc.contentHash]));
    const missing = new Set<string>();
    for (const each of passages) {
      const live = deps.passage(each.passageId);
      if (live === null) {
        missing.add(each.documentId);
        versions.delete(each.documentId);
      } else if (!missing.has(each.documentId) && live.contentHash !== undefined) {
        versions.set(each.documentId, live.contentHash);
      }
    }
    return withSpeakers(versions);
  };
  const liveVersions = (documentIds: readonly string[]) =>
    withSpeakers(new Map(deps.documentsNamed(documentIds).map((doc) => [doc.id, doc.contentHash])));
  let nextSilent: SilentPreloadState<AgentCheckTask> | undefined;
  let pending: PendingPreloadOffer<R> | null = null;
  // By the check data each draw gave: a request is handed only its own draw, and its offer is the
  // one a report takes up, whichever draw ended last (#4343).
  const drawn = new Map<
    string,
    { prepared: PreparedPreloadDelivery<R>; offer: PendingPreloadOffer<R>; handed: boolean }
  >();
  let seq = 0;

  return {
    takeSilent: (): SilentPreloadState<AgentCheckTask> | undefined => {
      const current = nextSilent;
      nextSilent = undefined;
      return current;
    },
    pending: () => pending,
    clearPendingFor: (mindId: string) => {
      if (pending?.mindId === mindId) pending = null;
    },
    clearPending: () => {
      pending = null;
    },
    async preload(
      mindId: string,
      preloadChecks: ReturnType<NonNullable<ConversationHears["preloadChecks"]>> | undefined,
      runCheck: () => Promise<AgentCheckTask>,
    ): Promise<string | null> {
      if (preloadChecks?.peekShare?.(mindId)) return null;
      const state = buildOfferPreloadState<R>(
        mindId,
        `o${++seq}`,
        preloadChecks?.checkNumbering?.(mindId),
      );
      let plainFallback: { task: object; sent: R | undefined } | null = null;
      state.setPlainFallback = (task, sent) => {
        plainFallback = { task, sent: sent as R | undefined };
      };
      nextSilent = state;
      try {
        const task = await runCheck();
        if (!state.accepted) return null;
        const versions =
          task.passages && task.passages.length > 0 ? drawnVersions(task.passages) : new Map();
        const prepared = createPreparedPreloadDelivery<R>(
          mindId,
          task,
          plainFallback,
          versions,
          state.accepted.sent,
        );
        drawn.set(prepared.taskJson, { prepared, offer: state.accepted, handed: false });
        return prepared.taskJson;
      } finally {
        nextSilent = undefined;
      }
    },
    deliver(taskJson: string, record?: boolean): string | null {
      const own = drawn.get(taskJson);
      if (!own) return null;
      const current = own.prepared;
      // A request built with `record` false still goes, as a runner that sends `prompt` sends it;
      // one built with no `record` is only measured, and is handed nothing (#4341).
      if (record !== undefined && !own.handed) {
        own.handed = true;
        pending = own.offer;
      }
      let reach: ReadonlySet<string>;
      let versions: ReadonlyMap<string, string | undefined>;
      try {
        reach = deps.liveReach();
        versions =
          current.passageDocIds.length > 0 ? liveVersions(current.passageDocIds) : new Map();
      } catch (error) {
        if (record && pending?.task === own.offer.task) pending = null;
        if (!(error instanceof AgentRefusedError)) deps.reportError(error);
        return null;
      }
      return resolvePreparedPreloadDelivery(
        current,
        reach,
        versions,
        {
          onSent: (sent) => {
            if (pending?.task === own.offer.task) pending = { ...pending, sent };
          },
          onDisclose: (docIds, count) => {
            deps.recordDisclosure(docIds);
            try {
              deps.recordActivity({
                pairingId: deps.pairingId,
                tool: "check_mind_yourself",
                summary: deps.clipSummary(current.mindTitle),
                outcome: "done",
                problem: null,
                count,
                documentIds: [...docIds],
                effects: [
                  { action: "read", scope: { kind: "mind", mindId: current.mindId } },
                  deps.readDocumentsEffect,
                ],
                durationMs: 0,
              });
            } catch (error) {
              deps.reportError(error);
            }
          },
        },
        record === true,
      );
    },
  };
}
