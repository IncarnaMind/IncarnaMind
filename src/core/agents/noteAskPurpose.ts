import type { NoteTurnChange } from "../api";
import { InvalidInputError } from "../errors";

/**
 * The exact cited sentence and target Document version for an Update-the-sentence request (#4285),
 * carried on the turn so core enforces that only this sentence changes and cites the new version.
 */
export interface UpdateCitationTarget {
  blockId: string;
  before: string;
  sentence: string;
  after: string;
  /** True when `before` holds only the trailing context of a long Block (>20,000 chars, #4292). */
  beforeClipped?: true;
  /** True when `after` holds only the leading context of a long Block (>20,000 chars, #4292). */
  afterClipped?: true;
  documentId: string;
  newContentHash: string;
  citationId?: string;
  /** The Block's words the program says its rewrite replaces, from its `propose_changes` only (#4637). */
  replaces?: string;
}

/** Why a specialized Note request was sent, carried on the turn as data (#4267, #4285). */
export type NoteRequestPurpose =
  | {
      kind: "meeting-notes";
      /** Optional meeting template id when filling notes with a template (#4270). */
      templateId?: string | null;
      /** True once this request told the AI the `USER_TOKEN` placeholder (#4864). */
      namesUser?: true;
    }
  | {
      kind: "update-citation";
      target?: UpdateCitationTarget;
    }
  /**
   * The Note's Check, pressed where the program runs no background Check (#4343); `again` judges
   * every sentence again, those judged before too; `allDocuments` widens this one check to all
   * shared Documents (#4392).
   */
  | { kind: "check"; again?: true; allDocuments?: true };

const CONTROL = /[\p{Cc}\p{Cf}]/u;
const MAX_TEMPLATE_ID = 200;
const MAX_TARGET_TEXT = 200_000;

function parseTargetId(value: unknown): string {
  if (typeof value !== "string") throw new InvalidInputError({ key: "error.agent.askRequest" });
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > MAX_TEMPLATE_ID || CONTROL.test(trimmed)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return trimmed;
}

function parseTargetText(value: unknown, allowEmpty: boolean): string {
  if (typeof value !== "string" || value.length > MAX_TARGET_TEXT) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  if (!allowEmpty && value.trim() === "") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value;
}

function parseUpdateCitationTarget(value: unknown): UpdateCitationTarget | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const raw = value as Record<string, unknown>;
  const citationId =
    raw.citationId === undefined || raw.citationId === null
      ? undefined
      : parseTargetId(raw.citationId);
  const parseOptionalTrue = (field: unknown): true | undefined => {
    if (field === undefined || field === false) return undefined;
    if (field === true) return true;
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  };
  const beforeClipped = parseOptionalTrue(raw.beforeClipped);
  const afterClipped = parseOptionalTrue(raw.afterClipped);
  return {
    blockId: parseTargetId(raw.blockId),
    before: parseTargetText(raw.before, true),
    sentence: parseTargetText(raw.sentence, false),
    after: parseTargetText(raw.after, true),
    ...(beforeClipped && { beforeClipped }),
    ...(afterClipped && { afterClipped }),
    documentId: parseTargetId(raw.documentId),
    newContentHash: parseTargetId(raw.newContentHash),
    ...(citationId !== undefined && { citationId }),
  };
}

/** Validates an optional `purpose` payload on a Note request (#4267). */
export function parseNoteRequestPurpose(value: unknown): NoteRequestPurpose | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const raw = value as Record<string, unknown>;
  if (raw.kind === "check") {
    return {
      kind: "check",
      ...(raw.again === true && { again: true }),
      ...(raw.allDocuments === true && { allDocuments: true }),
    };
  }
  if (raw.kind === "update-citation") {
    const target = parseUpdateCitationTarget(raw.target);
    return target ? { kind: "update-citation", target } : { kind: "update-citation" };
  }
  if (raw.kind !== "meeting-notes") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  if (raw.templateId === undefined) return { kind: "meeting-notes" };
  if (raw.templateId === null) return { kind: "meeting-notes", templateId: null };
  if (typeof raw.templateId !== "string") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const templateId = raw.templateId.trim();
  if (templateId === "" || templateId.length > MAX_TEMPLATE_ID || CONTROL.test(templateId)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return { kind: "meeting-notes", templateId };
}

