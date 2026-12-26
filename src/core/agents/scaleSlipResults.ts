import type { MessageKey } from "../../shared/i18n";
import type { JudgedSentence } from "../answers/checks/judgedOutside";
import { tableScalesOf } from "../answers/checks/scaleSlipContext";
import { scaleSlipOf } from "../answers/checks/scaleSlips";
import type { Citation } from "../api";
import { askedAgain, wordsOfLine } from "./askedAgain";

const inFull = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 6 });

/** How often "supported" is sent back where it can't be right, before the sentence ends Not checked. */
const MOST_SENT_BACK = 2;
const sentBack = new WeakMap<object, Map<string, number>>();

/** How often `line` was sent back in `check` before now, this time counted for the next. */
function timesBefore(check: object, line: string): number {
  const lines = sentBack.get(check) ?? new Map<string, number>();
  const before = lines.get(line) ?? 0;
  sentBack.set(check, lines.set(line, before + 1));
  return before;
}

type Reported = Pick<
  JudgedSentence,
  "n" | "verdict" | "evidence" | "worked" | "explanation" | "otherAmount" | "otherwise"
>;

/**
 * The results to land: all but a "supported" whose amount is its foreign quote's but for its zeros
 * (`scaleSlipOf`). It is asked for again once; where neither amount can take a scale from
 * elsewhere, "supported" never lands on that quote (#5125).
 */
export function withoutScaleSlips<R extends Reported>({
  check,
  results,
  lineOf,
  aroundOf,
  contextOf,
  held,
  t,
}: {
  check: object | undefined;
  results: readonly R[];
  lineOf: (n: number) => string | undefined;
  /** The text of the Passage a Citation is from. */
  aroundOf: (citation: Citation) => string | undefined;
  contextOf: (n: number) => string | undefined;
  held: (n: number, problem: string) => void;
  t: (key: MessageKey, params?: Record<string, string>) => string;
}): R[] {
  const seen = new Set<number>();
  return results.flatMap((each) => {
    const { n, verdict, evidence, worked, explanation } = each;
    if (each.otherwise?.some((citation) => evidence.includes(citation))) return [each];
    const line = verdict === "supported" && !worked ? lineOf(n) : undefined;
    if (line === undefined) return [each];
    const quotes = evidence.map((cited) => ({ quote: cited.quote, around: () => aroundOf(cited) }));
    const slip = scaleSlipOf(wordsOfLine(line), quotes, explanation, tableScalesOf(contextOf(n)));
    if (!slip) return [each];
    if (seen.has(n)) return [];
    seen.add(n);
    // Without its check nothing tells how often it was asked, and only what can't be is sent back.
    const first = check !== undefined && askedAgain.first(check, line);
    if (!slip.settled && !first) return [each];
    const before = check && slip.settled ? timesBefore(check, line) : 0;
    if (before >= MOST_SENT_BACK) return [{ ...each, otherAmount: true }];
    const { said, stated } = slip;
    const values = { saidValue: inFull(slip.saidValue), statedValue: inFull(slip.statedValue) };
    const problem = before > 0 ? "agents.check.scaleSlip.stays" : "agents.check.scaleSlip.again";
    held(n, t(problem, { said, stated, ...values }));
    return [];
  });
}
