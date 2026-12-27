import type { AskedSentence, NoteComposedRequest, NoteFixRequest, NoteQuoteCheck } from "../api";
import { InvalidInputError } from "../errors";
import { formatFixRequest } from "./noteAskFix";

export interface NoteRequestGates {
  allowFixQuote?(pairingId: string, mindId: string, sentence: AskedSentence): boolean;
  fixQuoteVerifiable?(mindId: string, sentence: AskedSentence): boolean;
  sentenceGateFor?(
    pairingId: string,
    mindId: string,
    sentences: readonly AskedSentence[],
  ): AskedSentence[];
}

export function allowEditedFixQuotes(
  gates: NoteRequestGates,
  pairingId: string,
  mindId: string,
  sentences: readonly AskedSentence[],
): boolean {
  for (const sentence of sentences) {
    if (!sentence.quote) continue;
    if (gates.fixQuoteVerifiable?.(mindId, sentence) === false)
      throw new InvalidInputError({ key: "error.noteAsk.quoteUnverifiable" });
    if (gates.allowFixQuote?.(pairingId, mindId, sentence) !== true) return false;
  }
  return true;
}

export function formatGatedFixRequest(
  gates: NoteRequestGates,
  pairingId: string,
  mindId: string,
  fix: NoteFixRequest,
): string {
  return formatFixRequest(
    fix,
    (sentences) =>
      gates.sentenceGateFor?.(pairingId, mindId, sentences) ??
      sentences.map((each) => {
        if (!each.quote || gates.allowFixQuote?.(pairingId, mindId, each) === true) return each;
        const { quote: _quote, ...rest } = each;
        return rest;
      }),
  );
}

export function gateComposedSentence(
  gates: NoteRequestGates,
  pairingId: string,
  mindId: string,
  composed: NoteComposedRequest,
): NoteComposedRequest {
  if (composed.kind !== "web-search" && composed.kind !== "update-citation") return composed;
  const sentence = gates.sentenceGateFor?.(pairingId, mindId, [
    { sentence: composed.sentence, verdict: "not-found" },
  ])[0]?.sentence;
  return sentence === undefined ? composed : { ...composed, sentence };
}

export function gateEditedRequest(
  gates: NoteRequestGates,
  pairingId: string,
  mindId: string,
  text: string,
  check: NoteQuoteCheck | undefined,
): string {
  const sentences =
    check?.kind === "fix"
      ? check.sentences
      : check?.kind === "document"
        ? check.sentences
        : undefined;
  if (!sentences?.length || !gates.sentenceGateFor) return text;
  const safe = gates.sentenceGateFor(pairingId, mindId, sentences);
  let result = text;
  const replaced = new Set<string>();
  for (let i = 0; i < sentences.length; i++) {
    const original = sentences[i];
    const replacement = safe[i];
    if (!original || !replacement)
      throw new InvalidInputError({ key: "error.noteAsk.quoteUnverifiable" });
    if (original.sentence !== replacement.sentence) {
      if (!replaced.has(original.sentence)) {
        const occurrences = result.split(original.sentence).length - 1;
        const expected = sentences.filter((item) => item.sentence === original.sentence).length;
        if (occurrences === 0 && result.includes(replacement.sentence)) {
          replaced.add(original.sentence);
        } else if (occurrences === 0 || occurrences > expected) {
          throw new InvalidInputError({ key: "error.noteAsk.quoteUnverifiable" });
        } else {
          result = result.replaceAll(original.sentence, () => replacement.sentence);
          replaced.add(original.sentence);
        }
      }
    }
    if (original.quote && !replacement.quote) {
      if (result.split(original.quote).length > 2)
        throw new InvalidInputError({ key: "error.noteAsk.quoteUnverifiable" });
      result = result.replace(original.quote, "");
    }
  }
  return result;
}
