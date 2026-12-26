import { ownPart } from "../../../shared/pictureText";
import type { Anchor, UnitText } from "../../../shared/units";
import type { Document, DocumentStatus, FileCheckMade, ScannedText } from "../../api";
import { unsureSpansIn } from "../../documents/scan/layout";
import type { UnitsInPages, UnitsReadPace } from "../../documents/unitsInPages";
import { NotFoundError } from "../../errors";
import { createSliceYielder } from "../../sliceYielder";
import type { DocumentPage } from "./claims";

/** A Document whose text is read: its Passages can be searched and its pages read. */
export const READ: readonly DocumentStatus[] = ["waiting-for-model", "embedding", "ready"];

/** What `makeCheck` needs to build a version's check document (#4170, #4392). */
export interface MakeFileCheckInput {
  documentId: string;
  contentHash?: string;
  sheet?: string;
  range?: string;
  allSheets?: boolean;
  /** For a version that has a check, whose file was read again since: its lines as read now (#5047). */
  readAgain?: true;
}

/**
 * Internal `makeCheck` result: carries whether an existing/shared check was adopted (so callers
 * never discard a check another path also holds) and whether an `unreadable` refusal came from a
 * transient version mismatch rather than a permanently unreadable file (#4392).
 */
export type MakeFileCheckResult =
  | (Extract<FileCheckMade, { ok: true }> & { adopted?: true })
  | Extract<FileCheckMade, { ok: false; reason: "too-many" }>
  | { ok: false; reason: "range" | "password-protected" | "no-text" }
  | { ok: false; reason: "unreadable"; versionChanged?: true };

/** Strips internal `MakeFileCheckResult` flags for public `CheckItemStart` refusals. */
export function publicFileCheckMade(
  made: Exclude<MakeFileCheckResult, { ok: true }>,
): Exclude<FileCheckMade, { ok: true }> {
  if (made.reason === "too-many") {
    return {
      ok: false,
      reason: "too-many",
      typed: made.typed,
      most: made.most,
      ...(made.kind !== undefined && { kind: made.kind }),
    };
  }
  return { ok: false, reason: made.reason };
}

export const VERSION_CHANGED_UNREADABLE = {
  ok: false,
  reason: "unreadable",
  versionChanged: true,
} as const;

/** Returns an adopted result when a live check for `(documentId, expectedHash)` already exists. */
export function adoptedCheck(
  existingCheck: ((documentId: string, contentHash: string) => string | null) | undefined,
  documentId: string,
  expectedHash: string,
): Extract<MakeFileCheckResult, { ok: true }> | null {
  const existing = existingCheck?.(documentId, expectedHash) ?? null;
  return existing === null ? null : { ok: true, targetId: existing, documentId, adopted: true };
}

/** Key for deduplicating concurrent `makeCheck` calls for the same Document version and scope (#4392). */
export function makeCheckKey(
  document: Pick<Document, "id" | "kind">,
  expectedHash: string,
  input: Pick<MakeFileCheckInput, "sheet" | "range" | "allSheets" | "readAgain">,
): string {
  const scope =
    document.kind !== "xlsx" || input.allSheets === true || input.sheet === undefined
      ? "all"
      : `${input.sheet}:${input.range ?? ""}`;
  return `${document.id}:${expectedHash}:${scope}${input.readAgain ? ":again" : ""}`;
}

/** Deduplicates concurrent `makeCheck` calls for the same Document version across all callers (#4392). */
export function createMakeCheckGate() {
  const inFlight = new Map<string, { promise: Promise<MakeFileCheckResult>; shared: boolean }>();
  return async (
    key: string,
    build: () => Promise<MakeFileCheckResult>,
  ): Promise<MakeFileCheckResult> => {
    const existing = inFlight.get(key);
    if (existing) {
      existing.shared = true;
      const result = await existing.promise;
      return result.ok ? { ...result, adopted: true } : result;
    }
    const promise = build().finally(() => {
      if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
    });
    const entry = { promise, shared: false };
    inFlight.set(key, entry);
    const result = await promise;
    return result.ok && entry.shared ? { ...result, adopted: true } : result;
  };
}

export interface VerifyUnitsOptions {
  /** Throws NotFoundError for a Document that is gone. */
  document(documentId: string): Document;
  onStatus(listener: (document: Document) => void): () => void;
  /** A live Document's Units a part at a time, a workbook's formulas and saved values too (#3278, #4392). */
  readUnitsInPages(documentId: string, pace: UnitsReadPace): Promise<UnitsInPages>;
  /** Aborted when the core closes, ending an in-flight paged read. */
  lifetime?: AbortSignal;
}

