import type * as Y from "yjs";
import {
  type AppliedBlockRevertEntry,
  diffFragmentSnapshots,
  snapshotFragment,
} from "../../shared/appliedBlockRevert";
import {
  type AppliedChangeRecord,
  writeAppliedChangeRecord,
} from "../../shared/appliedChangeRecord";
import type { ProposalSummary } from "../../shared/changeSummary";
import { decideProposals, type ResolvedProposal } from "../../shared/proposals";
import { MIND_SETTINGS_FIELD, type NoteReviseProposal } from "../api";
import { InvalidInputError } from "../errors";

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

/** Returns the active revision's request id for `mindId` from a conversation grant, or undefined. */
export function reviseRequestFor(
  grant:
    | { kind: "conversation"; front: { mindId: string; reviseProposal?: NoteReviseProposal } }
    | { kind: string }
    | undefined,
  mindId: string | undefined,
): string | undefined {
  return mindId &&
    grant?.kind === "conversation" &&
    "front" in grant &&
    grant.front.mindId === mindId
    ? grant.front.reviseProposal?.request
    : undefined;
}

/** Joins `reviseReq` into `base` when present without mutating `base`. */
export const withReviseRequest = (
  base: ReadonlySet<string>,
  reviseReq: string | undefined,
): ReadonlySet<string> => (reviseReq ? new Set([...base, reviseReq]) : base);

/** Builds the `made` metadata for an outside-agent proposal batch, keeping revisions un-auto-applied. */
export function outsideAgentMade(
  pairing: { id: string; name: string },
  createdAt: string,
  instruction: string | undefined,
  mode: "standard" | "held" | "core-accept" | "editor-stage",
  fromFixAsk: boolean,
) {
  return {
    source: "outside-agent" as const,
    agent: pairing.name,
    pairingId: pairing.id,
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
  const before = snapshotFragment(blocks, mine);
  const resolved = decideProposals(blocks, mine, "accept");
  const revert = diffFragmentSnapshots(before, snapshotFragment(blocks));
  recordCoreAppliedChange(blocks.doc, id, agent, appliedAt, summary, resolved, revert);
  return resolved;
}

/** Records a persisted applied-change marker in `MIND_SETTINGS_FIELD` when an agent edit applies in core. */
export function recordCoreAppliedChange(
  doc: Y.Doc | null,
  id: string,
  agent: string,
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
  };
  writeAppliedChangeRecord(doc.getMap<unknown>(MIND_SETTINGS_FIELD), record);
}
