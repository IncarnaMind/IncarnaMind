import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { type JudgingRules, RULES_GIVEN, rulesText } from "./ownCheck";
import { type ResultBound, resultFits } from "./resultBound";

export type RulesWay = "call" | "afterAlone" | "handed";

/**
 * In-progress multi-part delivery of judging rules on a connection whose tool-result bound is
 * below `rulesText`'s size (e.g. Antigravity's 10,000-byte limit, #4339).
 */
export interface PendingRulesDelivery<R> {
  readonly rules: string;
  readonly sent: R;
  readonly parts: readonly string[];
  readonly nextIndex: number;
}

/** Rule-delivery state returned by a check call and committed only after the call succeeds. */
export interface RulesDeliveryOutcome<R> {
  readonly mindId: string;
  readonly sent?: R;
  readonly alone?: boolean;
  readonly pending?: PendingRulesDelivery<R>;
  readonly clearPending?: boolean;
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

export function deliverRulesAlone<T extends object, R>(params: {
  mindId: string;
  rules: string;
  sent: R | undefined;
  singleResult: T;
  pending: ReadonlyMap<string, PendingRulesDelivery<R>>;
  fits: (result: T) => boolean;
  buildPart: (how: string, part: number, total: number) => T;
}): { result: T; rules: RulesDeliveryOutcome<R> } {
  if (params.fits(params.singleResult) || params.sent === undefined) {
    return {
      result: params.singleResult,
      rules: { mindId: params.mindId, sent: params.sent, alone: true, clearPending: true },
    };
  }
  const existing = params.pending.get(params.mindId);
  const canReuse =
    existing !== undefined &&
    existing.rules === params.rules &&
    existing.nextIndex < existing.parts.length;
  let parts = canReuse
    ? existing.parts
    : splitRulesAtParagraphs(params.rules, params.buildPart, params.fits);
  const index = canReuse ? existing.nextIndex : 0;
  let result = params.buildPart(parts[index] ?? params.rules, index + 1, parts.length);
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
  if (index + 1 < parts.length) {
    return {
      result,
      rules: {
        mindId: params.mindId,
        pending: { rules: params.rules, sent: params.sent, parts, nextIndex: index + 1 },
      },
    };
  }
  return {
    result,
    rules: { mindId: params.mindId, sent: params.sent, alone: true, clearPending: true },
  };
}

export const commitRulesState = <R>(
  rules: RulesDeliveryOutcome<R> | undefined,
  rulesGiven: Map<string, R>,
  rulesAlone: Set<string>,
  rulesPending?: Map<string, PendingRulesDelivery<R>>,
): void => {
  if (!rules) return;
  if (rules.pending) {
    rulesPending?.set(rules.mindId, rules.pending);
    return;
  }
  if (rules.clearPending || rules.sent) rulesPending?.delete(rules.mindId);
  if (rules.sent) rulesGiven.set(rules.mindId, rules.sent);
  if (rules.alone) rulesAlone.add(rules.mindId);
};

export interface CheckRulesTracker {
  howFor(
    mindId: string,
    need: JudgingRules,
    way: RulesWay,
    effectiveBound?: ResultBound,
  ): { how: string; sent?: JudgingRules };
  takeAfterAlone(mindId: string): boolean;
  commit(rules: RulesDeliveryOutcome<JudgingRules> | undefined): void;
  deliverAlone<T extends { how: string; more?: string }>(params: {
    mindId: string;
    rules: string;
    sent: JudgingRules | undefined;
    singleResult: T;
    call: string;
    prefixes?: readonly (string | undefined)[];
  }): { result: T; rules: RulesDeliveryOutcome<JudgingRules> };
}

/** Per-connection check-rule delivery state (given, rules-alone flag, and multi-part queue). */
export function createCheckRulesTracker(deps: {
  bound: ResultBound;
  fits: (result: object) => boolean;
  withNarrowRules: (rules: string) => string;
  joinLeft: (...parts: readonly (string | undefined)[]) => string | undefined;
  t: (key: MessageKey, params?: MessageParams) => string;
}): CheckRulesTracker {
  const rulesGiven = new Map<string, JudgingRules>();
  const rulesAlone = new Set<string>();
  const rulesPending = new Map<string, PendingRulesDelivery<JudgingRules>>();
  return {
    howFor(mindId, need, way, effectiveBound = deps.bound) {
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
      if (covers && (way === "afterAlone" || !rulesFitInBound(how, effectiveBound))) {
        return { how: RULES_GIVEN };
      }
      return {
        how: covers && way === "handed" ? `${deps.t("agents.check.rulesRepeated")}\n${how}` : how,
        sent,
      };
    },
    takeAfterAlone: (mindId) => rulesAlone.delete(mindId),
    commit: (rules) => commitRulesState(rules, rulesGiven, rulesAlone, rulesPending),
    deliverAlone: ({ mindId, rules, sent, singleResult, call, prefixes }) =>
      deliverRulesAlone({
        mindId,
        rules,
        sent,
        singleResult,
        pending: rulesPending,
        fits: deps.fits,
        buildPart: (partHow, part, total) => ({
          ...singleResult,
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
      }),
  };
}
