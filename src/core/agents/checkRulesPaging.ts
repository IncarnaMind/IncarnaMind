import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { type JudgingRules, rulesGivenLine, rulesReminderLine, rulesText } from "./ownCheck";
import { type ResultBound, resultFits } from "./resultBound";

export type RulesWay = "call" | "afterAlone" | "handed";

/**
 * How often a Check session repeats the full judging rules on handed-on (`report_check`) pages
 * (#4232):
 * - `"every"` (default): full rules on every handed-on page whenever they fit (today's behaviour).
 * - `"first"`: full rules on the first page of each session, short heading reminder after.
 * - `{ every: number }` (integer >= 2): full rules on page 1 and again every Nth page after,
 *   short heading reminder in between.
 */
export type CheckRulesCadence = "every" | "first" | { readonly every: number };

export function parseCheckRulesCadence(raw: string): CheckRulesCadence {
  const value = raw.trim().toLowerCase();
  if (value === "every" || value === "every-1" || value === "every:1" || value === "1") {
    return "every";
  }
  if (value === "first") return "first";
  const match = /^(?:every[-:])?(\d+)$/.exec(value);
  if (match?.[1]) {
    const n = Number(match[1]);
    if (Number.isInteger(n) && n >= 2) return { every: n };
  }
  throw new Error(`Invalid check-rules cadence "${raw}": use every, first, or every-<N> (N >= 2)`);
}

export function formatCheckRulesCadence(cadence: CheckRulesCadence): string {
  return typeof cadence === "string" ? cadence : `every-${cadence.every}`;
}

export function reportRulesOutcome<R>(
  mindId: string,
  sent: R | undefined,
  handed: boolean,
  ended: boolean,
): RulesDeliveryOutcome<R> {
  return { mindId, sent, ...(handed && { handed }), ...(ended && { ended }) };
}

/**
 * Parts of a check's rules still to hand out on a connection whose tool-result bound is below
 * `rulesText`'s size (e.g. Antigravity's 10,000-byte limit, #4339), kept by the task of the part
 * handed last: only a call that carries that task gets the next part.
 */
export interface PendingRulesDelivery<R> {
  readonly mindId: string;
  readonly rules: string;
  readonly sent: R;
  readonly parts: readonly string[];
  readonly nextIndex: number;
}

/** Rule-delivery state returned by a check call and committed only after the call succeeds. */
export interface RulesDeliveryOutcome<R> {
  readonly mindId: string;
  readonly sent?: R;
  /** The rules came alone, whole: the next call gets the page they had no room for. */
  readonly alone?: boolean;
  /** `report_check` handed out a next page (advances cadence when full rules were not repeated). */
  readonly handed?: boolean;
  /** A part of the rules, handed under `task`; `from` is the task of the part it follows. */
  readonly part?: {
    readonly task: string;
    readonly from?: string;
    readonly pending?: PendingRulesDelivery<R>;
  };
  /** The Note's Check ended: rules it gave in parts count as given no more. */
  readonly ended?: boolean;
}

export const rulesFitInBound = (rules: string, bound: ResultBound): boolean =>
  resultFits({ how: rules }, bound);

/**
 * Splits `rules` at paragraph boundaries (`\n`) into the fewest consecutive whole parts that each
 * fit `fits(buildPart(part, index, total))`. Joining the returned parts with `"\n"` reproduces
 * `rules` byte for byte.
 */
export function splitRulesAtParagraphs<T extends object>(
  rules: string,
  buildPart: (how: string, part: number, total: number) => T,
  fits: (result: T) => boolean,
): string[] {
  if (fits(buildPart(rules, 1, 1))) return [rules];
  const paragraphs = rules.split("\n");
  const parts: string[] = [];
  let current: string[] = [];
  const partFits = (candidate: string, isFirst: boolean): boolean =>
    isFirst
      ? fits(buildPart(candidate, 1, 99))
      : fits(buildPart(candidate, 98, 99)) && fits(buildPart(candidate, 99, 99));
  for (const paragraph of paragraphs) {
    const candidate = current.length === 0 ? paragraph : `${current.join("\n")}\n${paragraph}`;
    if (current.length > 0 && !partFits(candidate, parts.length === 0)) {
      parts.push(current.join("\n"));
      current = [paragraph];
    } else {
      current.push(paragraph);
    }
  }
  if (current.length > 0) parts.push(current.join("\n"));
  return parts;
}