/** Resolves once the Document's text is read, all of it: true, or false when it can't be (no text, it failed, or the core closed). */
export function waitForTextRead(
  options: Pick<VerifyUnitsOptions, "document" | "onStatus" | "lifetime">,
  documentId: string,
): Promise<boolean> {
  if (options.lifetime?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const settled = (document: Document | null): boolean => {
      const status = document?.status ?? null;
      // A check of the file holds every page: one whose pictures are being read waits for them;
      // pictures that wait (paused, or no reader) are left out, as pages it couldn't read (#3289).
      const reading = document?.stillReading && !document.stillReading.waiting;
      if (status === "queued" || status === "extracting" || reading) return false;
      stop();
      resolve(status !== null && READ.includes(status));
      return true;
    };
    const unlisten = options.onStatus((document) => {
      if (document.id === documentId) settled(document);
    });
    const closed = () => {
      stop();
      resolve(false);
    };
    const stop = () => {
      unlisten();
      options.lifetime?.removeEventListener("abort", closed);
    };
    options.lifetime?.addEventListener("abort", closed);
    try {
      settled(options.document(documentId));
    } catch (error) {
      if (!(error instanceof NotFoundError)) {
        stop();
        throw error;
      }
      settled(null);
    }
  });
}

/**
 * Reads `documentId`'s Units in bounded parts while it still holds `expectedHash` (#4392).
 * Throws `NotFoundError` if the Document is deleted mid-read; returns null if stopped or if the
 * Document's version changed before or during the read.
 */
export async function readUnitsInParts(
  options: Pick<VerifyUnitsOptions, "document" | "readUnitsInPages" | "lifetime">,
  documentId: string,
  expectedHash: string,
): Promise<{ contentHash: string; units: UnitText[] } | null> {
  if (options.document(documentId).contentHash !== expectedHash) return null;
  const pace: UnitsReadPace = {
    yieldNow: createSliceYielder(0),
    ...(options.lifetime && { stopped: () => options.lifetime?.aborted === true }),
  };
  const read = await options.readUnitsInPages(documentId, pace);
  if (read.kind === "stopped") return null;
  if (read.kind === "changed") {
    options.document(documentId);
    return null;
  }
  // A file under check is asked about in its own words, not those read from its pictures (#5038).
  return read.contentHash === expectedHash ? { ...read, units: read.units.map(ownPart) } : null;
}

/** Checks `document`'s readiness and version before reading its Units; null when ready. */
export async function checkTextReadOrRefuse(
  options: Pick<VerifyUnitsOptions, "document" | "onStatus" | "lifetime">,
  documentId: string,
  expectedHash: string,
  allowPassword: boolean,
): Promise<Exclude<MakeFileCheckResult, { ok: true }> | null> {
  if (await waitForTextRead(options, documentId)) {
    return options.document(documentId).contentHash === expectedHash
      ? null
      : VERSION_CHANGED_UNREADABLE;
  }
  if (options.lifetime?.aborted) return { ok: false, reason: "unreadable" };
  const now = options.document(documentId);
  if (now.contentHash !== expectedHash) return VERSION_CHANGED_UNREADABLE;
  if (now.status === "no-text") return { ok: false, reason: "no-text" };
  if (allowPassword && now.failure?.reason === "password-protected") {
    return { ok: false, reason: "password-protected" };
  }
  return { ok: false, reason: "unreadable" };
}

function withoutComments(unit: UnitText): { text: string; anchors: Anchor[] | null } {
  if (!unit.label?.comments?.length || !unit.anchors?.length) {
    return { text: unit.text, anchors: unit.anchors ?? null };
  }
  const commentTargets = new Set(unit.label.comments.map((each) => each.target));
  const firstComment = unit.anchors
    .filter((anchor) => commentTargets.has(anchor.target))
    .reduce((min, anchor) => Math.min(min, anchor.start), unit.text.length);
  const text = unit.text.slice(0, firstComment).trimEnd();
  const anchors = unit.anchors.filter(
    (anchor) => !commentTargets.has(anchor.target) && anchor.end <= text.length,
  );
  return { text, anchors: anchors.length > 0 ? anchors : null };
}

export const pagesOf = (units: readonly UnitText[]): DocumentPage[] =>
  units.map((unit) => {
    const own = withoutComments(unit);
    return {
      page: unit.page ?? 1,
      text: own.text,
      kind: unit.kind ?? "page",
      label: unit.label ?? null,
      anchors: own.anchors,
    };
  });

export const scannedOf = (units: readonly UnitText[]): ScannedText["pages"] =>
  units
    .filter((unit) => unit.label?.scan?.reader !== undefined)
    .map((unit) => {
      const own = withoutComments(unit);
      return {
        page: unit.page ?? 1,
        text: own.text,
        label: unit.label ?? null,
        anchors: own.anchors ?? [],
        unsure: unsureSpansIn(unit),
      };
    });
