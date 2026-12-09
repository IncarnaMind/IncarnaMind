import type { NoteTurnChange } from "../api";
import { InvalidInputError } from "../errors";

/** Why a specialized Note request was sent, carried on the turn as data (#4267). */
export type NoteRequestPurpose = {
  kind: "meeting-notes";
  /** Optional meeting template id when filling notes with a template (#4270). */
  templateId?: string | null;
};

const CONTROL = /[\p{Cc}\p{Cf}]/u;
const MAX_TEMPLATE_ID = 200;

/** Validates an optional `purpose` payload on a Note request (#4267). */
export function parseNoteRequestPurpose(value: unknown): NoteRequestPurpose | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const raw = value as Record<string, unknown>;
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

export const isMeetingNotesPurpose = (purpose: NoteRequestPurpose | undefined): boolean =>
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
