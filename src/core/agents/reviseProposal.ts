import type * as Y from "yjs";
import type { AppliedBlockRevertEntry } from "../../shared/appliedBlockRevert";
import {
  type AppliedChangeRecord,
  writeAppliedChangeRecord,
} from "../../shared/appliedChangeRecord";
import { revertOfChange } from "../../shared/changeRevert";
import type { ProposalSummary } from "../../shared/changeSummary";
import { decideProposals, pendingProposals, type ResolvedProposal } from "../../shared/proposals";
import { MIND_SETTINGS_FIELD, type NoteReviseProposal } from "../api";
import { InvalidInputError } from "../errors";
import type { EarlierNotes } from "../meetings/earlierNotes";
import type { ChosenWords } from "./leftOutNote";
import { blockedUnkeptOwnIds } from "./unkeptTyped";

const MAX_REVISE_IDS = 64;

/** Validates an optional `reviseProposal` payload on a Note request (#3655). */
export function parseReviseProposal(value: unknown): NoteReviseProposal | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const raw = value as Record<string, unknown>;
  const request = typeof raw.request === "string" ? raw.request.trim() : "";
  if (request === "" || request.length > 200 || !Array.isArray(raw.ids)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const ids = raw.ids.filter((id): id is string => typeof id === "string" && id.trim() !== "");
  if (ids.length === 0 || ids.length > MAX_REVISE_IDS || ids.length !== raw.ids.length) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return { request, ids };
}

/**
 * Checks whether `candidate` still names at least one pending proposal on `mindId`, returning
 * only its live proposal ids, or `undefined` once the Change Card is settled or gone (#822).
 */
export function liveReviseProposal(
  mindBlocks: (<T>(mindId: string, look: (blocks: Y.XmlFragment) => T) => T) | undefined,
  mindId: string,
  candidate: NoteReviseProposal | undefined,
): NoteReviseProposal | undefined {
  if (!candidate || !mindBlocks) return candidate;
  try {
    const wanted = new Set(candidate.ids);
    const liveIds = [
      ...new Set(
        mindBlocks(mindId, (blocks) =>
          pendingProposals(blocks)
            .filter((ref) => ref.request === candidate.request && wanted.has(ref.id))
            .map((ref) => ref.id),
        ),
      ),
    ];
    return liveIds.length > 0 ? { request: candidate.request, ids: liveIds } : undefined;
  } catch {
    return undefined;
  }
}

/** Validates `reviseProposal`, resolves live ids, and refuses if the User typed in an unkept suggestion. */
export function resolveWritableRevise(
  mindBlocks: (<T>(mindId: string, look: (blocks: Y.XmlFragment) => T) => T) | undefined,
  mindId: string,
  value: unknown,
): NoteReviseProposal | undefined {
  const live = liveReviseProposal(mindBlocks, mindId, parseReviseProposal(value));
  if (
    live &&
    mindBlocks?.(
      mindId,
      (blocks) => blockedUnkeptOwnIds(blocks, withReviseTarget(new Set(), live)).size > 0,
    )
  ) {
    throw new InvalidInputError({ key: "error.noteAsk.typedInProposal" });
  }
  return live;
}

export interface ScopedOwnProposals {
  readonly requests: ReadonlySet<string>;
  readonly revise?: { readonly request: string; readonly ids: ReadonlySet<string> };
  readonly reviseEntries?: ReadonlyMap<string, string>;
  readonly blocked?: ReadonlySet<string>;
}

export type OwnProposals = ReadonlySet<string> | ScopedOwnProposals;

/** Whether `own` matches any request or revision proposal id. */
export function hasOwnProposals(own: OwnProposals | undefined): boolean {
  if (!own) return false;
  if (!("requests" in own)) return own.size > 0;
  return (
    own.requests.size > 0 ||
    (own.revise !== undefined && own.revise.ids.size > 0) ||
    (own.reviseEntries !== undefined && own.reviseEntries.size > 0)
  );
}

