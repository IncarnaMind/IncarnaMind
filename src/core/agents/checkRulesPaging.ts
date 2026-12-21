import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import {
  type ConversationCheckRulesState,
  checkRulesCallbacks,
  judgingRulesCover,
  type RulesFileChoice,
  resolveRulesFileHow,
} from "./checkRulesFile";
import { type JudgingRules, RULES_GIVEN, rulesText } from "./ownCheck";
import { type ResultBound, resultFits } from "./resultBound";

export { checkRulesCallbacks, type RulesFileChoice };

export type RulesWay = "call" | "afterAlone" | "handed";

/** How long an abandoned rules-part or rules-alone task entry stays live before expiring (#4339). */
export const RULES_TASK_TTL_MS = 30 * 60 * 1_000;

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
  /** The rules came alone, whole: the next call carrying `task` gets the page they had no room for. */
  readonly alone?: { readonly task: string; readonly call: string };
  /** A part of the rules, handed under `task`; `from` is the task of the part it follows. */
  readonly part?: {
    readonly task: string;
    readonly call: string;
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
  call: string;
  pending: ReadonlyMap<string, PendingRulesDelivery<R>>;
  fits: (result: T) => boolean;
  buildPart: (how: string, part: number, total: number) => T;
}): { result: T; rules: RulesDeliveryOutcome<R> } {
  const { mindId, rules, sent, from, call } = params;
  if (params.fits(params.singleResult) || sent === undefined) {
    return {
      result: params.singleResult,
      rules: { mindId, sent, alone: { task: params.singleResult.task, call } },
    };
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
        call,
        ...(from !== undefined && { from }),
        ...(more && { pending: { mindId, rules, sent, parts, nextIndex: index + 1 } }),
      },
    },
  };
}

