import type { CheckShare } from "../answers/checks/judgedOutside";
import {
  answered,
  deferEmpty,
  numberedAsks,
  type OfferedEntry,
  type ReferenceAsk,
  type ReferenceAsked,
  type ReferenceQuestions,
} from "../answers/checks/referenceEntries";
import { forgetAsked, type ReferenceQuestionsApi } from "../answers/checks/referenceQuestions";
import { fitWhile, type ResultBound, resultSize } from "./resultBound";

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

/** A direct check, and the checks of the same Note by the same AI before it. */
interface DirectChecked {
  references?: ReferenceQuestions;
  before: readonly DirectChecked[];
  began: number;
  givenAt: ReadonlyMap<string, number>;
  landed: { has(line: string): boolean };
}

/**
 * The reference questions of direct checks, each kept on its `DirectCheck` (#4244). `say`: the
 * line that tells the model what to give; `checks`: the direct check going on by its key, which
 * ends with the Note's id.
 */
export function directLookups(
  questions: Partial<ReferenceQuestionsApi>,
  checks: ReadonlyMap<string, DirectChecked>,
  say: () => string,
) {
  /** A page with the Blocks it asks about. */
  const withAsked = <P extends { how: string }>(page: P, asked: ReferenceAsked[] | undefined): P =>
    asked ? { ...page, references: asked, how: `${page.how}\n${say()}` } : page;
  return {
    /** The line that tells the model what to give, on a page that asks about the list. */
    ask: (part: { references?: unknown }) => (part.references ? `\n${say()}` : ""),

    withAsked,

    /** Forgets unanswered tasks on `check` before a fresh `check_mind_yourself` call. */
    forgetUnanswered(check: DirectChecked): void {
      if (!check.references) return;
      for (const task of [...check.references.byTask.keys()]) {
        forgetAsked(check.references, task);
      }
    },

    /** Forgets what `task`'s page asked on a refused direct report, so the retry asks again. */
    forget(check: DirectChecked, task: string): void {
      forgetAsked(check.references, task);
    },

    /**
     * Fits the offered reference-list entries beside a direct page's sentences within `bound`
     * (#4244). When every offered entry fits beside `shownCount` sentences, no sentence is held
     * back. When entries remain unasked and more than one sentence fits, sentences take up to half
     * the page's room (and keep at least one sentence for a later page) so every entry can be asked
     * without leaving any sentence stranded.
     */
    fitDirect<P extends { how: string }>(options: {
      check: DirectChecked;
      offer: readonly OfferedEntry[] | undefined;
      sheets: readonly unknown[] | undefined;
      shownCount: number;
      pageOf: (count: number) => P;
      handedOn: (page: P) => object;
      fitWhile: <R extends object>(
        total: number,
        build: (count: number) => R,
      ) => {
        result: R;
        count: number;
      };
      fitWhileBound: <R extends object>(
        total: number,
        build: (count: number) => R,
        limit: ResultBound,
      ) => { result: R; count: number };
      bound: ResultBound;
    }): { count: number; claim: (task: string) => ReferenceAsked[] | undefined } {
      const { check, offer, sheets, shownCount, pageOf, handedOn, fitWhileBound, bound } = options;
      if ((sheets && sheets.length > 0) || !offer || offer.length === 0) {
        return { count: shownCount, claim: () => undefined };
      }
      const plain = (count: number) =>
        count > 0
          ? numberedAsks(offer.slice(0, count)).map(({ b, text }) => ({ b, text }))
          : undefined;
      const fitFor = (sentences: number) => {
        const base = pageOf(sentences);
        return options.fitWhile(offer.length, (c) => handedOn(withAsked(base, plain(c)))).count;
      };
      let count = shownCount;
      let askedCount = fitFor(count);
      if (askedCount < offer.length && count > 1) {
        const used = resultSize(handedOn(pageOf(0)), bound);
        const room = {
          tokens: Math.max(0, bound.tokens - used.tokens),
          bytes: Math.max(0, bound.bytes - used.bytes),
        };
        const half: ResultBound = {
          tokens: bound.tokens - Math.ceil(room.tokens / 2),
          bytes: bound.bytes - Math.ceil(room.bytes / 2),
        };
        const reduced = Math.max(
          1,
          fitWhileBound(count - 1, (c) => handedOn(pageOf(c)), half).count,
        );
        if (reduced < count) {
          count = reduced;
          askedCount = fitFor(count);
        }
      }
      return {
        count,
        claim(task: string): ReferenceAsked[] | undefined {
          if (askedCount === 0) return undefined;
          check.references ??= { asked: new Set(), byTask: new Map() };
          const taken = numberedAsks(offer.slice(0, askedCount));
          check.references.byTask.set(task, taken);
          for (const each of taken) check.references.asked.add(each.blockId);
          return taken.map(({ b, text }) => ({ b, text }));
        },
      };
    },

    /**
     * Keeps a report's answer about what its task asked: by `share` when a share holds the check,
     * else once, for the direct check that gave the task out, by its `key`, but for the Blocks a
     * check of the Note begun since, by any AI, asked about or judged. Returns true when a direct
     * check left reference-list lines out of its sentence check now.
     */
    answer(
      share: CheckShare | undefined,
      key: string,
      mindId: string,
      task: string,
      answer: unknown,
    ): boolean {
      if (share) {
        questions.answerReferences?.(mindId, share, task, answer);
        return false;
      }
      const going = checks.get(key);
      const kept = going ? [going, ...going.before] : [];
      const holder = kept.find((check) => check.references?.byTask.has(task));
      const asks = holder?.references?.byTask.get(task);
      if (!holder || !asks) return false;
      if (deferEmpty(holder.references, task, answer)) {
        forgetAsked(holder.references, task);
        return false;
      }
      holder.references?.byTask.delete(task);
      const since = [...checks]
        .filter(([each]) => each.endsWith(mindId))
        .flatMap(([, check]) => [check, ...check.before])
        .filter((check) => check.began > (holder.givenAt.get(task) ?? 0));
      const settledSince = ({ blockId, lines }: ReferenceAsk) =>
        since.some(
          (check) =>
            check.references?.asked.has(blockId) || lines.some((line) => check.landed.has(line)),
        );
      const open = asks.filter((each) => !settledSince(each));
      const named = answered(asks, answer)
        ? answer.filter((b) => open.some((each) => each.b === b))
        : answer;
      return (open.length > 0 && questions.answerDirect?.(mindId, open, named)) || false;
    },
  };
}