export function serializeNoteRequestPurpose(
  purpose: NoteRequestPurpose | undefined,
): string | null {
  return purpose ? JSON.stringify(purpose) : null;
}

export function parseStoredNoteRequestPurpose(
  raw: string | null | undefined,
): NoteRequestPurpose | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    const purpose = parseNoteRequestPurpose(parsed);
    if (purpose?.kind === "meeting-notes" && parsed?.namesUser === true) {
      return { ...purpose, namesUser: true };
    }
    return purpose;
  } catch {
    return undefined;
  }
}

export const isMeetingNotesPurpose = (
  purpose: NoteRequestPurpose | undefined,
): purpose is Extract<NoteRequestPurpose, { kind: "meeting-notes" }> =>
  purpose?.kind === "meeting-notes";

export const keepUnlinkedProblem = (
  purpose: NoteRequestPurpose | undefined,
  reason: string,
  linkable: boolean | undefined,
): boolean => linkable === false && (reason !== "declined" || isMeetingNotesPurpose(purpose));

/** Whether this request tells the AI `USER_TOKEN` for the User (#4864). */
export const meetingTellsUserName = (
  purpose: NoteRequestPurpose | undefined,
  meeting: {
    stopped?: boolean;
    documentId?: string | null;
    kind?: string;
    noMe?: boolean;
  } | null,
  authorName: string | null | undefined,
): boolean =>
  isMeetingNotesPurpose(purpose) &&
  !meeting?.noMe &&
  Boolean(meeting?.stopped && meeting.documentId && meeting.kind !== "memo") &&
  (authorName?.trim() ?? "") !== "";

/** Whether any turn in `conversationId` told the AI the `USER_TOKEN` placeholder (#4864). */
export function conversationNamesUser(
  db: { all<T>(sql: string, params?: readonly unknown[]): T[] },
  conversationId: string,
): boolean {
  const rows = db.all<{ purpose: string }>(
    "SELECT purpose FROM own_ai_turns WHERE conversation_id = ? AND purpose IS NOT NULL AND deleted_at IS NULL",
    [conversationId],
  );
  return rows.some((row) => {
    const purpose = parseStoredNoteRequestPurpose(row.purpose);
    return isMeetingNotesPurpose(purpose) && purpose.namesUser === true;
  });
}

/** Marks a `meeting-notes` turn's stored `purpose` once its prompt tells the AI `USER_TOKEN` (#4864). */
export function markTurnNamesUser(
  db: { run(sql: string, params?: readonly unknown[]): unknown },
  turnId: string,
  purpose: NoteRequestPurpose | undefined,
): void {
  if (!isMeetingNotesPurpose(purpose) || purpose.namesUser === true) return;
  db.run("UPDATE own_ai_turns SET purpose = ? WHERE id = ?", [
    serializeNoteRequestPurpose({ ...purpose, namesUser: true }),
    turnId,
  ]);
}

export interface MeetingNotesTurnEndInfo {
  mindId: string;
  turnId: string;
  templateId: string | null;
  changedCount: number;
  waitingCount: number;
  addedIds: readonly string[];
  rewrittenBefore: Readonly<Record<string, string>>;
  requests: readonly string[];
  /** The Blocks the latest `propose_changes` call wrote, told as it writes them (#4319). */
  proposed?: readonly string[];
}

export interface MeetingWriteAccumulator {
  addedIds: string[];
  latest?: string[];
  rewrittenBefore: Record<string, string>;
  requests: string[];
  appliedRequests?: string[];
  heldRequests?: string[];
}

export function appendMeetingWrite(
  acc: MeetingWriteAccumulator,
  info: {
    addedBlockIds: readonly string[];
    rewrittenBefore?: Readonly<Record<string, string>>;
    request?: string;
    applied?: boolean;
  },
): void {
  acc.addedIds.push(...info.addedBlockIds);
  acc.latest = [...info.addedBlockIds, ...Object.keys(info.rewrittenBefore ?? {})];
  if (info.request) {
    if (!acc.requests.includes(info.request)) acc.requests.push(info.request);
    acc.appliedRequests ??= [];
    acc.heldRequests ??= [];
    if (info.applied) {
      if (!acc.appliedRequests.includes(info.request)) acc.appliedRequests.push(info.request);
      acc.heldRequests = acc.heldRequests.filter((id) => id !== info.request);
    } else if (
      !acc.appliedRequests.includes(info.request) &&
      !acc.heldRequests.includes(info.request)
    ) {
      acc.heldRequests.push(info.request);
    }
  }
  if (!info.rewrittenBefore) return;
  for (const [blockId, fp] of Object.entries(info.rewrittenBefore)) {
    if (!(blockId in acc.rewrittenBefore)) acc.rewrittenBefore[blockId] = fp;
  }
}

