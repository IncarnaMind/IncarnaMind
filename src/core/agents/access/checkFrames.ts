import type { AgentCheckFrame, AgentCheckSentence } from "./checkTypes";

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
  list: readonly AgentCheckSentence[],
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
