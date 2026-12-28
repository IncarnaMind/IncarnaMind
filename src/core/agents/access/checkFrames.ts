import { RULES_GIVEN } from "../ownCheck";
import { type JsonSize, joinedFits, jsonSize, type ResultBound } from "../resultBound";
import type { AgentCheckFrame, AgentCheckSentence, DrawnPart } from "./checkTypes";
import { slideCandidates } from "./slideFit";

/** Builds a single-sentence `DrawnPart` for bound sizing without the full rules (#3948). */
export function aloneDrawnPart(
  task: string,
  sentence: AgentCheckSentence,
  ownFrames: readonly AgentCheckFrame[],
  slides: Readonly<Record<string, string>> | undefined,
  extra: Partial<DrawnPart>,
): DrawnPart {
  return {
    task,
    ...frameParts(ownFrames, slides),
    sentences: [sentence],
    left: Number.MAX_SAFE_INTEGER,
    how: RULES_GIVEN,
    ...extra,
  };
}

/** Frames and the slides they reference (once per slide per list), as spreadable properties (#3455). */
export function frameParts(
  frames: readonly AgentCheckFrame[] | undefined,
  allSlides: Readonly<Record<string, string>> | undefined,
): { frames?: AgentCheckFrame[]; slides?: Record<string, string> } {
  if (!frames?.length) return {};
  const out: Record<string, string> = {};
  if (allSlides) {
    for (const frame of frames) {
      if (frame.slide === undefined) continue;
      const key = String(frame.slide);
      const text = allSlides[key];
      if (text !== undefined && !(key in out)) out[key] = text;
    }
  }
  return {
    frames: [...frames],
    ...(Object.keys(out).length > 0 && { slides: out }),
  };
}

/** Deduplicated frames referenced by `list`, in order of first use. */
export function framesOf(
  list: readonly { frame?: number }[],
  frameById: ReadonlyMap<number, AgentCheckFrame>,
): AgentCheckFrame[] {
  const seen = new Set<number>();
  const kept: AgentCheckFrame[] = [];
  for (const each of list) {
    if (each.frame === undefined || seen.has(each.frame)) continue;
    seen.add(each.frame);
    const found = frameById.get(each.frame);
    if (found) kept.push(found);
  }
  return kept;
}

function withoutFrameField<S extends { frame?: number }>(
  candidate: S,
  frames: AgentCheckFrame[],
  current: AgentCheckFrame,
  field: "sectionOpening" | "slide",
): S {
  const { id: _id, [field]: _dropped, ...plain } = current;
  let nextFrame: number | undefined;
  if (Object.keys(plain).length > 0) {
    const key = JSON.stringify(plain);
    const existing = frames.find(({ id: _existingId, ...rest }) => JSON.stringify(rest) === key);
    if (existing) {
      nextFrame = existing.id;
    } else {
      nextFrame = frames.length + 1;
      frames.push({ id: nextFrame, ...plain });
    }
  }
  const { frame: _frame, ...withoutFrame } = candidate;
  return (nextFrame === undefined ? withoutFrame : { ...withoutFrame, frame: nextFrame }) as S;
}

/**
 * Trims optional per-draw context (`before`, `sectionOpening`, then slide chart points, speaker
 * notes, or the slide as a whole) only when keeping it would push a single sentence past the
 * result bound and mark it too long (#3948).
 */
export function fitOptionalContext<S extends { before?: string; frame?: number }>(
  sentence: S,
  frames: AgentCheckFrame[],
  fits: (candidate: S, slides?: Readonly<Record<string, string>>) => boolean,
  slides?: Record<string, string>,
  onSlideShortened?: () => void,
): S | null {
  if (fits(sentence, slides)) return sentence;
  let candidate = sentence;
  if (candidate.before !== undefined) {
    const { before: _before, ...rest } = candidate;
    candidate = rest as S;
    if (fits(candidate, slides)) return candidate;
  }
  if (candidate.frame === undefined) return null;
  let current = frames.find((each) => each.id === candidate.frame);
  if (!current) return null;
  if (current.sectionOpening !== undefined) {
    candidate = withoutFrameField(candidate, frames, current, "sectionOpening");
    if (fits(candidate, slides)) return candidate;
    current =
      candidate.frame === undefined
        ? undefined
        : frames.find((each) => each.id === candidate.frame);
  }
  if (current?.slide !== undefined) {
    const slideKey = String(current.slide);
    const rawSlide = slides?.[slideKey];
    if (slides && rawSlide !== undefined) {
      for (const shortSlide of slideCandidates(rawSlide)) {
        const trialSlides = { ...slides, [slideKey]: shortSlide };
        if (fits(candidate, trialSlides)) {
          slides[slideKey] = shortSlide;
          onSlideShortened?.();
          if (sentence.before !== undefined && candidate !== sentence && fits(sentence, slides)) {
            return sentence;
          }
          return candidate;
        }
      }
    }
    const withoutSlide = withoutFrameField(candidate, frames, current, "slide");
    if (fits(withoutSlide, slides)) return withoutSlide;
  }
  return null;
}

/**
 * Fits `sentence` against a `Map`-indexed frame table, trimming optional `before`,
 * `sectionOpening`, or oversized slide text only when keeping them would exceed the bound (#3948).
 */