export function deliverRulesAlone<T extends { task: string }, R>(params: {
  mindId: string;
  rules: string;
  sent: R | undefined;
  singleResult: T;
  /** The task the call carries: the next part follows only the part handed under it. */
  from: string | undefined;
  pending: ReadonlyMap<string, PendingRulesDelivery<R>>;
  fits: (result: T) => boolean;
  buildPart: (how: string, part: number, total: number) => T;
}): { result: T; rules: RulesDeliveryOutcome<R> } {
  const { mindId, rules, sent, from } = params;
  if (params.fits(params.singleResult) || sent === undefined) {
    return { result: params.singleResult, rules: { mindId, sent, alone: true } };
  }
  const existing = from === undefined ? undefined : params.pending.get(from);
  const canReuse =
    existing !== undefined &&
    existing.mindId === mindId &&
    existing.rules === rules &&
    existing.nextIndex < existing.parts.length;
  let parts = canReuse
    ? existing.parts
    : splitRulesAtParagraphs(rules, params.buildPart, params.fits);
  const index = canReuse ? existing.nextIndex : 0;
  let result = params.buildPart(parts[index] ?? rules, index + 1, parts.length);
  if (canReuse && !params.fits(result)) {
    const tail = parts.slice(index).join("\n");
    const prefixParts = parts.slice(0, index);
    const resplitTail = splitRulesAtParagraphs(
      tail,
      (how, part, total) =>
        params.buildPart(how, prefixParts.length + part, prefixParts.length + total),
      params.fits,
    );
    parts = [...prefixParts, ...resplitTail];
    result = params.buildPart(parts[index] ?? tail, index + 1, parts.length);
  }
  const task = result.task;
  const more = index + 1 < parts.length;
  return {
    result,
    rules: {
      mindId,
      ...(!more && { sent }),
      part: {
        task,
        ...(from !== undefined && { from }),
        ...(more && { pending: { mindId, rules, sent, parts, nextIndex: index + 1 } }),
      },
    },
  };
}

export interface CheckRulesTracker {
  howFor(
    mindId: string,
    need: JudgingRules,
    way: RulesWay,
    again?: boolean,
  ): { how: string; sent?: JudgingRules };
  /** Whether this call gets the page the rules came alone before, `task` the one it carries. */
  takeAfterAlone(mindId: string, task: string | undefined): boolean;
  commit(rules: RulesDeliveryOutcome<JudgingRules> | undefined): void;
  deliverAlone<T extends { task: string; how: string; more?: string }>(params: {
    mindId: string;
    rules: string;
    sent: JudgingRules | undefined;
    singleResult: T;
    from: string | undefined;
    call: string;
    prefixes?: readonly (string | undefined)[];
  }): { result: T; rules: RulesDeliveryOutcome<JudgingRules> };
}

/**
 * Per-connection check-rule delivery state. A model is told it has the rules (`RULES_GIVEN`) only
 * on the page a call carrying the last part's task gets, or on a page a report hands on: a model
 * that lost a part, or a chat that never saw them, gets them again from Part 1 (#4339).
 */
