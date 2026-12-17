import { fixRequestWords } from "../../shared/fixRequest";
import { ASK_VERDICTS, type AskedSentence, type NoteFixRequest } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Language } from "../language";
import type { Database } from "../storage";

export function parseAskedSentence(each: unknown): AskedSentence {
  if (!isRecord(each)) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const verdict = ASK_VERDICTS.find((candidate) => candidate === each.verdict);
  const sentence = typeof each.sentence === "string" ? each.sentence.trim() : "";
  if (!verdict || sentence === "") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const checkId =
    typeof each.checkId === "string" && each.checkId !== "" ? each.checkId : undefined;
  const quote =
    typeof each.quote === "string" && each.quote.trim() !== "" ? each.quote.trim() : undefined;
  return {
    sentence,
    verdict,
    ...(checkId !== undefined && { checkId }),
    ...(quote !== undefined && { quote }),
  };
}

/** Parses structured fix sentences whole without cutting or applying the typed-text cap (#822). */
export function parseFixRequest(value: unknown): NoteFixRequest | null {
  if (value === undefined) return null;
  if (!isRecord(value)) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const language: Language | null =
    value.language === "en" || value.language === "zh-CN" ? value.language : null;
  if (!language || !Array.isArray(value.sentences) || value.sentences.length === 0) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return { sentences: value.sentences.map(parseAskedSentence), language };
}

export function formatFixRequest(
  fix: NoteFixRequest,
  allowQuote: (sentence: AskedSentence) => boolean,
): string {
  const gated = fix.sentences.map((each) => {
    if (!each.quote || allowQuote(each)) return each;
    const { quote: _, ...withoutQuote } = each;
    return withoutQuote;
  });
  return fixRequestWords(gated, fix.language);
}

export function syncFixRequestInDb(
  db: Database,
  now: () => string,
  id: string,
  currentWords: string,
  wordsNow: string,
  onlyWaiting = false,
): string {
  if (wordsNow !== currentWords) {
    try {
      db.run(
        `UPDATE own_ai_turns SET request = ?, updated_at = ? WHERE id = ?${onlyWaiting ? " AND outcome = 'waiting'" : ""}`,
        [wordsNow, now(), id],
      );
    } catch {
      // Delivery still uses the freshly gated request text.
    }
  }
  return wordsNow;
}
