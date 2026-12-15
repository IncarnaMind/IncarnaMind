import type * as Y from "yjs";
import { decisionsOn, pendingProposals } from "../../shared/proposals";
import {
  movedAnchorFor,
  resolveChangeEnd,
  TOP_ENDED_AT,
  type ToldVersionsState,
  versionFromOtherAgent,
  versionFromOtherNote,
} from "./namedNotePlaces";
import {
  type AskedChange,
  isFirstWriteAddOnly,
  type Say,
  throwIfOutOfRange,
} from "./noteWritePlace";
import { invalidNoteWrite } from "./noteWriteRefusal";
import { isEmptyNoteForFirstWrite, type NamedNote, settledOf } from "./proposals";
import { AgentRefusedError } from "./refusals";

export interface BuiltOnToldResult {
  changes: AskedChange[];
  read: readonly { name: string; blockId: string }[];
  prevKnown: ReadonlySet<number> | null;
  prevMovedFrom: number | null;
  placedAtEndFromRead: boolean;
  placedAfterAccepted: string | null;
}

/** Validates `version` and resolves `resolvedAsked` paragraph names against the told Note version. */
export function resolveBuiltOnTold(input: {
  blocks: Y.XmlFragment;
  note: NamedNote;
  version: string;
  resolvedAsked: readonly AskedChange[];
  versions: ReadonlyMap<string, ToldVersionsState>;
  key: string;
  pairingId: string;
  mindId: string;
  reaches: (attributes: Record<string, unknown>) => boolean;
  t: Say;
}): BuiltOnToldResult {
  const { blocks, note, version, resolvedAsked, versions, key, pairingId, mindId, reaches, t } =
    input;
  if (version === "") {
    if (!isFirstWriteAddOnly(resolvedAsked)) {
      throw invalidNoteWrite(t, "reread", "agents.propose.version");
    }
    if (!isEmptyNoteForFirstWrite(blocks)) {
      throw new AgentRefusedError("changed", t("agents.propose.versionNotEmpty"));
    }
    return {
      changes: [...resolvedAsked],
      read: note.paragraphs.map(({ name, blockId }) => ({ name, blockId })),
      prevKnown: new Set<number>(),
      prevMovedFrom: null,
      placedAtEndFromRead: false,
      placedAfterAccepted: null,
    };
  }
  const kept = versions.get(key);
  const then = kept?.told.find((each) => each.version === version);
  const firstAsked = resolvedAsked[0];
  const opensWithBareAdd = firstAsked?.kind === "add" && !firstAsked.end && firstAsked.n === null;
  if (!then && note.version === version) {
    if (opensWithBareAdd) {
      throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddNoRecord");
    }
    const currentBlocks = new Map(
      note.paragraphs.map((paragraph) => [Number(paragraph.name.slice(1)), paragraph.blockId]),
    );
    throwIfOutOfRange(resolvedAsked, currentBlocks, t);
    const unknowns: number[] = [];
    for (const change of resolvedAsked) {
      if (change.kind === "add" && change.end) continue;
      if (change.n === null) continue;
      if (change.kind === "add" && change.n === 0) continue;
      unknowns.push(change.n);
    }
    if (unknowns.length > 0) {
      unknowns.sort((a, b) => a - b);
      const firstU = unknowns[0];
      const lastU = unknowns.at(-1);
      throw new AgentRefusedError(
        "changed",
        firstU !== undefined && lastU !== undefined
          ? t("agents.propose.namesNoRecordFrom", { from: `¶${firstU}`, to: `¶${lastU}` })
          : t("agents.propose.namesNoRecord"),
      );
    }
    return {
      changes: [...resolvedAsked],
      read: [],
      prevKnown: new Set<number>(),
      prevMovedFrom: null,
      placedAtEndFromRead: false,
      placedAfterAccepted: null,
    };
  }
  const settled = settledOf(blocks, pairingId, reaches);
  if (!then || (note.version !== version && then.settled !== settled.version)) {
    if (!then && versionFromOtherNote(versions, pairingId, mindId, version)) {
      throw invalidNoteWrite(t, "reread", "agents.problem.wrongNoteVersion");
    }
    const rawVersion = settledOf(blocks, "", () => false).version;
    const otherAgent =
      kept?.wrote !== settled.version &&
      versionFromOtherAgent(
        versions,
        pairingId,
        mindId,
        rawVersion,
        (otherPairingId) => settledOf(blocks, otherPairingId, () => false).version,
      );
    const cause =
      kept?.wrote === settled.version
        ? "changedByYou"
        : otherAgent
          ? "changedByAnotherAgent"
          : !then
            ? "versionOutOfDate"
            : "changedByUser";
    throw new AgentRefusedError("changed", t(`agents.problem.${cause}`));
  }
  const now = new Map(
    note.paragraphs.map((paragraph) => [paragraph.blockId, Number(paragraph.name.slice(1))]),
  );
  const noteTitled = note.paragraphs[0]?.name === "¶0";
  const latest = kept?.told.at(-1);
  const effective = latest && latest.settled === settled.version ? latest : then;
  let goesOn: number | undefined;
  let placedAtEndFromRead = false;
  let placedAfterAccepted: string | null = null;
  if (opensWithBareAdd) {
    if (effective.act === "waiting") {
      const stillWaiting =
        effective.waitingRequest !== undefined &&
        pendingProposals(blocks).some((ref) => ref.request === effective.waitingRequest);
      if (stillWaiting) {
        throw invalidNoteWrite(t, "waiting", "agents.propose.bareAddWaiting");
      }
      const accepted =
        effective.settled === settled.version &&
        (effective.waitingRequest === undefined ||
          !blocks.doc ||
          decisionsOn(blocks.doc, effective.waitingRequest).rejected === 0);
      if (!accepted) {
        throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddDeclined");
      }
      const ended = effective.waitingEnd ? resolveChangeEnd(effective.waitingEnd, note) : null;
      const resolvedEnd = ended === null ? undefined : ended === TOP_ENDED_AT ? 0 : now.get(ended);
      if (resolvedEnd === undefined) {
        throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddAcceptedUnknown");
      }
      goesOn = resolvedEnd;
      placedAfterAccepted = resolvedEnd === 0 ? (noteTitled ? "¶0" : "top") : `¶${resolvedEnd}`;
    } else if (effective.act === "read") {
      placedAtEndFromRead = true;
    } else {
      const resolvedEnd =
        effective.endedAt === undefined
          ? undefined
          : effective.endedAt === TOP_ENDED_AT
            ? 0
            : now.get(effective.endedAt);
      if (resolvedEnd === undefined) {
        throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddUnknown");
      }
      goesOn = resolvedEnd;
    }
  }
  throwIfOutOfRange(resolvedAsked, then.blocks, t);
  if (then.known !== null) {
    const unknownSet = new Set<number>();
    for (const change of resolvedAsked) {
      if ((change.kind === "add" && change.end) || change.n === null) continue;
      if (change.n === 0 && change.kind === "add") continue;
      if (then.known.has(change.n)) continue;
      unknownSet.add(change.n);
    }
    if (unknownSet.size > 0) {
      const unknowns = [...unknownSet].sort((a, b) => a - b);
      const firstU = unknowns[0] ?? 0;
      const lastU = unknowns.at(-1) ?? firstU;
      const from = `¶${firstU}`;
      const to = `¶${lastU}`;
      const movedFrom = then.movedFrom;
      if (movedFrom !== null && unknowns.every((n) => n >= movedFrom)) {
        const { after, startFrom } = movedAnchorFor(firstU, movedFrom, then.known, then.blocks);
        throw new AgentRefusedError(
          "changed",
          after !== null
            ? t("agents.propose.movedUnknown", { after, from, to })
            : t("agents.propose.movedUnknown.start", { startFrom, from, to }),
        );
      }
      const names = firstU === lastU ? from : `${from}–${to}`;
      throw new AgentRefusedError("changed", t("agents.propose.unreadName", { names, from, to }));
    }
  }
  const changes = resolvedAsked.map((change, index) => {
    if (change.kind === "add" && change.end) return change;
    if (change.n === null) {
      return index === 0 && goesOn !== undefined ? { ...change, n: goesOn } : change;
    }
    const blockId = then.blocks.get(change.n);
    if (blockId === undefined) return change;
    if (change.kind !== "add") {
      const was = then.kept.get(blockId);
      const is = settled.kept.get(blockId);
      if (was?.users !== is?.users) {
        throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
      }
      if (was?.reach !== is?.reach) {
        throw new AgentRefusedError("changed", t("agents.problem.citedOutOfReach"));
      }
    }
    const n = now.get(blockId);
    if (n === undefined) throw new AgentRefusedError("changed", t("agents.problem.changedByYou"));
    return { ...change, n };
  });
  const read = [...then.blocks].map(([n, blockId]) => ({ name: `¶${n}`, blockId }));
  return {
    changes,
    read,
    prevKnown: then.known,
    prevMovedFrom: then.movedFrom,
    placedAtEndFromRead,
    placedAfterAccepted,
  };
}