export function createCheckRulesTracker(deps: {
  bound: ResultBound;
  fits: (result: object) => boolean;
  withNarrowRules: (rules: string) => string;
  joinLeft: (...parts: readonly (string | undefined)[]) => string | undefined;
  t: (key: MessageKey, params?: MessageParams) => string;
  /** A task of its own for each part: a check's task can stay the same over its calls. */
  newTask: () => string;
  /** Eval-only cadence override for handed-on pages; defaults to `"every"` (today's behaviour). */
  cadence?: CheckRulesCadence;
}): CheckRulesTracker {
  const cadence: CheckRulesCadence = deps.cadence ?? "every";
  const rulesGiven = new Map<string, JudgingRules>();
  const rulesAlone = new Set<string>();
  const pending = new Map<string, PendingRulesDelivery<JudgingRules>>();
  const lastParts = new Map<string, string>();
  const parted = new Set<string>();
  const pagesSinceFull = new Map<string, number>();
  const forget = (mindId: string) => {
    for (const [task, each] of pending) if (each.mindId === mindId) pending.delete(task);
    for (const [task, each] of lastParts) if (each === mindId) lastParts.delete(task);
    if (parted.delete(mindId)) rulesGiven.delete(mindId);
    pagesSinceFull.delete(mindId);
  };
  const repeatsFullOnHanded = (mindId: string): boolean => {
    if (cadence === "every") return true;
    if (cadence === "first") return false;
    return (pagesSinceFull.get(mindId) ?? 0) + 1 >= cadence.every;
  };
  return {
    howFor(mindId, need, way, again = false) {
      const last = rulesGiven.get(mindId);
      const same =
        last !== undefined &&
        last.folderId === need.folderId &&
        (last.given === need.given || (way === "handed" && !need.given && last.given));
      const covers =
        same &&
        (!need.framed || last.framed) &&
        (!need.sheets || last.sheets) &&
        (!need.notRead || last.notRead) &&
        (!need.rows || last.rows);
      const sent =
        same && last
          ? {
              ...need,
              framed: need.framed || last.framed,
              sheets: need.sheets || last.sheets,
              notRead: need.notRead || last.notRead,
              rows: need.rows || last.rows,
            }
          : need;
      const how = deps.withNarrowRules(rulesText(sent));
      // A call asking for the rules gets them: only a page after them, or one a report hands on,
      // points back to them.
      if (
        covers &&
        (way === "afterAlone" || (way === "handed" && !rulesFitInBound(how, deps.bound)))
      ) {
        return { how: rulesGivenLine(again) };
      }
      if (covers && way === "handed" && !repeatsFullOnHanded(mindId)) {
        return { how: rulesReminderLine(sent, again) };
      }
      return {
        how: covers && way === "handed" ? `${deps.t("agents.check.rulesRepeated")}\n${how}` : how,
        sent,
      };
    },
    takeAfterAlone(mindId, task) {
      if (task !== undefined && lastParts.get(task) === mindId) {
        lastParts.delete(task);
        return true;
      }
      return rulesAlone.delete(mindId);
    },
    commit(rules) {
      if (!rules) return;
      const { mindId, part } = rules;
      if (rules.ended) forget(mindId);
      if (part?.from !== undefined) pending.delete(part.from);
      if (part?.pending) {
        pending.set(part.task, part.pending);
        return;
      }
      if (part) {
        lastParts.set(part.task, mindId);
        parted.add(mindId);
      } else if (rules.alone) {
        rulesAlone.add(mindId);
      }
      if (rules.sent) {
        rulesGiven.set(mindId, rules.sent);
        pagesSinceFull.set(mindId, 0);
      } else if (rules.handed && !rules.ended) {
        pagesSinceFull.set(mindId, (pagesSinceFull.get(mindId) ?? 0) + 1);
      }
    },
    deliverAlone: ({ mindId, rules, sent, singleResult, from, call, prefixes }) => {
      const task = deps.newTask();
      return deliverRulesAlone({
        mindId,
        rules,
        sent,
        singleResult,
        from,
        pending,
        fits: deps.fits,
        buildPart: (partHow, part, total) => ({
          ...singleResult,
          task,
          how: partHow,
          more:
            deps.joinLeft(
              ...(part === 1 ? (prefixes ?? []) : []),
              deps.t(part < total ? "agents.check.rulesPart" : "agents.check.rulesPartLast", {
                part,
                total,
                call,
              }),
            ) ?? "",
        }),
      });
    },
  };
}
