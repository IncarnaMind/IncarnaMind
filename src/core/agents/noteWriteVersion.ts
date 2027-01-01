import type * as Y from "yjs";
import { decisionsOn, pendingProposals } from "../../shared/proposals";
import {
  movedAnchorFor,
  type ToldVersionEntry,
  type ToldVersionsState,
  versionFromOtherNote,
} from "./namedNotePlaces";
import { type Beside, besideOf, changedCause, writtenOver, wroteSince } from "./noteWriteCause";
import {
  type AskedChange,
  isFirstWriteAddOnly,
  resolveBareAdd,
  type Say,
  throwIfOutOfRange,
} from "./noteWritePlace";
import { invalidNoteWrite } from "./noteWriteRefusal";
import { isEmptyNoteForFirstWrite, type NamedNote, type Settled, settledOf } from "./proposals";

import { AgentRefusedError } from "./refusals";

/** Who changed other parts of the Note than a landed write names: null when nobody did. */
export type ChangedElsewhere = "user" | "agent" | null;

export interface BuiltOnToldResult {
  changes: AskedChange[];
  read: readonly { name: string; blockId: string }[];
  prevKnown: ReadonlySet<number> | null;
  prevMovedFrom: number | null;
  placedAtEndFromRead: boolean;
  placedAfterAccepted: string | null;
  elsewhere: ChangedElsewhere;
}

export type InspectedNoteVersion =
  | { ok: true; kind: "empty"; note: NamedNote; emptyNote: boolean }
  | { ok: true; kind: "no-record"; note: NamedNote; currentBlocks: ReadonlyMap<number, string> }
  | {
      ok: true;
      kind: "told";
      note: NamedNote;
      then: ToldVersionEntry;
      effective: ToldVersionEntry;
      settled: Settled;
      now: ReadonlyMap<string, number>;
      waitingStillPending: boolean;
      waitingRejected: boolean;
      waitingAccepted: boolean;
      /** Set when the Note changed since `then`: each Block a write names is checked on its own. */
      beside: Beside | null;
    }
  | { ok: false; reason: "too-long" }
  | {
      ok: false;
      reason: "conflict";
      kept: ToldVersionsState | undefined;
      then: ToldVersionEntry | undefined;
      settled: Settled;
    };

export type ValidNoteVersion = Extract<InspectedNoteVersion, { ok: true }>;

/** The form `targetHash` gives a version; one from before a restart or of another Note has it too. */
const ISSUED_VERSION = /^[0-9a-z]{8,11}$/;

/**
 * Inspects a Note's live Yjs state against `version` once so both landed writes and streamed
 * drafts evaluate the exact same version rules without retaining the live `Y.XmlFragment`.
 */
export function inspectNoteVersion(input: {
  blocks: Y.XmlFragment;
  note: NamedNote;
  version: string;
  versions: ReadonlyMap<string, ToldVersionsState>;
  key: string;
  pairingId: string;
  mindId?: string;
  conversationId?: string;
  reaches: (attributes: Record<string, unknown>) => boolean;
}): InspectedNoteVersion {
  const {
    blocks,
    note,
    version,
    versions,
    key,
    pairingId,
    mindId = "",
    conversationId,
    reaches,
  } = input;
  if (version.length > 100) return { ok: false, reason: "too-long" };
  if (version === "") {
    return { ok: true, kind: "empty", note, emptyNote: isEmptyNoteForFirstWrite(blocks) };
  }
  const kept = versions.get(key);
  const then = kept?.told.find((each) => each.version === version);
  if (!then && note.version === version) {
    const currentBlocks = new Map(
      note.paragraphs.map((paragraph) => [Number(paragraph.name.slice(1)), paragraph.blockId]),
    );
    return { ok: true, kind: "no-record", note, currentBlocks };
  }
  // A made-up version, such as "0", has nothing to write over in an empty Note. After this
  // program's own write, the same call may be a retry of one the User has undone: it stays refused.
  if (
    !then &&
    !kept?.wrote &&
    !ISSUED_VERSION.test(version) &&
    !versionFromOtherNote(versions, pairingId, mindId, version) &&
    isEmptyNoteForFirstWrite(blocks)
  ) {
    return { ok: true, kind: "empty", note, emptyNote: true };
  }
  const settled = settledOf(blocks, pairingId, reaches);
  if (!then) return { ok: false, reason: "conflict", kept, then, settled };
  const moved = note.version !== version && then.settled !== settled.version;
  // Built before its own later write, a call may be a retry that already landed: it stays refused.
  if (moved && wroteSince(kept, then)) {
    return { ok: false, reason: "conflict", kept, then, settled };
  }
  const now = new Map(
    note.paragraphs.map((paragraph) => [paragraph.blockId, Number(paragraph.name.slice(1))]),
  );
  // A write lands beside the User's edits: what it names is checked Block by Block (#4392).
  const beside = moved
    ? besideOf({ blocks, version, versions, kept, then, settled, pairingId, mindId, now })
    : null;
  const convLast =
    conversationId !== undefined ? kept?.lastCallByConversation?.get(conversationId) : undefined;
  const effective =
    conversationId !== undefined ? (convLast ?? { ...then, act: "given" as const }) : then;
  const waitingStillPending =
    effective.act === "waiting" &&
    effective.waitingRequest !== undefined &&
    pendingProposals(blocks).some((ref) => ref.request === effective.waitingRequest);
  const waitingRejected =
    effective.act === "waiting" &&
    !waitingStillPending &&
    effective.waitingRequest !== undefined &&
    blocks.doc != null &&
    decisionsOn(blocks.doc, effective.waitingRequest).rejected > 0;
  const waitingAccepted =
    effective.act === "waiting" &&
    !waitingStillPending &&
    !waitingRejected &&
    effective.settled === settled.version;
  return {
    ok: true,
    kind: "told",
    note,
    then,
    effective,
    settled,
    now,
    waitingStillPending,
    waitingRejected,
    waitingAccepted,
    beside,
  };
}