/** Whether `ref` belongs to this run's owned requests or the specific Change Card being revised. */
export function matchesOwnProposal(
  ref: { readonly id?: string; readonly request: string } | null | undefined,
  own: OwnProposals | undefined,
): boolean {
  if (!ref || !own) return false;
  if (!("requests" in own)) return own.has(ref.request);
  if (typeof ref.id === "string" && own.blocked?.has(ref.id)) return false;
  if (own.requests.has(ref.request)) return true;
  if (
    own.revise !== undefined &&
    ref.request === own.revise.request &&
    typeof ref.id === "string" &&
    own.revise.ids.has(ref.id)
  ) {
    return true;
  }
  return (
    own.reviseEntries !== undefined &&
    typeof ref.id === "string" &&
    own.reviseEntries.get(ref.id) === ref.request
  );
}

/** Excludes `blocked` proposal ids from `own` without mutating it. */
export function withoutBlockedOwn(
  own: OwnProposals | undefined,
  blocked: ReadonlySet<string>,
): OwnProposals | undefined {
  if (!own || blocked.size === 0) return own;
  if (!("requests" in own)) return { requests: own, blocked };
  return {
    ...own,
    blocked: own.blocked ? new Set([...own.blocked, ...blocked]) : blocked,
  };
}

/** Returns the active revision target for `mindId` from a conversation grant, or undefined. */
export function reviseTargetFor(
  grant:
    | { kind: "conversation"; front: { mindId: string; reviseProposal?: NoteReviseProposal } }
    | { kind: string }
    | undefined,
  mindId: string | undefined,
): NoteReviseProposal | undefined {
  return mindId &&
    grant?.kind === "conversation" &&
    "front" in grant &&
    grant.front.mindId === mindId
    ? grant.front.reviseProposal
    : undefined;
}

/** Scopes a revision to only the target card's proposal ids without mutating `base`. */
export function withReviseTarget(
  base: ReadonlySet<string>,
  target: NoteReviseProposal | null | undefined,
): OwnProposals {
  if (!target || target.ids.length === 0) return base;
  return { requests: base, revise: { request: target.request, ids: new Set(target.ids) } };
}

/** Builds `ownPending` for named reads/writes, honoring an explicit captured `null` (no revision). */
export const ownPendingFor = (
  base: ReadonlySet<string>,
  grant: Parameters<typeof reviseTargetFor>[0],
  mindId: string | undefined,
  captured?: NoteReviseProposal | null,
): OwnProposals =>
  withReviseTarget(base, captured === undefined ? reviseTargetFor(grant, mindId) : captured);

export function removalNeighborsOf(
  placed: readonly { kind: string; at?: number }[],
  before: readonly { blockId: string }[],
  after: readonly { blockId: string; yours?: string; gone?: true }[],
): string[] {
  const firstRemovedAt = placed.reduce(
    (earliest, change) =>
      change.kind === "remove" && change.at !== undefined
        ? Math.min(earliest, change.at)
        : earliest,
    Number.POSITIVE_INFINITY,
  );
  if (!Number.isFinite(firstRemovedAt)) return [];
  const survivingIds = new Set(
    after.filter((p) => p.yours !== "removed" && !p.gone).map((p) => p.blockId),
  );
  const neighbors: string[] = [];
  const afterRemoval = before
    .slice(firstRemovedAt + 1)
    .find((p) => survivingIds.has(p.blockId))?.blockId;
  const beforeRemoval = before
    .slice(0, firstRemovedAt)
    .reverse()
    .find((p) => survivingIds.has(p.blockId))?.blockId;
  if (afterRemoval) neighbors.push(afterRemoval);
  if (beforeRemoval && beforeRemoval !== afterRemoval) neighbors.push(beforeRemoval);
  return neighbors;
}

/** Where `namedOptionsFor` learns which Notes are meetings', and what their earlier notes are. */
export interface MeetingNotes {
  /** Every live Transcript that belongs to a Note (#2528). */
  noteTranscripts(): readonly { mindId: string }[];
  /** What writing a stopped meeting's notes again may replace in its Note (#4319). */
  earlierMeetingNotes?(mindId: string): EarlierNotes | null;
}

