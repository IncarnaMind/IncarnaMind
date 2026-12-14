import type { CitedQuote } from "../api";
import type {
  AgentCheckFrame,
  AgentCheckPassage,
  AgentCheckSentence,
  AgentPassage,
} from "./access";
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
}

export interface CitedPassageResolver<P> {
  findPassage(passageId: string): P | null;
  formatPassage(passage: P, quote: string): AgentPassage;
  mintCiteToken(passage: P, quote: string): string | null;
}

export interface PreparedPreloadDelivery<R> {
  mindId: string;
  mindTitle: string;
  taskJson: string;
  plainFallbackJson: string | null;
  /** The rules that go with `taskJson`, and with `plainFallbackJson`. */
  sent: R | undefined;
  plainSent: R | undefined;
  passageDocIds: readonly string[];
  passageVersions: ReadonlyMap<string, string | undefined>;
  passageCount: number;
  delivered: boolean;
}

const passageKey = (passage: AgentPassage) => `${passage.passageId}\u0000${passage.text}`;

export const searchTextForSentence = (
  sentence: AgentCheckSentence,
  frameById: ReadonlyMap<number, AgentCheckFrame>,
): string => {
  const frame = sentence.frame !== undefined ? frameById.get(sentence.frame) : undefined;
  const above = frame?.above;
  const lead = above ? (above.length > 200 ? above.slice(-200) : above) : undefined;
  return [frame?.heading, lead, frame?.table, sentence.row, sentence.column, sentence.text]
    .filter(Boolean)
    .join(" ");
};

/**
 * Resolves each sentence's cited Passages and `[cite:…]` tokens using the same quote-centered
 * lookup as the sealed Check button run (#3946, #4213).
 */
export function resolveCitedForTask<P>(
  sentences: readonly AgentCheckSentence[],
  drawnCited: readonly (readonly CitedQuote[])[] | undefined,
  resolver: CitedPassageResolver<P>,
): CitedSentencePassages[] {
  return sentences.map((sentence, at) => {
    const quotes = (drawnCited?.[at] ?? []).flatMap((quote) => {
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
  });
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
  const packed = packOfferPassages(params.entries);
  if (packed.passages.length === 0) return null;
  const { how, commit } = params.givenHow();
  if (!params.resultFits(params.buildCandidate(packed.sentences, packed.passages, how))) {
    return null;
  }
  commit();
  return { sentences: packed.sentences, passages: packed.passages, how };
}

export function createPreparedPreloadDelivery<R>(
  mindId: string,
  task: { title: string; passages?: readonly { documentId: string }[] },
  plainFallback: { task: object; sent: R | undefined } | null,
  passageVersions: ReadonlyMap<string, string | undefined> = new Map(),
  sent?: R,
): PreparedPreloadDelivery<R> {
  return {
    mindId,
    mindTitle: task.title,
    taskJson: JSON.stringify(task),
    plainFallbackJson: plainFallback ? JSON.stringify(plainFallback.task) : null,
    sent,
    plainSent: plainFallback?.sent,
    passageDocIds: [...new Set((task.passages ?? []).map((each) => each.documentId))],
    passageVersions,
    passageCount: task.passages?.length ?? 0,
    delivered: false,
  };
}

/**
 * Revalidates live Document reach and content versions right before prompt delivery and records
 * session disclosure plus activity rows once when Passage text is sent (whether or not the AI
 * later claims the offer). Falls back to the plain no-Passages offer if any offered Document left
 * reach or changed since draw (#4213, #4253). Each delivery says which rules went with it: a
 * second attempt can send the offer a first one fell back from (#4341).
 */
export function resolvePreparedPreloadDelivery<R>(
  prepared: PreparedPreloadDelivery<R>,
  liveReach: ReadonlySet<string>,
  liveVersions: ReadonlyMap<string, string | undefined>,
  callbacks: {
    onSent(sent: R | undefined): void;
    onDisclose(docIds: readonly string[], passageCount: number): void;
  },
  record = true,
): string | null {
  if (prepared.passageDocIds.length === 0) return prepared.taskJson;
  const fresh = prepared.passageDocIds.every(
    (id) =>
      liveReach.has(id) &&
      prepared.passageVersions.has(id) &&
      liveVersions.has(id) &&
      liveVersions.get(id) === prepared.passageVersions.get(id),
  );
  if (!fresh) {
    if (record) callbacks.onSent(prepared.plainSent);
    return prepared.plainFallbackJson;
  }
  if (record) {
    callbacks.onSent(prepared.sent);
    if (!prepared.delivered) {
      prepared.delivered = true;
      callbacks.onDisclose(prepared.passageDocIds, prepared.passageCount);
    }
  }
  return prepared.taskJson;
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
  onPlainFallback: (plainTask: object) => void;
  resultFits: (value: object) => boolean;
}): Promise<{
  sentences: AgentCheckSentence[];
  passages: AgentCheckPassage[];
  how: string;
} | null> {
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
      const given = params.givenHow();
      return {
        how: given.how,
        // The plain offer keeps the rules it was drawn with, before those with Passages replace them.
        commit: () => {
          params.onPlainFallback(params.makeCandidate(params.plainSentences, params.plainHow));
          given.commit();
        },
      };
    },
    buildCandidate: (sentences, passages, candidateHow) =>
      params.makeCandidate(sentences, candidateHow, passages),
    resultFits: params.resultFits,
  });
}