export function fitOptionalInMap<S extends { before?: string; frame?: number }>(
  sentence: S,
  frameById: Map<number, AgentCheckFrame>,
  fits: (
    candidate: S,
    ownFrames: AgentCheckFrame[],
    slides?: Readonly<Record<string, string>>,
  ) => boolean,
  slides?: Record<string, string>,
): S | null {
  const framesList = [...frameById.values()];
  const fitted = fitOptionalContext(
    sentence,
    framesList,
    (candidate, useSlides) => {
      const own =
        candidate.frame === undefined
          ? undefined
          : framesList.find((each) => each.id === candidate.frame);
      return fits(candidate, own ? [own] : [], useSlides);
    },
    slides,
  );
  if (!fitted) return null;
  for (const frame of framesList) {
    if (!frameById.has(frame.id)) frameById.set(frame.id, frame);
  }
  return fitted;
}

/**
 * Splits `candidates` into trimmed sentences (trimming optional context only when needed to fit
 * alone) and the indices of sentences that still exceed the bound.
 */
export function fitPendingOptional<T extends { id?: string; before?: string; frame?: number }>(
  candidates: T[],
  limit: number,
  frameById: Map<number, AgentCheckFrame>,
  fits: (
    candidate: Omit<T, "id">,
    ownFrames: AgentCheckFrame[],
    slides?: Readonly<Record<string, string>>,
  ) => boolean,
  slides?: Record<string, string>,
): number[] {
  const tooLong: number[] = [];
  for (let at = 0; at < Math.min(candidates.length, limit); at += 1) {
    const candidate = candidates[at];
    if (!candidate) continue;
    const { id, ...own } = candidate;
    const fitted = fitOptionalInMap(own, frameById, fits, slides);
    if (fitted) candidates[at] = { ...fitted, ...(id !== undefined && { id }) } as T;
    else tooLong.push(at);
  }
  return tooLong;
}

/** Trims optional context on each drawn sentence that only fits alone without it. */
export function trimClaimedOptional<T extends { id?: string; before?: string; frame?: number }>(
  sentences: readonly T[],
  frames: readonly AgentCheckFrame[] | undefined,
  slides: Readonly<Record<string, string>> | undefined,
  fits: (
    candidate: Omit<T, "id">,
    ownFrames: AgentCheckFrame[],
    slides?: Readonly<Record<string, string>>,
  ) => boolean,
): {
  sentences: Omit<T, "id">[];
  frameParts: { frames?: AgentCheckFrame[]; slides?: Record<string, string> };
} {
  const frameById = new Map((frames ?? []).map((each) => [each.id, each]));
  const slidesMap = slides ? { ...slides } : undefined;
  const finalSentences = sentences.map((each) => {
    const { id: _id, ...pub } = each;
    return fitOptionalInMap(pub, frameById, fits, slidesMap) ?? pub;
  });
  return {
    sentences: finalSentences,
    frameParts: frameParts(framesOf(finalSentences, frameById), slidesMap),
  };
}

/** Trims optional context on each preloaded entry that only fits alone without it. */
export function trimEntriesOptional<E extends { sentence: AgentCheckSentence }>(
  entries: readonly E[],
  frameById: Map<number, AgentCheckFrame>,
  fitsAlone: (
    sentence: AgentCheckSentence,
    ownFrames: AgentCheckFrame[],
    slides?: Readonly<Record<string, string>>,
  ) => boolean,
  slides?: Record<string, string>,
): E[] {
  return entries.map((entry) => {
    const fitted = fitOptionalInMap(
      entry.sentence,
      frameById,
      (item, ownFrames, useSlides) => fitsAlone({ ...item, passages: [] }, ownFrames, useSlides),
      slides,
    );
    return fitted ? { ...entry, sentence: fitted } : entry;
  });
}

/**
 * Splits a direct-check page's sentences into eligible (with optional context trimmed only when
 * needed to fit alone) and too-long, caching each frame's empty envelope (#3948).
 */
export function fitDirectPending<S extends { before?: string; frame?: number }>(input: {
  pending: readonly S[];
  tooLongBefore: number;
  frames: AgentCheckFrame[];
  slides: Record<string, string> | undefined;
  bound: ResultBound;
  envelope: (
    sentence: S,
    longCount: number,
    slides: Readonly<Record<string, string>> | undefined,
  ) => object;
  shown: (sentence: S) => object;
  cited: (sentence: S) => object;
}): { eligible: S[]; tooLong: S[] } {
  const { pending, tooLongBefore, frames, slides, bound, envelope, shown, cited } = input;
  const eligible: S[] = [];
  const tooLong: S[] = [];
  const envelopes = new Map<number | undefined, Map<number, JsonSize>>();
  const envelopeOf = (
    sentence: S,
    longCount: number,
    useSlides?: Readonly<Record<string, string>>,
  ): JsonSize => {
    if (useSlides !== undefined && useSlides !== slides) {
      return jsonSize(envelope(sentence, longCount, useSlides));
    }
    const byCount = envelopes.get(sentence.frame) ?? new Map<number, JsonSize>();
    envelopes.set(sentence.frame, byCount);
    let size = byCount.get(longCount);
    if (size === undefined) {
      size = jsonSize(envelope(sentence, longCount, slides));
      byCount.set(longCount, size);
    }
    return size;
  };
  for (const sentence of pending) {
    const fitted = fitOptionalContext(
      sentence,
      frames,
      (candidate, useSlides) =>
        joinedFits(
          [
            envelopeOf(candidate, tooLongBefore + tooLong.length + 1, useSlides),
            jsonSize(shown(candidate)),
            jsonSize(cited(candidate)),
          ],
          bound,
        ),
      slides,
      () => envelopes.clear(),
    );
    if (fitted) eligible.push(fitted);
    else tooLong.push(sentence);
  }
  return { eligible, tooLong };
}
