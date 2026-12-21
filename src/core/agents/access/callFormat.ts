import { citedLocation } from "../../../shared/citations";
import type { CitationLocation } from "../../api";
import { isRecord, MindReadOnlyError } from "../../errors";
import type { CallHears } from "../askedChecks";
import type { RunCallRead } from "../readCoverage";
import { AgentRefusedError, StoppedCall, stoppedRunKey } from "../refusals";
import { ensureResultFits, type ResultBound, ResultBoundError, safeSlice } from "../resultBound";
import type { AccessStage1 } from "./base";
import { LOCATION_CHARS } from "./constants";
import { holdsMore } from "./reach";
import { clip } from "./text";

export function createCallFormat(base: AccessStage1) {
  const { bound, deps, grant, pairingId, t } = base;
  const label = (
    location: CitationLocation | null,
    pageFrom: number | null,
    pageTo: number | null,
    documentId?: string | null,
    quote?: string,
  ) => {
    const needsDoc =
      documentId &&
      (location?.kind === "time" ||
        location?.kind === "section" ||
        location?.kind === "rows" ||
        (location?.kind === "page" && Boolean(location.section)));
    const where = citedLocation(
      { location, pageFrom, pageTo, documentId, ...(quote && { quote }) },
      t,
      needsDoc ? deps.liveDocuments() : null,
    );
    // A heading is a Location's words, and one line with no breaks can be a whole Document (#3941).
    return where === null ? null : clip(where, LOCATION_CHARS);
  };
  /** Runs a call: admits the pairing, then records what came of it. */
  const MAX_SHOWN_NAME = 200;
  const clipLabel = (value: string, max = MAX_SHOWN_NAME): string =>
    value.length <= max ? value : `${safeSlice(value, max)}…`;
  const describeCut = (fields: readonly string[], target: Record<string, unknown>): string => {
    const whereKey =
      "mindId" in target || "folders" in target
        ? "agents.result.whereNote"
        : "documentId" in target ||
            "passageId" in target ||
            "passages" in target ||
            "slides" in target
          ? "agents.result.whereDocument"
          : "canvasId" in target
            ? "agents.result.whereCanvas"
            : "agents.result.whereApp";
    return t("agents.result.shortened", {
      fields: fields.join(", "),
      where: t(whereKey),
    });
  };
  const fitResult = <R extends object>(result: R, largest: ResultBound = bound): R => {
    try {
      return ensureResultFits(result, largest, describeCut);
    } catch (error) {
      if (error instanceof ResultBoundError) {
        deps.reportError(error);
        throw new AgentRefusedError("invalid", t("agents.check.rulesTooLarge"));
      }
      throw error;
    }
  };
  const unreadNoteWarning = (
    hears: { coverageStatus?(): { read: number; total: number } | null } | null,
  ): string | undefined => {
    if (!hears?.coverageStatus) return undefined;
    try {
      const coverage = hears.coverageStatus();
      return coverage && coverage.read < coverage.total
        ? t("agents.write.unreadDocuments", { read: coverage.read, total: coverage.total })
        : undefined;
    } catch (error) {
      deps.reportError(error);
      return undefined;
    }
  };
  /**
   * Reconciles `done.reads` against `bounded` when `fitResult` cut `done.result` before delivery
   * (#3977): Documents dropped completely are omitted and clipped Documents are marked incomplete.
   */
  const clippedRead = (read: RunCallRead): RunCallRead => {
    const { whole: _whole, parts: _parts, codeSheets, ...rest } = read;
    return {
      ...rest,
      ...(codeSheets && { codeSheets: { ...codeSheets, wholeSheet: false } }),
    };
  };
  const deliveredReads = (
    reads: readonly RunCallRead[] | undefined,
    original: unknown,
    bounded: unknown,
  ): readonly RunCallRead[] | undefined => {
    if (!reads || reads.length === 0 || bounded === original) return reads;
    const origRec = isRecord(original) ? original : {};
    const boundRec = isRecord(bounded) ? bounded : {};
    if (Array.isArray(origRec.documents)) {
      const boundDocs = Array.isArray(boundRec.documents) ? boundRec.documents : [];
      const origById = new Map<string, unknown>();
      for (const doc of origRec.documents) {
        if (isRecord(doc) && typeof doc.documentId === "string") origById.set(doc.documentId, doc);
      }
      const boundById = new Map<string, Record<string, unknown>>();
      for (const doc of boundDocs) {
        if (isRecord(doc) && typeof doc.documentId === "string") boundById.set(doc.documentId, doc);
      }
      return reads.flatMap((read) => {
        const kept = boundById.get(read.documentId);
        if (!kept) return [];
        const hasText = typeof kept.text === "string" && kept.text.length > 0;
        const hasPassages = Array.isArray(kept.passages) && kept.passages.length > 0;
        if (!hasText && !hasPassages) return [];
        const orig = origById.get(read.documentId);
        if (orig !== undefined && JSON.stringify(kept) === JSON.stringify(orig)) return [read];
        return [clippedRead(read)];
      });
    }
    if (Array.isArray(origRec.passages)) {
      if (!Array.isArray(boundRec.passages) || boundRec.passages.length === 0) return [];
      return reads.map(clippedRead);
    }
    if (Array.isArray(origRec.slides)) {
      if (!Array.isArray(boundRec.slides) || boundRec.slides.length === 0) return [];
      return reads.map(clippedRead);
    }
    return reads.map(clippedRead);
  };
  /**
   * What a call of a stopped run tells the AI: that the User stopped it, what it lost, or that its
   * check reached its time limit.
   */
  const stoppedCall = (hears: CallHears | null = null) => {
    const unshared = hears?.unshared?.() === true;
    const checkStoppedFor = unshared || grant?.kind !== "check" ? null : grant.stoppedFor?.();
    return new StoppedCall(
      t(
        checkStoppedFor === "unshared"
          ? "agents.problem.checkUnshared"
          : checkStoppedFor === "time-limit"
            ? "agents.problem.checkTimedOut"
            : stoppedRunKey(unshared),
      ),
    );
  };
  const readOnlyMessage = (error: MindReadOnlyError) =>
    error.wording ? t(error.wording.key, error.wording.values) : error.message;
  const assertEditableMind = (mindId: string) => {
    if (deps.mindReadOnly?.(mindId)) {
      throw new MindReadOnlyError({ key: "error.mind.newerVersionEdit" });
    }
  };
  /**
   * Refused once the run a call is part of was stopped while the call read what it needed: the
   * answer goes to the AI alone, and the User, who pressed Stop, sees no line for it (ADR-0034).
   * A run stopped because its Note, or a Document its check needs, is no longer shared, or because
   * its check reached its time limit, tells the AI that instead.
   */
  const notStopped = (hears: CallHears | null) => {
    if (hears?.stopped() || (grant?.kind === "check" && grant.stopped?.()))
      throw stoppedCall(hears);
  };
  /** The line that the User has more than the pairing reaches now, read after any wait; null if not. */
  const notShared = (): string | null => {
    try {
      return holdsMore(deps, deps.admit(pairingId)) ? t("agents.notShared") : null;
    } catch (error) {
      if (error instanceof AgentRefusedError) return null;
      throw error;
    }
  };
  /** A refusal that found nothing of what was named, with `notShared`'s line where it has one. */
  const withNotShared = (error: AgentRefusedError): AgentRefusedError => {
    const line = notShared();
    return line === null ? error : new AgentRefusedError(error.problem, `${error.message} ${line}`);
  };
  return {
    label,
    MAX_SHOWN_NAME,
    clipLabel,
    describeCut,
    fitResult,
    unreadNoteWarning,
    clippedRead,
    deliveredReads,
    stoppedCall,
    readOnlyMessage,
    assertEditableMind,
    notStopped,
    notShared,
    withNotShared,
  };
}