export interface CheckRulesTracker {
  howFor(mindId: string, need: JudgingRules, way: RulesWay): { how: string; sent?: JudgingRules };
  howForFile(
    mindId: string,
    need: JudgingRules,
    way: RulesWay,
    useFile: boolean,
  ): Promise<{ how: string; sent?: JudgingRules; rulesFile?: RulesFileChoice }>;
  hasPendingPart(task: string | undefined): boolean;
  markGiven(mindId: string, sent: JudgingRules): void;
  givenPassages(mindId: string): boolean;
  /** Whether this call gets the page the rules came alone before, `task` the one it carries. */
  takeAfterAlone(mindId: string, task: string | undefined): boolean;
  /** The call to make instead of `report_check` when `task` only gave rules, no sentences (#4339). */
  rulesOnlyCall(task: string): string | undefined;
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
  /** Conversation runs with Documents mirrored in `library/` (#4392). */
  conversationFiles?: boolean;
  /** Resolves the mirrored subfolder name currently active for this conversation (#4392). */
  libraryDir?: () => string | null;
  /** Writes `check-rules.txt` beside `library/` when inline rules exceed `bound` (#4875). */
  writeCheckRules?: (text: string, version: string) => Promise<string | null>;
  /** Live per-conversation check-rules file read/delivery state (#4875). */
  checkRules?: ConversationCheckRulesState;
}): CheckRulesTracker {
  const rulesGiven = new Map<string, JudgingRules>();
  const pending = new Map<string, PendingRulesDelivery<JudgingRules> & { readonly at: number }>();
  const afterAlone = new Map<string, { readonly mindId: string; readonly at: number }>();
  const rulesOnly = new Map<string, { readonly call: string; readonly at: number }>();
  const parted = new Set<string>();
  const narrowSuffix = () => deps.withNarrowRules("");
  const prune = (now = Date.now()) => {
    const cutoff = now - RULES_TASK_TTL_MS;
    for (const [task, each] of pending) if (each.at <= cutoff) pending.delete(task);
    for (const [task, each] of afterAlone) if (each.at <= cutoff) afterAlone.delete(task);
    for (const [task, each] of rulesOnly) if (each.at <= cutoff) rulesOnly.delete(task);
  };
  const forget = (mindId: string) => {
    for (const [task, each] of pending) if (each.mindId === mindId) pending.delete(task);
    for (const [task, each] of afterAlone) if (each.mindId === mindId) afterAlone.delete(task);
    if (parted.delete(mindId)) rulesGiven.delete(mindId);
  };
  const resolveHow = (mindId: string, rawNeed: JudgingRules, way: RulesWay) => {
    const activeDir = deps.conversationFiles ? (deps.libraryDir?.() ?? undefined) : undefined;
    const need: JudgingRules = deps.conversationFiles
      ? { ...rawNeed, conversationFiles: true, ...(activeDir && { libraryDir: activeDir }) }
      : rawNeed;
    const last = rulesGiven.get(mindId);
    const same =
      last !== undefined &&
      last.folderId === need.folderId &&
      Boolean(last.conversationFiles) === Boolean(need.conversationFiles) &&
      last.libraryDir === need.libraryDir &&
      (last.given === need.given || (way === "handed" && !need.given && last.given));
    const covers = judgingRulesCover(last, need, way === "handed");
    const textRules =
      same && last
        ? {
            ...need,
            framed: need.framed || last.framed,
            sheets: need.sheets || last.sheets,
            notRead: need.notRead || last.notRead,
            rows: need.rows || last.rows,
          }
        : need;
    // A handed plain fallback keeps the Note's delivered `given` state so later pages still try
    // Passages when they fit (#4036), while printing plain rules for this page.
    const sent = same && last ? { ...textRules, given: need.given || last.given } : textRules;
    const how = deps.withNarrowRules(rulesText(textRules));
    if (
      covers &&
      (way === "afterAlone" || (way === "handed" && !rulesFitInBound(how, deps.bound)))
    ) {
      return { how: RULES_GIVEN };
    }
    return {
      how: covers && way === "handed" ? `${deps.t("agents.check.rulesRepeated")}\n${how}` : how,
      sent,
      need,
    };
  };
  return {
    howFor(mindId, rawNeed, way) {
      const resolved = resolveHow(mindId, rawNeed, way);
      return resolved.sent !== undefined
        ? { how: resolved.how, sent: resolved.sent }
        : { how: resolved.how };
    },
    howForFile(mindId, rawNeed, way, useFile) {
      return resolveRulesFileHow({
        resolved: resolveHow(mindId, rawNeed, way),
        useFile,
        bound: deps.bound,
        narrowSuffix: narrowSuffix(),
        checkRules: deps.checkRules,
        writeCheckRules: deps.writeCheckRules,
        markGiven: (covered) => {
          rulesGiven.set(mindId, covered);
          parted.add(mindId);
        },
        t: deps.t,
      });
    },
    hasPendingPart(task) {
      prune();
      return task !== undefined && pending.has(task);
    },
    markGiven(mindId, sent) {
      rulesGiven.set(mindId, sent);
      parted.add(mindId);
    },
    givenPassages: (mindId) => rulesGiven.get(mindId)?.given === true,
    takeAfterAlone(mindId, task) {
      prune();
      if (task === undefined || afterAlone.get(task)?.mindId !== mindId) return false;
      afterAlone.delete(task);
      return true;
    },
    rulesOnlyCall(task) {
      prune();
      return rulesOnly.get(task)?.call;
    },
    commit(rules) {
      if (!rules) return;
      const now = Date.now();
      prune(now);
      const { mindId, part, alone } = rules;
      if (rules.ended) forget(mindId);
      if (part?.from !== undefined && pending.get(part.from)?.mindId === mindId) {
        pending.delete(part.from);
      }
      const step = part ?? alone;
      if (step) rulesOnly.set(step.task, { call: step.call, at: now });
      if (part?.pending) {
        pending.set(part.task, { ...part.pending, at: now });
        return;
      }
      if (step) afterAlone.set(step.task, { mindId, at: now });
      if (part) parted.add(mindId);
      if (rules.sent) {
        rulesGiven.set(mindId, rules.sent);
        deps.checkRules?.markDelivered(rules.sent, narrowSuffix());
      }
    },
    deliverAlone: ({ mindId, rules, sent, singleResult, from, call, prefixes }) => {
      prune();
      const task = deps.newTask();
      return deliverRulesAlone({
        mindId,
        rules,
        sent,
        singleResult: { ...singleResult, task },
        from,
        call,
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
