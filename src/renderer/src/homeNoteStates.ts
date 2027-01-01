import type { Mind, MindContentSnapshot } from "../../core/api";
import { noteWriterOf } from "../../shared/noteWriter";
import {
  type DecodedHomeSnapshot,
  decodeHomeSnapshot,
  type HomeReadingContext,
  type NoteReading,
  type NoteSnapshot,
  yieldRendererTurn,
} from "./noteState";

export type HomeNoteTarget = Pick<Mind, "id" | "folderId">;
export type HomeSharedContext = Omit<HomeReadingContext, "folderId">;
export type HomeSnapshot = MindContentSnapshot;
/** A Note's reading, with the outside agent that wrote it whole, if one did (#3306). */
export type HomeNoteReading = NoteReading & { writer: string | null };

/**
 * Whether the core has worked out what frames the Note's results (`MindContentSnapshot.judged`):
 * until it has, its row waits, as for a Note still loading (#3986).
 */
export const framingKnown = (snapshot: HomeSnapshot): snapshot is HomeSnapshot & NoteSnapshot =>
  snapshot.judged !== null;

/** How long Notes are read in one go before the window gets a turn. */
const SLICE_MS = 16;

interface CachedSnapshot {
  decoded: DecodedHomeSnapshot;
  snapshot: HomeSnapshot;
  folderId: string | null;
  gen: number;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => {
  if (a.byteLength !== b.byteLength) return false;
  for (let at = 0; at < a.byteLength; at++) if (a[at] !== b[at]) return false;
  return true;
};

/** Whether a Note read again holds what was decoded already, so it needn't be decoded again. */
const sameSnapshot = (a: HomeSnapshot, b: HomeSnapshot) =>
  JSON.stringify([a.cellFigures, a.footing, a.judged ?? null]) ===
    JSON.stringify([b.cellFigures, b.footing, b.judged ?? null]) && sameBytes(a.state, b.state);

export interface HomeNoteStateReaderOptions {
  readMindContents: (mindIds: readonly string[]) => Promise<HomeSnapshot[]>;
  onChange: (states: ReadonlyMap<string, HomeNoteReading>) => void;
  onError: (error: unknown) => void;
  onDisposedError?: (error: unknown) => void;
  decode?: typeof decodeHomeSnapshot;
}

/**
 * Keeps decoded Mind snapshots in memory for Home so `readMindContents` runs once per Mind on
 * launch, never repeats when the Library or Documents arrive, and on `mind.update` re-reads only
 * the Mind that changed (#3822).
 */
export function createHomeNoteStateReader({
  readMindContents,
  onChange,
  onError,
  onDisposedError,
  decode = decodeHomeSnapshot,
}: HomeNoteStateReaderOptions) {
  let minds: readonly HomeNoteTarget[] = [];
  let folders = new Map<string, string | null>();
  let context: HomeSharedContext = {
    documents: null,
    keptCitationTexts: [],
    library: null,
  };
  let hasSynced = false;
  let disposed = false;
  let fetchGen = 0;
  let evalSeq = 0;
  let contextGen = 0;

  const snapshots = new Map<string, CachedSnapshot>();
  const readings = new Map<string, HomeNoteReading>();
  const requestedGen = new Map<string, number>();
  const evalGenByMind = new Map<string, number>();

  const emit = () => {
    if (!disposed) onChange(new Map(readings));
  };

  const evaluateOne = async (
    mindId: string,
    entry: CachedSnapshot,
  ): Promise<HomeNoteReading | null> => {
    try {
      const reading = await entry.decoded.read({
        ...context,
        folderId: folders.get(mindId) ?? null,
      });
      return { ...reading, writer: noteWriterOf(entry.decoded.doc)?.agent ?? null };
    } catch (error) {
      // One Mind's content this version can't read must not blank every other row's state.
      console.warn(`Couldn't read the state of Mind ${mindId}; its row shows the snippet.`, error);
      return null;
    }
  };

  let sliceStart = 0;
  const giveTurn = async () => {
    if (performance.now() - sliceStart < SLICE_MS) return;
    await yieldRendererTurn();
    sliceStart = performance.now();
  };

  const toEvaluate = new Set<string>();
  let evaluating = false;

  /**
   * Reads the Notes again in rounds, each Note against what is known as its turn comes. Every round
   * ends, so with Documents changing all the while no Note is left waiting for the last of them.
   */
  const evaluateIds = async (ids: readonly string[]) => {
    for (const mindId of ids) toEvaluate.add(mindId);
    if (evaluating) return;
    evaluating = true;
    try {
      while (toEvaluate.size > 0) {
        const round = [...toEvaluate];
        toEvaluate.clear();
        let changed = false;
        for (const mindId of round) {
          await giveTurn();
          if (disposed) return;
          const entry = snapshots.get(mindId);
          if (!entry || !folders.has(mindId)) continue;
          const gen = ++evalSeq;
          evalGenByMind.set(mindId, gen);
          const reading = await evaluateOne(mindId, entry);
          if (disposed) return;
          if (evalGenByMind.get(mindId) !== gen || snapshots.get(mindId) !== entry) continue;
          if (!folders.has(mindId)) continue;
          if (reading) {
            readings.set(mindId, reading);
          } else {
            readings.delete(mindId);
          }
          changed = true;
        }
        if (changed) emit();
      }
    } finally {
      evaluating = false;
    }
  };

  const fetchIds = (ids: readonly string[]) => {
    if (disposed || ids.length === 0) return;
    const gen = ++fetchGen;
    for (const id of ids) requestedGen.set(id, gen);
    readMindContents(ids)
      .then(async (fetched) => {
        if (disposed) return;
        const byId = new Map(fetched.map((snapshot) => [snapshot.mindId, snapshot]));
        let changed = false;
        for (const mindId of ids) {
          await giveTurn();
          if (disposed) return;
          if (requestedGen.get(mindId) !== gen) continue;
          const snapshot = byId.get(mindId);
          if (!snapshot || !framingKnown(snapshot) || !folders.has(mindId)) {
            const old = snapshots.get(mindId);
            if (old) {
              old.decoded.dispose();
              snapshots.delete(mindId);
            }
            if (readings.delete(mindId)) changed = true;
            continue;
          }
          const known = snapshots.get(mindId);
          let decoded: DecodedHomeSnapshot;
          try {
            decoded =
              known && sameSnapshot(known.snapshot, snapshot)
                ? known.decoded
                : await decode(snapshot);
          } catch (error) {
            console.warn(
              `Couldn't read the state of Mind ${mindId}; its row shows the snippet.`,
              error,
            );
            if (readings.delete(mindId)) changed = true;
            continue;
          }
          const current = snapshots.get(mindId);
          if (disposed || requestedGen.get(mindId) !== gen || !folders.has(mindId)) {
            if (current?.decoded !== decoded) decoded.dispose();
            continue;
          }
          if (current && current.decoded !== decoded) current.decoded.dispose();
          const entry: CachedSnapshot = {
            decoded,
            snapshot,
            folderId: folders.get(mindId) ?? null,
            gen,
          };
          snapshots.set(mindId, entry);
          const ownEvalGen = ++evalSeq;
          evalGenByMind.set(mindId, ownEvalGen);
          const ctxBefore = contextGen;
          const reading = await evaluateOne(mindId, entry);
          if (
            disposed ||
            snapshots.get(mindId) !== entry ||
            evalGenByMind.get(mindId) !== ownEvalGen
          )
            continue;
          const finalReading =
            contextGen !== ctxBefore ? await evaluateOne(mindId, entry) : reading;
          if (
            disposed ||
            snapshots.get(mindId) !== entry ||
            evalGenByMind.get(mindId) !== ownEvalGen
          )
            continue;
          if (finalReading) {
            readings.set(mindId, finalReading);
          } else {
            readings.delete(mindId);
          }
          changed = true;
        }
        if (changed && !disposed) emit();
      })
      .catch((error: unknown) => {
        if (disposed) {
          onDisposedError?.(error);
          return;
        }
        for (const id of ids) {
          if (requestedGen.get(id) === gen && !snapshots.has(id)) requestedGen.delete(id);
        }
        onError(error);
      });
  };

  return {
    sync(nextMinds: readonly HomeNoteTarget[], nextContext: HomeSharedContext) {
      if (disposed) return;
      const contextChanged =
        hasSynced &&
        (context.documents !== nextContext.documents ||
          context.keptCitationTexts !== nextContext.keptCitationTexts ||
          context.library !== nextContext.library);
      if (contextChanged) contextGen++;
      // Table figures are read against the Documents' versions and the Library (#3822).
      const tablesReadAgain =
        hasSynced &&
        (context.documents !== nextContext.documents || context.library !== nextContext.library);
      hasSynced = true;
      minds = nextMinds;
      context = nextContext;
      const nextFolders = new Map(nextMinds.map((mind) => [mind.id, mind.folderId]));
      folders = nextFolders;

      let removed = false;
      for (const [id, entry] of [...snapshots.entries()]) {
        if (!nextFolders.has(id)) {
          entry.decoded.dispose();
          snapshots.delete(id);
          requestedGen.delete(id);
          evalGenByMind.delete(id);
          if (readings.delete(id)) removed = true;
        }
      }
      for (const id of [...requestedGen.keys()]) {
        if (!nextFolders.has(id)) {
          requestedGen.delete(id);
          evalGenByMind.delete(id);
        }
      }

      if (nextMinds.length === 0) {
        if (readings.size > 0 || removed) {
          readings.clear();
          emit();
        }
        return;
      }

      const toFetch: string[] = [];
      const toReevaluate: string[] = [];
      for (const mind of nextMinds) {
        const entry = snapshots.get(mind.id);
        if (!entry) {
          if (!requestedGen.has(mind.id)) toFetch.push(mind.id);
          continue;
        }
        if (entry.folderId !== mind.folderId) {
          if (entry.decoded.hasTables) {
            toFetch.push(mind.id);
          } else {
            entry.folderId = mind.folderId;
            toReevaluate.push(mind.id);
          }
          continue;
        }
        if (tablesReadAgain && entry.decoded.hasTables) toFetch.push(mind.id);
        else if (contextChanged) toReevaluate.push(mind.id);
      }

      if (removed && toReevaluate.length === 0) emit();
      if (toFetch.length > 0) fetchIds(toFetch);
      if (toReevaluate.length > 0) void evaluateIds(toReevaluate);
    },

    refresh(mindIds: readonly string[]) {
      if (disposed) return;
      const listed = new Set(minds.map((mind) => mind.id));
      const changed = [...new Set(mindIds)].filter((id) => listed.has(id));
      if (changed.length > 0) fetchIds(changed);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const entry of snapshots.values()) entry.decoded.dispose();
      snapshots.clear();
      readings.clear();
      requestedGen.clear();
      evalGenByMind.clear();
    },
  };
}