/** Builds `NamedOptions` for `access.ts` while keeping captured-absence semantics intact. */
export const namedOptionsFor = (
  own: boolean,
  base: ReadonlySet<string>,
  grant:
    | {
        kind: "conversation";
        front: { mindId: string; reviseProposal?: NoteReviseProposal; meetingNotes?: boolean };
      }
    | { kind: string }
    | undefined,
  mindId: string | undefined,
  captured: NoteReviseProposal | null | undefined,
  t: (
    key: "agents.mind.usersWrote" | "agents.mind.usersChanged" | "agents.mind.othersWrote",
  ) => string,
  meetings?: MeetingNotes,
  chosen?: { chosen?: ChosenWords },
) => {
  const meetingNote =
    mindId !== undefined && meetings?.noteTranscripts().some((each) => each.mindId === mindId);
  // Only while this run writes this Note's meeting notes (#4319).
  const writing =
    grant && "front" in grant && grant.front.mindId === mindId && grant.front.meetingNotes;
  const earlier = meetingNote && writing ? meetings?.earlierMeetingNotes?.(mindId) : null;
  return {
    title: true,
    ...chosen,
    ownPending: ownPendingFor(base, grant, mindId, captured),
    ...((own || meetingNote) && {
      users: {
        wrote: t("agents.mind.usersWrote"),
        changed: t("agents.mind.usersChanged"),
        ...(meetingNote && { allBlocks: true as const }),
        ...(meetingNote && earlier && { earlier, others: t("agents.mind.othersWrote") }),
      },
    }),
  };
};

/** Builds the `made` metadata for an outside-agent proposal batch, keeping revisions un-auto-applied. */
export function outsideAgentMade(
  pairing: { id: string; name: string },
  createdAt: string,
  instruction: string | undefined,
  mode: "standard" | "held" | "core-accept" | "editor-stage",
  fromFixAsk: boolean,
  modelId?: string | null,
) {
  const cleanModel = modelId?.trim() || null;
  return {
    source: "outside-agent" as const,
    agent: pairing.name,
    pairingId: pairing.id,
    ...(cleanModel !== null && { modelId: cleanModel }),
    createdAt,
    ...(instruction !== undefined && { requested: "edit" as const, instruction }),
    ...(mode === "held" && { held: true as const }),
    ...(mode === "editor-stage" && { staging: true as const }),
    ...(fromFixAsk && { fixAsk: true as const }),
  };
}

/** Accepts proposals in core and records a persisted applied-change marker in `MIND_SETTINGS_FIELD`. */
export function acceptCoreProposals(
  blocks: Y.XmlFragment,
  mine: Parameters<typeof decideProposals>[1],
  id: string,
  agent: string,
  appliedAt: string,
  summary: ProposalSummary | null,
): ResolvedProposal[] {
  let resolved: ResolvedProposal[] = [];
  const revert = revertOfChange(blocks, mine, "agent", () => {
    resolved = decideProposals(blocks, mine, "accept");
  });
  recordCoreAppliedChange(blocks.doc, id, agent, appliedAt, summary, resolved, revert);
  return resolved;
}

/** Records a persisted applied-change marker in `MIND_SETTINGS_FIELD` when an agent edit applies in core. */
export function recordCoreAppliedChange(
  doc: Y.Doc | null,
  id: string,
  agent: string | null,
  appliedAt: string,
  summary: ProposalSummary | null,
  resolved: readonly ResolvedProposal[],
  revert?: AppliedBlockRevertEntry[],
): void {
  if (!doc || resolved.length === 0) return;
  const blockIds: string[] = [];
  for (const item of resolved) {
    for (const blockId of item.blockIds) {
      if (!blockIds.includes(blockId)) blockIds.push(blockId);
    }
  }
  if (blockIds.length === 0 && summary?.firstBlockId) {
    blockIds.push(summary.firstBlockId);
  }
  const record: AppliedChangeRecord = {
    id,
    agent,
    appliedAt,
    blockIds,
    changed: summary?.changed ?? 0,
    added: summary?.added ?? 0,
    tables: summary?.tables ?? 0,
    ...(summary?.named && {
      namedStart: summary.named.start,
      namedAdded: summary.named.added,
    }),
    checkpointId: null,
    ...(revert && revert.length > 0 && { revert }),
    requests: [...new Set(resolved.map((item) => item.request))],
  };
  writeAppliedChangeRecord(doc.getMap<unknown>(MIND_SETTINGS_FIELD), record);
}
