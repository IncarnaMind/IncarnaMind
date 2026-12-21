const RULE_PART = /Part \d+ of \d+ of the rules|规则（第 \d+\/\d+ 部分/;

/**
 * Draws a check page the way a model follows `check_mind_yourself`: on a program whose result
 * bound is below the check's rules (Antigravity, #4339), the rules come first in parts with no
 * sentence, each telling it to call again with its task. `draw` gets the task to carry, none on
 * the first call. Returns the first page that is not a part, and the parts' rules in order.
 */
export async function drawPastRuleParts<
  T extends { task?: string; sentences?: readonly unknown[]; how?: string; more?: string },
>(draw: (task: string | undefined) => Promise<T>): Promise<{ page: T; ruleParts: string[] }> {
  const ruleParts: string[] = [];
  let task: string | undefined;
  for (;;) {
    const page = await draw(task);
    if ((page.sentences?.length ?? 0) > 0 || !RULE_PART.test(page.more ?? "")) {
      return { page, ruleParts };
    }
    ruleParts.push(page.how ?? "");
    task = page.task;
    if (ruleParts.length > 8) throw new Error("check_mind_yourself gave rule parts with no end.");
  }
}
