import { RULES_GIVEN } from "../ownCheck";
import type { AgentCheckFrame, AgentCheckSentence, DrawnPart } from "./checkTypes";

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

/**
 * Drops optional per-draw context (`before`, then `sectionOpening`) only when keeping it would
 * push a single sentence past the result bound and mark it too long (#3948).
 */
export function fitOptionalContext<S extends { before?: string; frame?: number }>(
  sentence: S,
  frames: AgentCheckFrame[],
  fits: (candidate: S) => boolean,
): S | null {
  if (fits(sentence)) return sentence;
  let candidate = sentence;
  if (candidate.before !== undefined) {
    const { before: _before, ...rest } = candidate;
    candidate = rest as S;
    if (fits(candidate)) return candidate;
  }
  if (candidate.frame === undefined) return null;
  const current = frames.find((each) => each.id === candidate.frame);
  if (!current?.sectionOpening) return null;
  const { id: _id, sectionOpening: _opening, ...plain } = current;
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
  const trimmed = (
    nextFrame === undefined ? withoutFrame : { ...withoutFrame, frame: nextFrame }
  ) as S;
  return fits(trimmed) ? trimmed : null;
}

/**
 * Fits `sentence` against a `Map`-indexed frame table, dropping optional `before` or
 * `sectionOpening` only when keeping them would exceed the bound (#3948).
 */
export function fitOptionalInMap<S extends { before?: string; frame?: number }>(
  sentence: S,
  frameById: Map<number, AgentCheckFrame>,
  fits: (candidate: S, ownFrames: AgentCheckFrame[]) => boolean,
): S | null {
  const framesList = [...frameById.values()];
  const fitted = fitOptionalContext(sentence, framesList, (candidate) => {
    const own =
      candidate.frame === undefined
        ? undefined
        : framesList.find((each) => each.id === candidate.frame);
    return fits(candidate, own ? [own] : []);
  });
  if (!fitted) return null;
  for (const frame of framesList) {
    if (!frameById.has(frame.id)) frameById.set(frame.id, frame);
  }
  return fitted;
}

/**
 * Splits `candidates` into trimmed sentences (dropping optional `before` / `sectionOpening` only
 * when needed to fit alone) and the indices of sentences that still exceed the bound.
 */
export function fitPendingOptional<T extends { id?: string; before?: string; frame?: number }>(
  candidates: T[],
  limit: number,
  frameById: Map<number, AgentCheckFrame>,
  fits: (candidate: Omit<T, "id">, ownFrames: AgentCheckFrame[]) => boolean,
): number[] {
  const tooLong: number[] = [];
  for (let at = 0; at < Math.min(candidates.length, limit); at += 1) {
    const candidate = candidates[at];
    if (!candidate) continue;
    const { id, ...own } = candidate;
    const fitted = fitOptionalInMap(own, frameById, fits);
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
  fits: (candidate: Omit<T, "id">, ownFrames: AgentCheckFrame[]) => boolean,
): {
  sentences: Omit<T, "id">[];
  frameParts: { frames?: AgentCheckFrame[]; slides?: Record<string, string> };
} {
  const frameById = new Map((frames ?? []).map((each) => [each.id, each]));
  const finalSentences = sentences.map((each) => {
    const { id: _id, ...pub } = each;
    return fitOptionalInMap(pub, frameById, fits) ?? pub;
  });
  return {
    sentences: finalSentences,
    frameParts: frameParts(framesOf(finalSentences, frameById), slides),
  };
}

/** Trims optional context on each preloaded entry that only fits alone without it. */
export function trimEntriesOptional<E extends { sentence: AgentCheckSentence }>(
  entries: readonly E[],
  frameById: Map<number, AgentCheckFrame>,
  fitsAlone: (sentence: AgentCheckSentence, ownFrames: AgentCheckFrame[]) => boolean,
): E[] {
  return entries.map((entry) => {
    const fitted = fitOptionalInMap(entry.sentence, frameById, (item, ownFrames) =>
      fitsAlone({ ...item, passages: [] }, ownFrames),
    );
    return fitted ? { ...entry, sentence: fitted } : entry;
  });
}
