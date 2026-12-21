import type { OwnAiProgress } from "../../src/core/adapters";
import { CONVERSATION_CHECK_RULES_FILE } from "../../src/core/agents/conversationFilesFormat";

const RULE_PART = /Part \d+ of \d+ of the rules|规则（第 \d+\/\d+ 部分/;

interface ProgressTarget {
  progress?: (step: OwnAiProgress) => void;
}

/**
 * When a `check_mind_yourself` result points the AI at `check-rules.txt` (#4875), emits the
 * completed file-read step matching how Antigravity reports reading the file, and returns the
 * filename; returns undefined when `how` does not point to the rules file.
 */
export function readRulesFileIfPrompted(
  how: string | undefined,
  target: ProgressTarget | undefined,
  id = "read-check-rules",
): string | undefined {
  if (!how?.includes(CONVERSATION_CHECK_RULES_FILE)) return undefined;
  target?.progress?.({
    kind: "own",
    id,
    action: { kind: "read", value: CONVERSATION_CHECK_RULES_FILE, inFolder: true },
    state: "done",
  });
  return CONVERSATION_CHECK_RULES_FILE;
}

/**
 * Draws a check page the way a model follows `check_mind_yourself`: on a program whose result
 * bound is below the check's rules (Antigravity, #4339, #4875), either the rules stand in
 * `check-rules.txt` beside the first sentences (emitted as a completed read step when `target` is
 * passed) or, with no conversation folder, the rules come first in parts with no sentence, each
 * telling it to call again with its task.
 */
export async function drawPastRuleParts<
  T extends { task?: string; sentences?: readonly unknown[]; how?: string; more?: string },
>(
  draw: (task: string | undefined) => Promise<T>,
  target?: ProgressTarget,
): Promise<{ page: T; ruleParts: string[]; rulesFile?: string }> {
  const ruleParts: string[] = [];
  let task: string | undefined;
  for (;;) {
    const page = await draw(task);
    if ((page.sentences?.length ?? 0) > 0 || !RULE_PART.test(page.more ?? "")) {
      const rulesFile = readRulesFileIfPrompted(page.how, target);
      return { page, ruleParts, ...(rulesFile && { rulesFile }) };
    }
    ruleParts.push(page.how ?? "");
    task = page.task;
    if (ruleParts.length > 8) throw new Error("check_mind_yourself gave rule parts with no end.");
  }
}
