import type { CitedQuote } from "../api";
import type {
  AgentCheckFrame,
  AgentCheckPassage,
  AgentCheckSentence,
  AgentPassage,
} from "./access";
import { type PeriodMonths, withMonthFiles } from "./monthFiles";
import { sameFirstWorkbookRow } from "./workbookPageSize";

export interface CitedSentencePassages {
  sentence: AgentCheckSentence;
  cited: AgentPassage[];
  cites: { token: string; passage: AgentPassage }[];
}

export interface SentencePassages {
  sentence: AgentCheckSentence;
  passages: AgentPassage[];
  cites: { token: string; passage: AgentPassage }[];
  /** Those of `passages` a page goes without before it goes without any: its last ones (#5038). */
  ifRoom?: ReadonlySet<AgentPassage>;
  /** The workbooks that hold, month by month, the longer period the sentence is about. */
  months?: PeriodMonths;
}

export interface CitedPassageResolver<P> {
  findPassage(passageId: string): P | null;
  formatPassage(passage: P, quote: string): AgentPassage;
  mintCiteToken(passage: P, quote: string): string | null;
}

const passageKey = (passage: AgentPassage) => `${passage.passageId}\u0000${passage.text}`;

export const searchTextForSentence = (
  sentence: AgentCheckSentence,
  frameById: ReadonlyMap<number, AgentCheckFrame>,
  { opening = true }: { opening?: boolean } = {},
): string => {
  const frame = sentence.frame !== undefined ? frameById.get(sentence.frame) : undefined;
  const above = [opening && frame?.opening, frame?.above].filter(Boolean).join("\n");
  const lead = above ? (above.length > 200 ? above.slice(-200) : above) : undefined;
  const { heading, table, firstRow } = frame ?? {};
  return [heading, lead, table, firstRow, sentence.row, sentence.column, sentence.text]
    .filter(Boolean)
    .join(" ");
};

/** Resolves one sentence's cited Passages and `[cite:…]` tokens (#3946, #4213). */
export function resolveCitedOne<P>(
  sentence: AgentCheckSentence,
  drawnQuotes: readonly CitedQuote[] | undefined,
  resolver: CitedPassageResolver<P>,
): CitedSentencePassages {
  const quotes = (drawnQuotes ?? []).flatMap((quote) => {
    const passage = quote.passageId ? resolver.findPassage(quote.passageId) : null;
    return passage ? [{ quote, passage }] : [];
  });
  const cited = quotes.map(({ quote, passage }) => resolver.formatPassage(passage, quote.quote));
  const cites = quotes.flatMap(({ quote, passage }, index) => {
    const shown = cited[index];
    if (!shown) return [];
    const token = resolver.mintCiteToken(passage, quote.quote);
    return token ? [{ token, passage: shown }] : [];
  });
  return { sentence, cited, cites };
}

/**
 * Resolves each sentence's cited Passages and `[cite:…]` tokens using the same quote-centered
 * lookup as the sealed Check button run (#3946, #4213).
 */
export function resolveCitedForTask<P>(
  sentences: readonly AgentCheckSentence[],
  drawnCited: readonly (readonly CitedQuote[])[] | undefined,
  resolver: CitedPassageResolver<P>,
): CitedSentencePassages[] {
  return sentences.map((sentence, at) => resolveCitedOne(sentence, drawnCited?.[at], resolver));
}

function assignPassageRefs(
  read: readonly AgentPassage[],
  refs: ReadonlyMap<string, string>,
): {
  added: AgentCheckPassage[];
  named: string[];
  refOf: Map<AgentPassage, string>;
} {
  const added: AgentCheckPassage[] = [];
  const named: string[] = [];
  const refOf = new Map<AgentPassage, string>();
  for (const passage of read) {
    const key = passageKey(passage);
    const known = refs.get(key) ?? added.find((each) => passageKey(each) === key)?.ref;
    const ref = known ?? `P${refs.size + added.length + 1}`;
    if (!known) added.push({ ref, ...passage });
    if (!named.includes(ref)) named.push(ref);
    refOf.set(passage, ref);
  }
  return { added, named, refOf };
}

