import { MAX_DOCUMENT_NAME_LENGTH } from "../../../shared/documentNames";
import { withoutOverlap } from "../../answers/documentText";
import type { WindowedPassage } from "../../documents/search";
import type { RunCallRead } from "../readCoverage";
import { START_FROM_ALIASES } from "../readOnePassage";
import { ONE_READ_TOKENS, wordsPrint } from "../readParts";
import { AgentRefusedError, NotReachedError, text } from "../refusals";
import type { ResultBound } from "../resultBound";
import type { AccessStage2 } from "./base";
import type { createCallFormat } from "./callFormat";
import { MAX_PART_PLANS, PIECE } from "./constants";
import type { AdmittedPairing } from "./noteTypes";
import type { PartEntry, PartPlan, PartsAsked } from "./partPlan";
import type { createReadPartOf } from "./readPartOf";
import type { createReadState } from "./readState";
import type { AgentReadResult } from "./readTypes";
import type { createAccessScope } from "./scope";
import { clip } from "./text";

export type NamedReadable = { id: string; name: string; fileName?: string };

export function createReadDocument(
  base: AccessStage2,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  readStateMod: ReturnType<typeof createReadState>,
  readPartOfMod: ReturnType<typeof createReadPartOf>,
) {
  const { bound, deps, pairingId, planNamed, segmentPlaces, t } = base;
  const { clipLabel } = callFormatMod;
  const { findPassageInScope, refuseLeftOut, stillReaching, unreadOf } = scopeMod;
  const { repeatedOf } = readStateMod;
  const { partOf } = readPartOfMod;
  const DOCUMENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const MAX_NAME_CANDIDATES = 20;
  /** Validates a Document id or exact name without trimming surrounding spaces (#4043). */
  const rawDocumentRef = (value: unknown, what: string): string => {
    if (typeof value !== "string" || value.trim() === "") {
      throw new AgentRefusedError("invalid", `${what} must be text.`);
    }
    if (value.length > MAX_DOCUMENT_NAME_LENGTH) {
      throw new AgentRefusedError(
        "invalid",
        `${what} is longer than ${MAX_DOCUMENT_NAME_LENGTH} characters.`,
      );
    }
    return value;
  };
  const formatNameCandidates = (docs: readonly NamedReadable[]): string => {
    const shown = docs
      .slice(0, MAX_NAME_CANDIDATES)
      .map((doc) => `“${clipLabel(doc.name)}” (${doc.id})`);
    const joined = shown.join(", ");
    const extra = docs.length - shown.length;
    if (extra <= 0) return joined;
    return t(extra === 1 ? "agents.read.moreCandidates.one" : "agents.read.moreCandidates.other", {
      candidates: joined,
      count: extra,
    });
  };
  /**
   * Resolves a `read_passages` Document reference (#4043): UUIDs are strictly ids (never matched
   * as names), existing non-UUID ids in `reach` keep working, and any other string is looked up by
   * exact stored name (case and surrounding spaces preserved) among readable Documents in `reach`.
   */
  const resolveDocumentRef = (
    raw: string,
    reach: ReadonlySet<string>,
    cache?: { docs?: NamedReadable[] },
  ): string => {
    if (DOCUMENT_UUID.test(raw)) {
      if (reach.has(raw)) return raw;
      refuseLeftOut(raw);
      throw new NotReachedError(t("agents.problem.not-found"));
    }
    if (reach.has(raw)) return raw;
    let readable = cache?.docs;
    if (!readable) {
      const ids = [...reach];
      const files = deps.documentFileNames?.(ids);
      readable = deps
        .documentsNamed(ids)
        .map((doc) => ({ id: doc.id, name: doc.name, fileName: files?.get(doc.id) }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      if (cache) cache.docs = readable;
    }
    const matches = readable.filter((doc) => doc.name === raw || doc.fileName === raw);
    if (matches.length === 1 && matches[0]) return matches[0].id;
    if (matches.length > 1) {
      throw new AgentRefusedError(
        "invalid",
        t("agents.read.ambiguousName", {
          count: matches.length,
          candidates: formatNameCandidates(matches),
        }),
        matches.slice(0, MAX_NAME_CANDIDATES).map((doc) => doc.id),
      );
    }
    refuseLeftOut(raw);
    if (readable.length === 0) throw new NotReachedError(t("agents.problem.not-found"));
    throw new NotReachedError(
      t("agents.read.unknownName", { candidates: formatNameCandidates(readable) }),
      readable.slice(0, MAX_NAME_CANDIDATES).map((doc) => doc.id),
    );
  };
  /** The first part of a Document the pairing reaches. */
  const readStart = async (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    given: unknown,
    cited: boolean,
    limit: ResultBound = bound,
  ): Promise<{ result: AgentReadResult; read: RunCallRead }> => {
    const documentId = resolveDocumentRef(rawDocumentRef(given, "passageId or documentId"), reach);
    const refresh = deps.refreshLiveTranscripts([documentId]);
    if (refresh) {
      await refresh;
      stillReaching([documentId]);
    }
    const [unread] = unreadOf([documentId]);
    if (unread) {
      throw new AgentRefusedError(
        "not-read",
        t("agents.read.unread", {
          document: clipLabel(unread.name),
          why: t(`agents.unread.why.${unread.why}`),
        }),
        [documentId],
      );
    }
    return partOf(pairing, documentId, 0, cited, 0, undefined, undefined, limit);
  };
  /**
   * The part of a Document from `from`, a part's `next`, on. A Document changed since that part
   * has new Passages, so the one named is no longer live: that is said, to read it again from its
   * start, rather than read on in another version of it.
   */
  const readOn = (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    given: unknown,
    cited: boolean,
    inDocument?: string,
    limit: ResultBound = bound,
  ): { result: AgentReadResult; read: RunCallRead } => {
    const raw = typeof given === "number" ? String(given) : given;
    const next = typeof raw === "string" ? raw.trim() : text(raw, "from", 200);
    if (next.length > 200) {
      throw new AgentRefusedError("invalid", t("agents.read.fromTooLong", { max: 200 }));
    }
    const looksLikeTextStart =
      next === "" || /^\d+$/.test(next) || START_FROM_ALIASES.test(next) || /\s/.test(next);
    const [from = "", piece, end, first, last, plan] = next.split(PIECE);
    const at = piece === undefined ? 0 : Number.parseInt(piece, 10);
    const numberIn = (said: string | undefined) => {
      const value = said === undefined ? Number.NaN : Number.parseInt(said, 10);
      return Number.isSafeInteger(value) ? value : undefined;
    };
    const segmentEnd = numberIn(end);
    const laterFrom = numberIn(first);
    const laterTo = numberIn(last);
    const later =
      laterFrom !== undefined && laterTo !== undefined && plan !== undefined
        ? {
            from: laterFrom,
            to: laterTo,
            plan,
            beyondOneRead: (planNamed(plan)?.tokens ?? 0) >= ONE_READ_TOKENS,
          }
        : undefined;
    const live =
      next === "" ? null : (deps.passage(from) ?? findPassageInScope(pairing, reach, from));
    // Every version stores each Passage again under a new id: a planned segment's follow reads on
    // in a version that only grew, where the words at its place and at its segment's end still
    // stand, so a Passage added or taken out between them can't shift what it gives (#3970).
    const kept = live || segmentEnd === undefined ? undefined : segmentPlaces.get(next);
    const wordsAt = (position: number) => {
      const found = kept && deps.passagesBetween(kept.documentId, position, position)[0];
      return found ? { found, words: wordsPrint(found.text) } : null;
    };
    const start = kept && wordsAt(kept.position);
    const stands =
      start?.words === kept?.words &&
      (segmentEnd === undefined || (wordsAt(segmentEnd)?.words ?? null) === kept?.until);
    const passage = live ?? (start && stands ? start.found : null);
    if (passage && reach.has(passage.documentId))
      return partOf(
        pairing,
        passage.documentId,
        passage.position,
        cited,
        Number.isFinite(at) && at > 0 && at < passage.text.length ? at : 0,
        segmentEnd,
        later,
        limit,
      );
    if (passage) refuseLeftOut(passage.documentId);
    const earlier = live || next === "" ? null : deps.citationSource(from);
    if (earlier && !earlier.documentDeleted && reach.has(earlier.documentId)) {
      throw new AgentRefusedError(
        "changed",
        t("agents.problem.documentChanged", { document: earlier.documentName }),
        [earlier.documentId],
      );
    }
    if (looksLikeTextStart || (inDocument !== undefined && reach.has(inDocument))) {
      throw new AgentRefusedError(
        "invalid",
        t("agents.read.fromInvalid", { from: clip(next, 60) }),
      );
    }
    throw new NotReachedError(t("agents.problem.not-found"));
  };
  /** Keeps a plan counted for a request the app hands over, for the run's connection to read with. */
  const handOver = (plan: PartPlan) => {
    if (!deps.handedPlans) return;
    const handed = deps.handedPlans.get(pairingId) ?? new Map<string, PartPlan>();
    handed.delete(plan.handle);
    handed.set(plan.handle, plan);
    for (const old of handed.keys()) {
      if (handed.size <= MAX_PART_PLANS) break;
      handed.delete(old);
    }
    deps.handedPlans.set(pairingId, handed);
  };
  const askedKey = (asked: PartsAsked) =>
    "folderId" in asked ? `folder:${asked.folderId}` : asked.documentIds.join(",");
  /** Each Passage in reading order with the window of its text without what the one before said. */
  const windowsOf = (passages: readonly WindowedPassage[]): PartEntry[] => {
    const shown = new Map(
      withoutOverlap(passages, repeatedOf).map((each) => [each.passageId, each.text]),
    );
    return passages.flatMap((passage) => {
      const kept = shown.get(passage.passageId);
      if (kept === undefined) return [];
      return [
        { passage, window: { start: passage.text.length - kept.length, end: passage.text.length } },
      ];
    });
  };
  return {
    DOCUMENT_UUID,
    MAX_NAME_CANDIDATES,
    rawDocumentRef,
    formatNameCandidates,
    resolveDocumentRef,
    readStart,
    readOn,
    handOver,
    askedKey,
    windowsOf,
  };
}