export function notifyMeetingNotesHeld(
  db: { get<T>(sql: string, params?: readonly unknown[]): T | undefined },
  onMeetingNotesTurnEnd: ((info: MeetingNotesTurnEndInfo) => void) | undefined,
  turn: { mindId: string; turnId: string },
  meetingWrite: MeetingWriteAccumulator,
): void {
  if (!onMeetingNotesTurnEnd) return;
  if (
    meetingWrite.addedIds.length === 0 &&
    Object.keys(meetingWrite.rewrittenBefore).length === 0 &&
    meetingWrite.requests.length === 0
  ) {
    return;
  }
  const row = db.get<{ purpose: string | null }>("SELECT purpose FROM own_ai_turns WHERE id = ?", [
    turn.turnId,
  ]);
  const purpose = parseStoredNoteRequestPurpose(row?.purpose ?? null);
  if (!isMeetingNotesPurpose(purpose)) return;
  const appliedCount = meetingWrite.appliedRequests?.length ?? 0;
  const heldCount = meetingWrite.heldRequests?.length ?? 0;
  const waitingCount =
    heldCount > 0 ? heldCount : appliedCount > 0 ? 0 : Math.max(1, meetingWrite.requests.length);
  onMeetingNotesTurnEnd({
    mindId: turn.mindId,
    turnId: turn.turnId,
    templateId: purpose.templateId ?? null,
    changedCount: appliedCount > 0 ? Math.max(1, meetingWrite.addedIds.length) : 0,
    waitingCount,
    addedIds: meetingWrite.addedIds,
    rewrittenBefore: meetingWrite.rewrittenBefore,
    requests: meetingWrite.requests,
    proposed: meetingWrite.latest ?? [],
  });
}

export function recordMeetingWrite(
  db: { get<T>(sql: string, params?: readonly unknown[]): T | undefined },
  onMeetingNotesTurnEnd: ((info: MeetingNotesTurnEndInfo) => void) | undefined,
  turn: { mindId: string },
  of: { turnId: string; meetingWrite: MeetingWriteAccumulator },
  info: Parameters<typeof appendMeetingWrite>[1],
): void {
  appendMeetingWrite(of.meetingWrite, info);
  notifyMeetingNotesHeld(
    db,
    onMeetingNotesTurnEnd,
    { mindId: turn.mindId, turnId: of.turnId },
    of.meetingWrite,
  );
}

export function notifyMeetingNotesTurnEnd(
  db: { get<T>(sql: string, params?: readonly unknown[]): T | undefined },
  onMeetingNotesTurnEnd: ((info: MeetingNotesTurnEndInfo) => void) | undefined,
  turn: { mindId: string; turnId: string },
  changedCount: number,
  noteChanges: readonly NoteTurnChange[],
  meetingWrite?: MeetingWriteAccumulator,
): void {
  if (!onMeetingNotesTurnEnd) return;
  const entry = noteChanges.find((each) => each.mindId === turn.mindId);
  const waitingCount = entry?.waiting ?? 0;
  if (changedCount <= 0 && waitingCount <= 0) return;
  const row = db.get<{ purpose: string | null }>("SELECT purpose FROM own_ai_turns WHERE id = ?", [
    turn.turnId,
  ]);
  const purpose = parseStoredNoteRequestPurpose(row?.purpose ?? null);
  if (!isMeetingNotesPurpose(purpose)) return;
  onMeetingNotesTurnEnd({
    mindId: turn.mindId,
    turnId: turn.turnId,
    templateId: purpose?.templateId ?? null,
    changedCount,
    waitingCount,
    addedIds: meetingWrite?.addedIds ?? [],
    rewrittenBefore: meetingWrite?.rewrittenBefore ?? {},
    requests: entry?.requests ?? meetingWrite?.requests ?? [],
  });
}
