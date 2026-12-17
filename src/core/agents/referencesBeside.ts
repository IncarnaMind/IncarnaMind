import type { CheckShare } from "../answers/checks/judgedOutside";
import {
  askedOf,
  numberedAsks,
  type OfferedBlock,
  type OfferedEntry,
  type ReferenceAsk,
  type ReferenceAsked,
} from "../answers/checks/referenceEntries";
import type { ReferenceQuestionsApi } from "../answers/checks/referenceQuestions";
import { fitWhile, type ResultBound } from "./resultBound";

/**
 * The reference-list entries a page that goes out asks about (#4244): whole entries, in order,
 * in what its sentences leave of `within`, so the question never costs a sentence its page; the
 * rest wait for a later page, and none is asked when none fits. `claim` holds them for `task`.
 */
export function referencesBeside(
  claim: ReferenceQuestionsApi["claimReferences"] | undefined,
  share: CheckShare,
  task: string,
  offered: readonly OfferedEntry[] | undefined,
  pageWith: (references: ReferenceAsked[] | undefined) => object,
  within: ResultBound,
): ReferenceAsked[] | undefined {
  if (!offered || offered.length === 0 || !claim) return undefined;
  const fitting = (entries: readonly OfferedEntry[]) =>
    fitWhile(
      entries.length,
      (count) =>
        pageWith(count > 0 ? numberedAsks(entries.slice(0, count)).flatMap(askedOf) : undefined),
      within,
    ).count;
  let entries = offered;
  let count = fitting(entries);
  // A Block asked about for the lookup alone whose entries don't fit shown one by one is asked
  // about whole, shortened as any Block: none of its words is left out of the Check by it.
  while (
    count < entries.length &&
    entries[count]?.some(({ pieces, lines }) => pieces && lines.length === 0)
  ) {
    const whole = entries.map((entry, at) => (at === count ? entry.map(asOneBlock) : entry));
    const more = fitting(whole);
    if (more <= count) break;
    entries = whole;
    count = more;
  }
  if (count === 0) return undefined;
  const asked = claim(share, task, entries.slice(0, count));
  return asked.length > 0 ? asked : undefined;
}

const asOneBlock = ({ pieces: _, ...block }: OfferedBlock): OfferedBlock => block;

/** `asks` numbered again, the one at `at` asked about whole. */
const askedWholeAt = (asks: readonly ReferenceAsk[], at: number): ReferenceAsk[] =>
  numberedAsks(
    asks.map(({ b: _, shown: __, ...block }, index) => [index === at ? asOneBlock(block) : block]),
  );

/** What a direct check's pages asked about, and each task's asks, for its report's answer. */
interface DirectLookup {
  asked: Set<string>;
  byTask: Map<string, ReferenceAsk[]>;
}

/** A direct check, and the checks of the same Note by the same AI before it. */
interface DirectChecked {
  before: readonly object[];
}

/**
 * The reference questions of direct checks, each kept with its check. `say`: the line that tells
 * the model what to give; `checks`: the direct check going on by its key.
 */
export function directLookups(
  questions: Partial<ReferenceQuestionsApi>,
  checks: { get(key: string): DirectChecked | undefined },
  say: () => string,
) {
  const lookups = new WeakMap<object, DirectLookup>();
  /** A page with the Blocks it asks about. */
  const withAsked = <P extends { how: string }>(page: P, asked: ReferenceAsked[] | undefined): P =>
    asked ? { ...page, references: asked, how: `${page.how}\n${say()}` } : page;
  return {
    /** The line that tells the model what to give, on a page that asks about the list. */
    ask: (part: { references?: unknown }) => (part.references ? `\n${say()}` : ""),

    withAsked,

    /**
     * The Blocks a page of `task` asks about, as many as `fitting` finds room for beside its sentences
     * on `page` as `handOn` hands it on, held for its report; none beside a workbook's `sheets`.
     */
    beside<P extends { how: string }>(
      check: object,
      mind: { id: string },
      task: string,
      sheets: readonly unknown[] | undefined,
      fitting: (total: number, build: (count: number) => object) => { count: number },
      page: P,
      handOn: (page: P) => object,
    ): ReferenceAsked[] | undefined {
      if ((sheets && sheets.length > 0) || !questions.lookupAsks) return undefined;
      const lookup = lookups.get(check) ?? { asked: new Set(), byTask: new Map() };
      lookups.set(check, lookup);
      let asks = questions.lookupAsks(mind.id, lookup.asked);
      const plain = (count: number) =>
        count > 0 ? asks.slice(0, count).flatMap(askedOf) : undefined;
      const roomFor = () =>
        fitting(asks.length, (each) => handOn(withAsked(page, plain(each)))).count;
      let count = roomFor();
      // Every ask here is for the lookup alone, so, as in `referencesBeside`, a Block whose entries
      // don't fit shown one by one is asked about whole.
      while (count < asks.length && asks[count]?.shown) {
        const before = asks;
        asks = askedWholeAt(asks, count);
        const more = roomFor();
        if (more <= count) {
          asks = before;
          break;
        }
        count = more;
      }
      if (count === 0) return undefined;
      const taken = asks.slice(0, count);
      lookup.byTask.set(task, taken);
      for (const each of taken) lookup.asked.add(each.blockId);
      return plain(count);
    },

    /**
     * Keeps a report's answer about what its task asked: by `share` when a share holds the check,
     * else once, for the direct check that gave the task out, by its `key`.
     */
    answer(
      share: CheckShare | undefined,
      key: string,
      mindId: string,
      task: string,
      answer: unknown,
    ): void {
      if (share) {
        questions.answerReferences?.(mindId, share, task, answer);
        return;
      }
      const going = checks.get(key);
      for (const check of going ? [going, ...going.before] : []) {
        const asks = lookups.get(check)?.byTask.get(task);
        if (!asks) continue;
        lookups.get(check)?.byTask.delete(task);
        questions.answerLookup?.(mindId, asks, answer);
        return;
      }
    },
  };
}