function sentenceWithPassageRefs(
  sentence: AgentCheckSentence,
  named: string[],
  cites: readonly { token: string; passage: AgentPassage }[],
  refOf: ReadonlyMap<AgentPassage, string>,
): AgentCheckSentence {
  // Each [cite:…] goes with the Passage showing its quote, none with one not sent (#3946).
  const cited = [
    ...new Set(
      cites
        .filter(({ passage }) => named.includes(refOf.get(passage) ?? ""))
        .map(({ token }) => token),
    ),
  ];
  return { ...sentence, passages: named, ...(cited.length > 0 && { cited }) };
}

/**
 * Names each part of a Passage shown once, as many whole sentences as fit the bound (#3941): a
 * Passage shown around another sentence's words is another part, as it may not hold this one's.
 * A sentence that doesn't fit `alone`, on a page of its own with no Passages and no rules, is
 * never cut: its number is returned in `tooLong` to be marked Not checked, the same in every
 * draw (#3948).
 */
export function fitCheckPassages(
  found: readonly SentencePassages[],
  build: (
    sentences: AgentCheckSentence[],
    passages: AgentCheckPassage[],
    frames: AgentCheckFrame[],
  ) => object,
  frameById: ReadonlyMap<number, AgentCheckFrame>,
  alone: (sentence: AgentCheckSentence, frames: AgentCheckFrame[]) => boolean,
  fits: (value: object) => boolean,
): {
  sentences: AgentCheckSentence[];
  passages: AgentCheckPassage[];
  tooLong: number[];
  consumed: number;
  frames?: AgentCheckFrame[];
} {
  const refs = new Map<string, string>();
  const passages: AgentCheckPassage[] = [];
  const sentences: AgentCheckSentence[] = [];
  const frames: AgentCheckFrame[] = [];
  const sentFrames = new Set<number>();
  const tooLong: number[] = [];
  let consumed = 0;

  if (found.length > 1) {
    const first = found[0];
    const firstFrame =
      first && first.sentence.frame !== undefined ? frameById.get(first.sentence.frame) : undefined;
    if (first && alone({ ...first.sentence, passages: [] }, firstFrame ? [firstFrame] : [])) {
      const packed = packOfferPassages(found);
      const seen = new Set<number>();
      const allFrames: AgentCheckFrame[] = [];
      for (const { sentence } of found) {
        const frame =
          sentence.frame !== undefined && !seen.has(sentence.frame)
            ? frameById.get(sentence.frame)
            : undefined;
        if (frame) {
          seen.add(frame.id);
          allFrames.push(frame);
        }
      }
      if (fits(build(packed.sentences, packed.passages, allFrames))) {
        return {
          ...packed,
          tooLong,
          consumed: found.length,
          ...(allFrames.length > 0 && { frames: allFrames }),
        };
      }
    }
  }

  for (const { sentence, passages: read, cites } of found) {
    const { added, named, refOf } = assignPassageRefs(read, refs);
    const nextFrame =
      sentence.frame !== undefined && !sentFrames.has(sentence.frame)
        ? frameById.get(sentence.frame)
        : undefined;
    const withFrame = nextFrame ? [...frames, nextFrame] : frames;
    let given = sentenceWithPassageRefs(sentence, named, cites, refOf);
    if (
      sentences.length > 0 &&
      !fits(build([...sentences, given], [...passages, ...added], withFrame))
    ) {
      if (sameFirstWorkbookRow(sentences, sentence)) {
        while (
          added.length > 0 &&
          !fits(build([...sentences, given], [...passages, ...added], withFrame))
        ) {
          const dropped = added.pop();
          if (dropped) named.splice(named.indexOf(dropped.ref), 1);
          given = sentenceWithPassageRefs(sentence, named, cites, refOf);
        }
      }
      if (!fits(build([...sentences, given], [...passages, ...added], withFrame))) break;
    }
    if (sentences.length === 0) {
      if (!alone({ ...sentence, passages: [] }, nextFrame ? [nextFrame] : [])) {
        tooLong.push(sentence.n);
        consumed += 1;
        continue;
      }
      // A sentence too long alone with its Passages is shown fewer, for its run to read (#3946).
      while (added.length > 0 && !fits(build([given], added, withFrame))) {
        const dropped = added.pop();
        if (dropped) named.splice(named.indexOf(dropped.ref), 1);
        given = sentenceWithPassageRefs(sentence, named, cites, refOf);
      }
      if (!fits(build([given], added, withFrame))) break;
    }
    sentences.push(given);
    consumed += 1;
    if (nextFrame) {
      sentFrames.add(nextFrame.id);
      frames.push(nextFrame);
    }
    for (const each of added) {
      refs.set(passageKey(each), each.ref);
      passages.push(each);
    }
  }
  return { sentences, passages, tooLong, consumed, ...(frames.length > 0 && { frames }) };
}

