import type { Citation } from "../../api";
import { citeTag } from "../citations";
import {
  findInlineQuoteTags,
  type InlineScanOptions,
  type ParsedInlineTag,
  sentenceRefKey,
} from "../inlineCitations";
import { buildCodeSpanScanOptions } from "../previewCitationCache";
import { AgentRefusedError, MAX_PATH_CHARS, text } from "../refusals";
import type { AccessStage3 } from "./base";
import type { createCitationCore } from "./citationCore";
import { MAX_CITES, MAX_QUOTE_CHARS, WORKINGS_NOT_CITED } from "./constants";
import type { AdmittedPairing } from "./noteTypes";
import type { AgentCheckedCitation } from "./readTypes";
import type { createAccessScope } from "./scope";
import { clip } from "./text";

export interface ResolvedInlineFiles {
  byKey: Map<string, string | null>;
  failedReports: AgentCheckedCitation[];
  /** The Document each failed report names, so a later loss of reach can redact it (#4080). */
  failedSources: Map<AgentCheckedCitation, string>;
  mintedFiles: { key: string; token: string; raw: string; document: string; quote: string }[];
  read: string[];
}

export function createCitationInline(
  base: AccessStage3,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
) {
  const { conversationFiles, deps, grant, pairingId, passageCites, t } = base;
  const { findPassageInScope, scopeOf } = scopeMod;
  const { handledPassage, isNotCitedPlace, mint, passageSnapshot, resolvePassageCite } =
    citationCoreMod;
  const inlineTagKey = (tag: ParsedInlineTag) => {
    if (tag.kind === "sentence") return sentenceRefKey(tag);
    if (tag.kind === "sentence-list" || tag.kind === "malformed") {
      return `${tag.kind}\u0000${tag.raw}`;
    }
    return `${tag.kind}\u0000${tag.ref}\u0000${tag.quote}`;
  };
  /**
   * Resolves any async file-path inline citations (`[cite:path: exact quote]`) before the final
   * synchronous admission check, so nothing awaits between re-admission and writing the Note (#3753).
   */
  const resolveInlineFileCitations = async (
    texts: readonly string[],
  ): Promise<ResolvedInlineFiles> => {
    const foundTags = findInlineQuoteTags(texts);
    const byKey = new Map<string, string | null>();
    const failedReports: AgentCheckedCitation[] = [];
    const failedSources = new Map<AgentCheckedCitation, string>();
    const mintedFiles: ResolvedInlineFiles["mintedFiles"] = [];
    const read: string[] = [];
    if (!foundTags.some((each) => each.kind === "file")) {
      return { byKey, failedReports, failedSources, mintedFiles, read };
    }
    if (grant) {
      throw new AgentRefusedError(
        "invalid",
        t(grant.kind === "check" ? "agents.problem.checkRunPath" : "agents.problem.runNoPath"),
      );
    }
    const reachNow = () => new Set(scopeOf(deps.admit(pairingId), undefined));
    let fileChecked = 0;
    for (const tag of foundTags) {
      if (tag.kind !== "file") continue;
      const key = inlineTagKey(tag);
      if (byKey.has(key)) continue;
      if (tag.ref === "" || tag.quote === "" || tag.quote.length > MAX_QUOTE_CHARS) {
        byKey.set(key, null);
        failedReports.push({
          cite: clip(tag.raw, 120),
          check: "not-found",
          document: null,
          location: null,
          quote: tag.quote || null,
          changed: false,
          text: t("agents.propose.citationNotFoundShort"),
        });
        continue;
      }
      if (fileChecked >= MAX_CITES) {
        byKey.set(key, null);
        failedReports.push({
          cite: clip(tag.raw, 120),
          check: "not-found",
          document: null,
          location: null,
          quote: tag.quote,
          changed: false,
          text: t("agents.propose.citationTooManyFiles", { max: MAX_CITES }),
        });
        continue;
      }
      fileChecked += 1;
      const before = deps.admit(pairingId);
      if (!before.propose) {
        throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
      }
      const filed = await deps.citeFile(
        text(tag.ref, "path", MAX_PATH_CHARS),
        tag.quote,
        before.name,
        (documentId) => reachNow().has(documentId),
      );
      const after = deps.admit(pairingId);
      read.push(filed.documentId);
      const found = filed.citation;
      if (found && deps.notCited(found.passageId)) {
        throw new AgentRefusedError("invalid", WORKINGS_NOT_CITED);
      }
      if (found) {
        const minted = mint(after, found);
        byKey.set(key, citeTag(minted.token));
        mintedFiles.push({
          key,
          token: minted.token,
          raw: tag.raw,
          document: filed.name,
          quote: tag.quote,
        });
      } else {
        byKey.set(key, null);
        const reason = t("agents.propose.citationNotFoundFile");
        const report: AgentCheckedCitation = {
          cite: clip(tag.raw, 120),
          check: "not-found",
          document: filed.name,
          location: null,
          quote: tag.quote,
          changed: false,
          text: filed.notRead ? `${reason} ${filed.notRead}` : reason,
        };
        failedReports.push(report);
        failedSources.set(report, filed.documentId);
      }
    }
    return { byKey, failedReports, failedSources, mintedFiles, read };
  };
  const codeSpanHandleOptions = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    previewCache?: Map<string, Citation | null>,
  ): InlineScanOptions => ({
    ...buildCodeSpanScanOptions({
      pairingId: pairing.id,
      inScope,
      previewCache,
      passageCites,
      resolveHandle: (ref) => resolvePassageCite(pairing, inScope, ref, false),
      handledPassage: (looked) => handledPassage(pairing, inScope, looked),
      snapshot: (id, place) => passageSnapshot(pairing, inScope, id, place),
      findPassageInScope: (ref) => findPassageInScope(pairing, inScope, ref),
      isNotCitedPlace,
      notCited: deps.notCited,
    }),
    ...(conversationFiles && { catchAnyShortToken: true }),
  });
  return { inlineTagKey, resolveInlineFileCitations, codeSpanHandleOptions };
}
