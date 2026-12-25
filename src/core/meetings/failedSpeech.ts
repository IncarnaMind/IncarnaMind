import { isTheirs } from "../../shared/speakers";
import type { AudioSource } from "../api";
import type { Cue } from "../documents/formats/vtt";
import { addRange, type Range } from "./ranges";

/**
 * Speech the engine heard and couldn't read, with an error or a crash: after Stop it is read once
 * more from the audio, and what fails again is a gap in the Transcript.
 */
export interface FailedSpeech extends Range {
  source: AudioSource;
  /** Its second try has begun: marked before it does, so one that stops the engine or the app isn't read at every start. */
  tried?: true;
}

/** Failed speech this close together on one side, with no line of that side between, is one gap. */
const TOGETHER_MS = 5_000;

const isUntried = (each: FailedSpeech) => !each.tried;

/** Adds speech the engine failed on for the first time. */
export function addFailed(
  failed: readonly FailedSpeech[],
  { fromMs, toMs, source }: FailedSpeech,
): FailedSpeech[] {
  const waiting = addRange(failed.filter(isUntried), { fromMs, toMs, source });
  return [
    ...failed.filter((each) => each.tried),
    ...waiting.map((each) => ({ ...each, source: each.source ?? source })),
  ];
}

export interface SecondTry {
  failed(): readonly FailedSpeech[];
  /** Keeps what is left, and what is if the app closes before the next `keep`. */
  keep(failed: FailedSpeech[], ifClosed?: FailedSpeech[] | null): void;
  /** Gets the engine ready for the stretch: failing here isn't the speech's, so no try is counted. */
  ready(speech: FailedSpeech): Promise<void>;
  /** Reads the stretch, and gives what the engine failed on again; null when it stopped. */
  read(speech: FailedSpeech): Promise<FailedSpeech[] | null>;
  /** The Meeting records again, or the app closes: what is left waits. */
  over(): boolean;
}

/** Reads each failed stretch once more: those left in `failed` afterwards have no text. */
export async function tryAgain({ failed, keep, ready, read, over }: SecondTry): Promise<void> {
  for (let next = failed().find(isUntried); next && !over(); next = failed().find(isUntried)) {
    const speech = next;
    await ready(speech);
    const tried: FailedSpeech = { ...speech, tried: true };
    const others = () => failed().filter((each) => each !== speech && each !== tried);
    keep([...others(), tried], [...others(), speech]);
    try {
      const again = await read(speech);
      if (again) keep([...others(), ...again.map((each) => ({ ...each, tried: true as const }))]);
    } catch (error) {
      keep([...others(), speech]);
      throw error;
    }
  }
}

/** The stretches a Transcript lists for failed speech: one where it is next to each other on a side, or on both at once. */
export function missingStretches(
  failed: readonly FailedSpeech[],
  cues: readonly Cue[],
  inCall: boolean,
): Range[] {
  const stretches: FailedSpeech[] = [];
  for (const each of [...failed].sort((a, b) => a.fromMs - b.fromMs)) {
    const last = stretches.findLast((stretch) => stretch.source === each.source);
    const line =
      last &&
      cues.some(
        (cue) =>
          (inCall && isTheirs(cue.speaker)) === (each.source === "system") &&
          cue.startMs >= last.toMs &&
          cue.startMs < each.fromMs,
      );
    if (last && !line && each.fromMs - last.toMs <= TOGETHER_MS) {
      last.toMs = Math.max(last.toMs, each.toMs);
    } else stretches.push({ ...each });
  }
  return stretches.reduce<Range[]>((all, { fromMs, toMs }) => addRange(all, { fromMs, toMs }), []);
}
