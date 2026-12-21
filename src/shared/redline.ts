import type * as Y from "yjs";
import { type CitationAttributes, type ClaimCheckFailure, MIND_SETTINGS_FIELD } from "../core/api";
import { isRecord } from "./record";

const REDLINE_KEY = "redline";
const CHECKS_KEY = "redlineChecks";

/** What a redline Note compares between two versions of a Word Document (#1259). */
export interface WordRedlineInfo {
  documentId: string;
  documentName: string;
  earlierHash: string;
  currentHash: string;
  earlierDraft: number;
  currentDraft: number;
  earlierAt: string;
  currentAt: string;
}

export type RedlineCheckVerdict = "supported" | "contradicted" | "unsupported" | "not-checked";

export interface RedlineChangeCheck {
  changeId: string;
  claim: string;
  verdict: RedlineCheckVerdict;
  says: string | null;
  evidence: CitationAttributes | null;
  reason: ClaimCheckFailure | null;
  checkedAt: string;
}

export interface RedlineCheckProgress {
  requestId: string;
  done: number;
  total: number;
}

export interface RedlineCheckState {
  checking: RedlineCheckProgress | null;
  checked: boolean;
  results: Readonly<Record<string, RedlineChangeCheck>>;
}

const EMPTY_CHECK_STATE: RedlineCheckState = {
  checking: null,
  checked: false,
  results: {},
};

const VALID_VERDICTS: ReadonlySet<string> = new Set<RedlineCheckVerdict>([
  "supported",
  "contradicted",
  "unsupported",
  "not-checked",
]);

function readWordRedline(value: unknown): WordRedlineInfo | null {
  if (!isRecord(value)) return null;
  const {
    documentId,
    documentName,
    earlierHash,
    currentHash,
    earlierDraft,
    currentDraft,
    earlierAt,
    currentAt,
  } = value;
  if (
    typeof documentId !== "string" ||
    documentId === "" ||
    typeof documentName !== "string" ||
    typeof earlierHash !== "string" ||
    earlierHash === "" ||
    typeof currentHash !== "string" ||
    currentHash === "" ||
    typeof earlierDraft !== "number" ||
    !Number.isInteger(earlierDraft) ||
    earlierDraft < 1 ||
    typeof currentDraft !== "number" ||
    !Number.isInteger(currentDraft) ||
    currentDraft < 1 ||
    typeof earlierAt !== "string" ||
    typeof currentAt !== "string"
  ) {
    return null;
  }
  return {
    documentId,
    documentName,
    earlierHash,
    currentHash,
    earlierDraft,
    currentDraft,
    earlierAt,
    currentAt,
  };
}

function readCheckItem(value: unknown): RedlineChangeCheck | null {
  if (!isRecord(value)) return null;
  const { changeId, claim, verdict, says, evidence, reason, checkedAt } = value;
  if (
    typeof changeId !== "string" ||
    changeId === "" ||
    typeof claim !== "string" ||
    typeof verdict !== "string" ||
    !VALID_VERDICTS.has(verdict) ||
    typeof checkedAt !== "string"
  ) {
    return null;
  }
  return {
    changeId,
    claim,
    verdict: verdict as RedlineCheckVerdict,
    says: typeof says === "string" ? says : null,
    evidence: isRecord(evidence) ? (evidence as unknown as CitationAttributes) : null,
    reason: typeof reason === "string" ? (reason as ClaimCheckFailure) : null,
    checkedAt,
  };
}

function readCheckState(value: unknown): RedlineCheckState {
  if (!isRecord(value)) return EMPTY_CHECK_STATE;
  const rawChecking = value.checking;
  const checking =
    isRecord(rawChecking) &&
    typeof rawChecking.requestId === "string" &&
    typeof rawChecking.done === "number" &&
    typeof rawChecking.total === "number"
      ? {
          requestId: rawChecking.requestId,
          done: rawChecking.done,
          total: rawChecking.total,
        }
      : null;
  const results: Record<string, RedlineChangeCheck> = {};
  if (isRecord(value.results)) {
    for (const [id, entry] of Object.entries(value.results)) {
      const parsed = readCheckItem(entry);
      if (parsed) results[id] = parsed;
    }
  }
  return {
    checking,
    checked: value.checked === true,
    results,
  };
}

export function redlineInSettings(settings: Y.Map<unknown>): WordRedlineInfo | null {
  return readWordRedline(settings.get(REDLINE_KEY));
}

export function redlineOf(doc: Y.Doc): WordRedlineInfo | null {
  return redlineInSettings(doc.getMap<unknown>(MIND_SETTINGS_FIELD));
}

export function setRedline(doc: Y.Doc, info: WordRedlineInfo): void {
  doc.getMap<unknown>(MIND_SETTINGS_FIELD).set(REDLINE_KEY, info);
}

export function redlineChecksInSettings(settings: Y.Map<unknown>): RedlineCheckState {
  return readCheckState(settings.get(CHECKS_KEY));
}

export function redlineChecksOf(doc: Y.Doc): RedlineCheckState {
  return redlineChecksInSettings(doc.getMap<unknown>(MIND_SETTINGS_FIELD));
}

export function setRedlineChecks(doc: Y.Doc, state: RedlineCheckState): void {
  doc.getMap<unknown>(MIND_SETTINGS_FIELD).set(CHECKS_KEY, state);
}

export function observeRedline(doc: Y.Doc, onChange: () => void): () => void {
  const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  const handler = (event: Y.YMapEvent<unknown>) => {
    if (event.keysChanged.has(REDLINE_KEY) || event.keysChanged.has(CHECKS_KEY)) onChange();
  };
  settings.observe(handler);
  return () => settings.unobserve(handler);
}
