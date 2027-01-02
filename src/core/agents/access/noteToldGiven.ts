import {
  type ChangeEnd,
  mergeReadKnown,
  resolveChangeEnd,
  type ToldVersionsState,
} from "../namedNotePlaces";
import type { NamedNote, Settled } from "../proposals";

export function toldWriteUpdate(params: {
  unchanged: boolean;
  applied: boolean;
  request: string;
  now: NamedNote;
  adds: ChangeEnd | null;
  known: ReadonlySet<number>;
  movedFrom: number | null;
  rawVersion: string;
  neutralSettled: string;
}) {
  if (params.unchanged) {
    return {
      act: "given" as const,
      readNumbers: null,
      known: params.known,
      movedFrom: params.movedFrom,
    };
  }
  if (params.applied) {
    return {
      act: "applied" as const,
      endedAt: params.adds ? resolveChangeEnd(params.adds, params.now) : null,
      known: params.known,
      movedFrom: params.movedFrom,
      rawVersion: params.rawVersion,
      neutralSettled: params.neutralSettled,
    };
  }
  return {
    act: "waiting" as const,
    waitingRequest: params.request,
    waitingEnd: params.adds,
    known: params.known,
    movedFrom: params.movedFrom,
    rawVersion: params.rawVersion,
    neutralSettled: params.neutralSettled,
  };
}

interface GivenVersionRecord {
  hadEntry: boolean;
  baseKnown: ReadonlySet<number> | null;
  baseMovedFrom: number | null;
  entries: { id: number; readNumbers: readonly number[] | null }[];
}

/**
 * Tracks active preloaded-Note (`"given"`) deliveries per `(key, version)` so rolling back one
 * failed request never removes paragraphs delivered to another request in the same run, nor drops
 * reads carried over from an older version with the same settled text (#4852, #4886).
 */
export function createGivenTracker(deps: {
  versions: Map<string, ToldVersionsState>;
  realReads: ReadonlyMap<string, Set<number> | null>;
  recordGiven: (
    key: string,
    note: NamedNote,
    settled: Settled,
    readNumbers: readonly number[] | null,
  ) => void;
}) {
  const byVersion = new Map<string, GivenVersionRecord>();
  let nextId = 1;

  return (
    key: string,
    note: NamedNote,
    settled: Settled,
    readNumbers: readonly number[] | null,
  ): (() => void) => {
    const version = note.version;
    const rk = `${key}\u0001${version}`;
    let record = byVersion.get(rk);
    if (!record) {
      const prior = deps.versions.get(key)?.told.find((each) => each.version === version);
      record = {
        hadEntry: prior !== undefined,
        baseKnown: prior ? (prior.known === null ? null : new Set(prior.known)) : null,
        baseMovedFrom: prior?.movedFrom ?? null,
        entries: [],
      };
      byVersion.set(rk, record);
    }
    const id = nextId++;
    record.entries.push({ id, readNumbers });
    deps.recordGiven(key, note, settled, readNumbers);
    let undone = false;
    return () => {
      if (undone) return;
      undone = true;
      const active = byVersion.get(rk);
      const base = active ?? record;
      if (active) {
        const at = active.entries.findIndex((each) => each.id === id);
        if (at >= 0) active.entries.splice(at, 1);
        if (active.entries.length === 0) byVersion.delete(rk);
      }
      const remaining = active ? active.entries : [];
      const real = deps.realReads.get(rk);
      if (real === null) return;
      const state = deps.versions.get(key);
      if (!state) return;
      const idx = state.told.findIndex((each) => each.version === version);
      if (idx < 0) return;
      const current = state.told[idx];
      if (!current) return;
      if (!base.hadEntry && remaining.length === 0 && (!real || real.size === 0)) {
        if (current.act !== "given") return;
        const nextTold = state.told.filter((_, i) => i !== idx);
        if (
          nextTold.length === 0 &&
          state.wrote === null &&
          (state.lastCallByConversation?.size ?? 0) === 0
        ) {
          deps.versions.delete(key);
        } else {
          deps.versions.set(key, { ...state, told: nextTold });
        }
        return;
      }
      const allKnown =
        (base.hadEntry && base.baseKnown === null) ||
        remaining.some((each) => each.readNumbers === null);
      let restoredKnown: ReadonlySet<number> | null;
      let restoredMovedFrom: number | null;
      if (allKnown) {
        restoredKnown = null;
        restoredMovedFrom = null;
      } else {
        const nextKnown = new Set<number>();
        if (base.hadEntry) {
          for (const n of base.baseKnown ?? []) nextKnown.add(n);
          restoredMovedFrom = base.baseMovedFrom;
        } else {
          const inherited = mergeReadKnown({
            existing: { ...state, told: state.told.filter((_, i) => i !== idx) },
            version,
            settled: current.settled,
            blocks: current.blocks,
            readNumbers: [],
          });
          for (const n of inherited.known ?? []) nextKnown.add(n);
          restoredMovedFrom = inherited.movedFrom;
        }
        for (const entry of remaining) {
          for (const n of entry.readNumbers ?? []) {
            if (current.blocks.has(n)) nextKnown.add(n);
          }
        }
        for (const n of real ?? []) {
          if (current.blocks.has(n)) nextKnown.add(n);
        }
        restoredKnown = nextKnown;
      }
      const nextTold = state.told.map((each, i) =>
        i === idx ? { ...each, known: restoredKnown, movedFrom: restoredMovedFrom } : each,
      );
      deps.versions.set(key, { ...state, told: nextTold });
    };
  };
}
