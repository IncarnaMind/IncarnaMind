import type { Citation } from "../api";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import type { ReportCiteInput } from "./reportCheckInputs";
import type { ReportCiteOutcome } from "./reportCiteOutcome";

const wordSet = (text: string): Set<string> =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

const INLINE_FILE_QUOTE = /^\[cite:([^\]\r\n]+?)\s*[:：|｜]\s*([\s\S]+)\]$/;

/** Parses either `{ file, quote }` or `[cite:<relPath>: <quote>]` when `conversationFiles` is on. */
export function parseReportFileQuote(
  given: ReportCiteInput,
  allowInlineString: boolean,
): { readonly file: string; readonly quote: string } | null {
  if (typeof given !== "string") {
    const file = given.file.trim();
    const quote = given.quote.trim();
    return file !== "" && quote !== "" ? { file, quote } : null;
  }
  if (!allowInlineString) return null;
  const match = INLINE_FILE_QUOTE.exec(given.trim());
  if (!match?.[1] || !match[2]) return null;
  const file = match[1].trim();
  const quote = match[2].trim();
  if (
    file === "" ||
    quote === "" ||
    (!file.includes("/") && !file.includes("\\") && !file.endsWith(".txt"))
  ) {
    return null;
  }
  return { file, quote };
}

export interface ResolveReportFileQuoteDeps {
  lookupFile(rawPath: string): ConversationFileLookup | null;
  liveById: ReadonlyMap<string, { readonly name?: string; readonly contentHash: string }>;
  usableInScope(documentId: string): boolean;
  notCited(passageId: string): boolean;
  passagesOf(documentId: string): readonly { readonly passageId: string; readonly text: string }[];
  citeQuote(passageId: string, quote: string): Citation | null;
}

/**
 * Confirms a quote found in a conversation's mirrored Library file against its live Document's
 * Passages using `citing.citeQuote`, preserving `unsure-word`, `no-text`, `changed`, and
 * `document-removed` outcomes identically to handle/token citations (#4392).
 */
export function resolveReportFileQuote(
  ref: { readonly file: string; readonly quote: string },
  deps: ResolveReportFileQuoteDeps,
): ReportCiteOutcome {
  const entry = deps.lookupFile(ref.file);
  if (entry?.kind !== "document") return { kind: "not-found" };
  const live = deps.liveById.get(entry.documentId);
  if (!live) return { kind: "document-removed" };
  if (!deps.usableInScope(entry.documentId)) return { kind: "not-found" };
  if (live.contentHash !== entry.contentHash) {
    return { kind: "changed", document: live.name ?? entry.name, documentId: entry.documentId };
  }
  const wanted = wordSet(ref.quote);
  const passages = deps.passagesOf(entry.documentId);
  const ranked = passages
    .map((passage) => {
      const words = wordSet(passage.text);
      let score = 0;
      for (const w of wanted) {
        if (words.has(w)) score += 1;
      }
      return { passage, score };
    })
    .sort((a, b) => b.score - a.score);

  let cantCheck: ReportCiteOutcome | null = null;
  for (const { passage } of ranked) {
    if (deps.notCited(passage.passageId)) continue;
    const citation = deps.citeQuote(passage.passageId, ref.quote);
    if (!citation) continue;
    if (citation.check === "found") return { kind: "found", citation };
    if (cantCheck === null && citation.check === "cant-check") {
      if (citation.checkReason === "unsure-word") {
        cantCheck = { kind: "unsure-word", citation, unsure: citation.unsure ?? [] };
      } else if (citation.checkReason === "no-text" || citation.checkReason === "picture") {
        cantCheck = { kind: "no-text", citation };
      }
    }
  }
  return cantCheck ?? { kind: "not-found" };
}
