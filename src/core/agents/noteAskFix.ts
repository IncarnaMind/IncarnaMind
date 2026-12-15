import { clipText, fixRequestWords } from "../../shared/fixRequest";
import { ASK_VERDICTS, type AskedSentence, MAX_ASKED_SENTENCES, type NoteFixRequest } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Language } from "../language";
import type { Database } from "../storage";

export function parseFixRequest(
  value: unknown,
  maxWords: number,
  maxQuote: number,
): NoteFixRequest | null {
  if (value === undefined) return null;
  if (!isRecord(value)) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const language: Language | null =
    value.language === "en" || value.language === "zh-CN" ? value.language : null;
  if (!language || !Array.isArray(value.sentences) || value.sentences.length === 0) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  if (value.sentences.length > MAX_ASKED_SENTENCES) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  const sentences: AskedSentence[] = value.sentences.map((each) => {
    if (!isRecord(each)) throw new InvalidInputError({ key: "error.agent.askRequest" });
    const verdict = ASK_VERDICTS.find((candidate) => candidate === each.verdict);
    const rawSentence = typeof each.sentence === "string" ? each.sentence.trim() : "";
    if (!verdict || rawSentence === "") {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const sentence = clipText(rawSentence, maxWords);
    const checkId =
      typeof each.checkId === "string" && each.checkId !== "" ? each.checkId : undefined;
    const quote =
      typeof each.quote === "string" && each.quote.trim() !== ""
        ? clipText(each.quote.trim(), maxQuote)
        : undefined;
    return {
      sentence,
      verdict,
      ...(checkId !== undefined && { checkId }),
      ...(quote !== undefined && { quote }),
    };
  });
  return { sentences, language };
}

export function formatFixRequest(
  fix: NoteFixRequest,
  allowQuote: (sentence: AskedSentence) => boolean,
  trimWords: (value: unknown, limit: number) => string,
  maxWords: number,
): string {
  const gated = fix.sentences.map((each) => {
    if (!each.quote || allowQuote(each)) return each;
    const { quote: _, ...withoutQuote } = each;
    return withoutQuote;
  });
  return trimWords(fixRequestWords(gated, fix.language, maxWords), maxWords);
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
