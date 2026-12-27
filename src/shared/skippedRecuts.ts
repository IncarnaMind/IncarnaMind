/**
 * The lines a check left out, on the sentences as they are cut now (#5013): one cut differently
 * then stays left out while each of its pieces was, so it is not asked about for its cut alone.
 */
import { blockLineKey, blockOfLineKey, isSkippedLine, isWordsKey, sentenceKey } from "./mindCheck";
import { recutsOf } from "./sentenceCuts";
import { hasWords, isClaim, type SentenceSpan, wordsAt } from "./sentences";

/** Checks before this version did not sort short pieces. */
export const ALL_LINES_READS = 2;

/** A stretch of a text cut differently, by its sentences' `sentenceKey`s; `earlier` holds those a check asks about. */
export interface RecutKeys {
  now: readonly string[];
  earlier: readonly string[];
}

export function recutKeysOf(text: string, allLines = false): RecutKeys[] {
  const wordsOf = (spans: readonly SentenceSpan[]) => spans.map((span) => wordsAt(text, span));
  return recutsOf(text).flatMap(({ now, earlier }) => {
    const asked = wordsOf(earlier).filter(allLines ? hasWords : isClaim);
    return asked.length > 0
      ? [{ now: wordsOf(now).map(sentenceKey), earlier: asked.map(sentenceKey) }]
      : [];
  });
}

/**
 * `skipped` with the keys of the lines cut from others it holds. `recuts`: those of each Block's
 * text, read only for a Block it can hold a line of.
 */
export function withRecuts(
  skipped: ReadonlySet<string>,
  recuts: Iterable<{ blockId: string; keys: () => readonly RecutKeys[] }>,
): Set<string> {
  const added = new Set<string>();
  const keysNow = [...skipped];
  const anywhere = keysNow.some(isWordsKey);
  const blocks = new Set(keysNow.map(blockOfLineKey));
  for (const { blockId, keys } of recuts) {
    if (!anywhere && !blocks.has(blockId)) continue;
    for (const { now, earlier } of keys()) {
      if (!earlier.every((key) => isSkippedLine(skipped, blockId, key))) continue;
      const byWords = earlier.every((key) => skipped.has(key));
      for (const key of now) added.add(byWords ? key : blockLineKey(blockId, key));
    }
  }
  return new Set([...skipped, ...added]);
}
