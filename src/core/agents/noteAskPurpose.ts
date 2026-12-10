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
}

/** Why a specialized Note request was sent, carried on the turn as data (#4267, #4285). */
export type NoteRequestPurpose =
  | {
      kind: "meeting-notes";
      /** Optional meeting template id when filling notes with a template (#4270). */
      templateId?: string | null;
    }
  | {
      kind: "update-citation";
      target?: UpdateCitationTarget;
    }
  /** The Note's Check, pressed where the program runs no background Check (#4343). */
  | { kind: "check" };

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
  if (raw.kind === "check") return { kind: "check" };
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
    return parseNoteRequestPurpose(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

export const isMeetingNotesPurpose = (
  purpose: NoteRequestPurpose | undefined,
): purpose is Extract<NoteRequestPurpose, { kind: "meeting-notes" }> =>
  purpose?.kind === "meeting-notes";

export interface MeetingNotesTurnEndInfo {
  mindId: string;
  turnId: string;
  templateId: string | null;
  changedCount: number;
  waitingCount: number;
  addedIds: readonly string[];
  rewrittenBefore: Readonly<Record<string, string>>;
  requests: readonly string[];
}

export interface MeetingWriteAccumulator {
  addedIds: string[];
  rewrittenBefore: Record<string, string>;
}

export function appendMeetingWrite(
  acc: MeetingWriteAccumulator,
  info: { addedBlockIds: readonly string[]; rewrittenBefore?: Readonly<Record<string, string>> },
): void {
  acc.addedIds.push(...info.addedBlockIds);
  if (!info.rewrittenBefore) return;
  for (const [blockId, fp] of Object.entries(info.rewrittenBefore)) {
    if (!(blockId in acc.rewrittenBefore)) acc.rewrittenBefore[blockId] = fp;
  }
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
    requests: entry?.requests ?? [],
  });
}