/**
 * Deduplicates cited and searched Passages and attaches each sentence's `passages` refs and
 * `cited` `[cite:…]` tokens with the exact same order and refs as `fitCheckPassages` (#4213).
 */
export function packOfferPassages(entries: readonly SentencePassages[]): {
  sentences: AgentCheckSentence[];
  passages: AgentCheckPassage[];
} {
  const refs = new Map<string, string>();
  const passages: AgentCheckPassage[] = [];
  const sentences: AgentCheckSentence[] = [];
  for (const { sentence, passages: read, cites } of entries) {
    const { added, named, refOf } = assignPassageRefs(read, refs);
    for (const each of added) {
      refs.set(passageKey(each), each.ref);
      passages.push(each);
    }
    sentences.push(sentenceWithPassageRefs(sentence, named, cites, refOf));
  }
  return { sentences, passages };
}

/**
 * Attaches all Passages (cited and searched) of an offered Check page if and only if the whole
 * page fits within `resultFits`; otherwise returns `null` so the caller falls back whole to the
 * no-Passages path (#4213).
 */
export function tryAttachOfferPassages(params: {
  entries: readonly SentencePassages[];
  givenHow: () => { how: string; commit: () => void };
  buildCandidate: (
    sentences: AgentCheckSentence[],
    passages: AgentCheckPassage[],
    how: string,
  ) => object;
  resultFits: (value: object) => boolean;
}): { sentences: AgentCheckSentence[]; passages: AgentCheckPassage[]; how: string } | null {
  const { how: rules, commit } = params.givenHow();
  const how = withMonthFiles(
    rules,
    params.entries,
    params.entries.map(({ sentence }) => sentence),
  );
  const fits = ({ sentences, passages }: ReturnType<typeof packOfferPassages>) =>
    params.resultFits(params.buildCandidate(sentences, passages, how));
  let packed = packOfferPassages(params.entries);
  if (!fits(packed) && params.entries.some(({ ifRoom }) => ifRoom?.size)) {
    packed = packOfferPassages(
      params.entries.map((entry) => ({
        ...entry,
        passages: entry.passages.filter((passage) => !entry.ifRoom?.has(passage)),
      })),
    );
  }
  if (packed.passages.length === 0 || !fits(packed)) return null;
  commit();
  return { sentences: packed.sentences, passages: packed.passages, how };
}

export async function attachPreloadOfferPassages(params: {
  loadEntries: () => Promise<readonly SentencePassages[]>;
  onLoadError: (error: unknown) => void;
  givenHow: () => { how: string; commit: () => void };
  makeCandidate: (
    sentences: AgentCheckSentence[],
    how: string,
    passages?: AgentCheckPassage[],
  ) => object;
  plainSentences: AgentCheckSentence[];
  plainHow: string;
  onPlainFallback?: (plainTask: object) => void;
  resultFits: (value: object) => boolean;
}): Promise<{
  sentences: AgentCheckSentence[];
  passages: AgentCheckPassage[];
  how: string;
} | null> {
  const probeGiven = params.givenHow();
  const probe = params.plainSentences.map((sentence) => ({ ...sentence, passages: [] }));
  if (!params.resultFits(params.makeCandidate(probe, probeGiven.how))) {
    return null;
  }
  let entries: readonly SentencePassages[];
  try {
    entries = await params.loadEntries();
  } catch (error) {
    params.onLoadError(error);
    return null;
  }
  return tryAttachOfferPassages({
    entries,
    givenHow: () => {
      // Re-read rules after entries finish loading so concurrent state changes are reflected (#4036).
      const given = params.givenHow();
      return {
        how: given.how,
        // The plain offer keeps the rules it was drawn with, before those with Passages replace them.
        commit: () => {
          params.onPlainFallback?.(params.makeCandidate(params.plainSentences, params.plainHow));
          given.commit();
        },
      };
    },
    buildCandidate: (sentences, passages, candidateHow) =>
      params.makeCandidate(sentences, candidateHow, passages),
    resultFits: params.resultFits,
  });
}