const emptyBuilt = (changes: AskedChange[]): Omit<BuiltOnToldResult, "read"> => ({
  changes,
  elsewhere: null,
  prevKnown: new Set<number>(),
  prevMovedFrom: null,
  placedAtEndFromRead: false,
  placedAfterAccepted: null,
});

export function resolveVersionedChanges(
  inspected: ValidNoteVersion,
  resolvedAsked: readonly AskedChange[],
  t: Say,
  isOpening = true,
  versionlessInsert = false,
): Omit<BuiltOnToldResult, "read"> {
  if (inspected.kind === "empty") {
    if (!isFirstWriteAddOnly(resolvedAsked)) {
      throw invalidNoteWrite(t, "reread", "agents.propose.version");
    }
    if (!versionlessInsert && !inspected.emptyNote) {
      throw new AgentRefusedError("changed", t("agents.propose.versionNotEmpty"));
    }
    return emptyBuilt([...resolvedAsked]);
  }
  const firstAsked = resolvedAsked[0];
  const opensWithBareAdd =
    isOpening && firstAsked?.kind === "add" && !firstAsked.end && firstAsked.n === null;
  if (inspected.kind === "no-record") {
    if (opensWithBareAdd) {
      throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddNoRecord");
    }
    throwIfOutOfRange(resolvedAsked, inspected.currentBlocks, t);
    const unknowns: number[] = [];
    for (const change of resolvedAsked) {
      if ((change.kind === "add" && (change.end || change.n === 0)) || change.n === null) continue;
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
    return emptyBuilt([...resolvedAsked]);
  }
  const { note, then, effective, settled, now, beside } = inspected;
  const changedHere = () =>
    new AgentRefusedError("changed", t(`agents.problem.${beside?.cause() ?? "changedByUser"}`));
  const bare = opensWithBareAdd
    ? resolveBareAdd({ ...inspected, effective, t })
    : { goesOn: undefined, placedAtEndFromRead: false, placedAfterAccepted: null };
  const { goesOn, placedAtEndFromRead, placedAfterAccepted } = bare;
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
      // Beside the User's edits the range to read is named as the Note is now.
      const today = [...unknownSet].map((n) => (beside ? now.get(then.blocks.get(n) ?? "") : n));
      if (today.some((n) => n === undefined)) throw changedHere();
      const unknowns = today.filter((n) => n !== undefined).sort((a, b) => a - b);
      const firstU = unknowns[0] ?? 0;
      const lastU = unknowns.at(-1) ?? firstU;
      const from = `¶${firstU}`;
      const to = `¶${lastU}`;
      const movedFrom = then.movedFrom;
      if (!beside && movedFrom !== null && unknowns.every((n) => n >= movedFrom)) {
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
      return isOpening && index === 0 && goesOn !== undefined ? { ...change, n: goesOn } : change;
    }
    const blockId = then.blocks.get(change.n);
    if (blockId === undefined) return change;
    for (const id of writtenOver(change, blockId, note)) {
      const was = then.kept.get(id);
      const is = settled.kept.get(id);
      if (beside && (was === undefined || was.content !== is?.content)) throw changedHere();
      if (was?.users !== is?.users) {
        throw new AgentRefusedError("changed", t("agents.problem.changedByUser"));
      }
      if (was?.reach !== is?.reach) {
        throw new AgentRefusedError("changed", t("agents.problem.citedOutOfReach"));
      }
    }
    const n = now.get(blockId) ?? (change.kind === "add" ? beside?.after(blockId) : undefined);
    if (n === undefined && beside) throw changedHere();
    if (n === undefined) throw new AgentRefusedError("changed", t("agents.problem.changedByYou"));
    return { ...change, n };
  });
  const cause = beside?.cause();
  return {
    changes,
    elsewhere:
      !cause || cause === "changedByYou" ? null : cause === "changedByUser" ? "user" : "agent",
    prevKnown: then.known,
    prevMovedFrom: then.movedFrom,
    placedAtEndFromRead,
    placedAfterAccepted,
  };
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
  conversationId?: string;
  reaches: (attributes: Record<string, unknown>) => boolean;
  t: Say;
  versionlessInsert?: boolean;
}): BuiltOnToldResult {
  const { note, resolvedAsked, t, versionlessInsert = false } = input;
  const inspected = inspectNoteVersion(input);
  if (!inspected.ok) {
    if (inspected.reason === "too-long")
      throw invalidNoteWrite(t, "reread", "agents.propose.version");
    const cause = changedCause({ ...input, ...inspected });
    if (cause === "wrongNoteVersion")
      throw invalidNoteWrite(t, "reread", "agents.problem.wrongNoteVersion");
    throw new AgentRefusedError("changed", t(`agents.problem.${cause}`));
  }
  const resolved = resolveVersionedChanges(inspected, resolvedAsked, t, true, versionlessInsert);
  const read =
    inspected.kind === "empty"
      ? note.paragraphs.map(({ name, blockId }) => ({ name, blockId }))
      : inspected.kind === "no-record"
        ? []
        : [...inspected.then.blocks].map(([n, blockId]) => ({ name: `¶${n}`, blockId }));
  return { ...resolved, read };
}
