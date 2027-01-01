import type { HeardWord } from "../../shared/wordTimes";
import { MEETING_SAMPLE_RATE } from "../adapters";
import { activeSpeechMs } from "./speechRecovery";
import { repeatedTail } from "./speechText";
import { sharedWordCount, spokenLanguageOf, spokenUnits, writtenOutside } from "./spokenLanguage";

const SHORT_REPLY_SPEECH_MS = 1500;

export async function retryUnknownLanguage(
  plain: string,
  samples: Float32Array,
  recent: readonly (string | null)[],
  heardWords: readonly HeardWord[] | undefined,
  read: (language: string) => Promise<string>,
): Promise<string> {
  const seconds = samples.length / MEETING_SAMPLE_RATE;
  if (spokenUnits(plain) <= 2 && activeSpeechMs(samples, 0, seconds * 1000) < SHORT_REPLY_SPEECH_MS)
    return plain;
  const liveText = heardWords?.map((word) => word.text).join(" ") ?? "";
  const candidates = [...new Set([spokenLanguageOf(liveText), ...recent.toReversed()])]
    .filter((each): each is string => Boolean(each))
    .slice(0, 2);
  let best: { text: string; language: string; overlap: number } | undefined;
  for (const candidate of candidates) {
    try {
      const text = await read(candidate);
      if (
        !writtenOutside(text, candidate) &&
        !repeatedTail(text) &&
        spokenUnits(text) >= Math.max(2, spokenUnits(plain) * 2)
      ) {
        const overlap = sharedWordCount(text, liveText);
        if (
          (!liveText || overlap > 0) &&
          (!best ||
            (liveText ? overlap > best.overlap : spokenUnits(text) > spokenUnits(best.text)))
        )
          best = { text, language: candidate, overlap };
      }
    } catch (error) {
      console.warn(
        "The speech model couldn't read a collapsed stretch again in its call's language.",
        {
          language: candidate,
          seconds: Math.round(seconds * 10) / 10,
          error: error instanceof Error ? error.name : typeof error,
        },
      );
    }
  }
  if (!best) return plain;
  console.warn("A collapsed stretch was read again in its call's language.", {
    language: best.language,
    seconds: Math.round(seconds * 10) / 10,
  });
  return best.text;
}
