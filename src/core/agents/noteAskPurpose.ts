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
    };

const CONTROL = /[\p{Cc}\p{Cf}]/u;
const MAX_TEMPLATE_ID = 200;
const MAX_TARGET_TEXT = 20_000;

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
  return {
    blockId: parseTargetId(raw.blockId),
    before: parseTargetText(raw.before, true),
    sentence: parseTargetText(raw.sentence, false),
    after: parseTargetText(raw.after, true),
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

export const isMeetingNotesPurpose = (purpose: NoteRequestPurpose | undefined): boolean =>
  purpose?.kind === "meeting-notes";
