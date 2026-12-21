import type { CheckShare } from "../answers/checks/judgedOutside";
import {
  numberedAsks,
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
  const asking = (count: number) =>
    count > 0
      ? numberedAsks(offered.slice(0, count)).map(({ b, text }) => ({ b, text }))
      : undefined;
  const { count } = fitWhile(offered.length, (count) => pageWith(asking(count)), within);
  if (count === 0) return undefined;
  const asked = claim(share, task, offered.slice(0, count));
  return asked.length > 0 ? asked : undefined;
}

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
      const asks = questions.lookupAsks(mind.id, lookup.asked);
      const plain = (count: number) =>
        count > 0 ? asks.slice(0, count).map(({ b, text }) => ({ b, text })) : undefined;
      const { count } = fitting(asks.length, (each) => handOn(withAsked(page, plain(each))));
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
