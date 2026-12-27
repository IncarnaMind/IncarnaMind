import type { CheckShare } from "./checkShare";
import { forgetAsked } from "./referenceQuestions";

/**
 * Gives back every sentence a task holds with no result yet, as when every run has ended: true when
 * any is left to draw. Sentences already refused repeatedly stay out so recovery never loops (#3961).
 */
export function releaseUnlanded(share: CheckShare, onlyTasks?: ReadonlySet<string>): boolean {
  for (const [line, task] of share.held) {
    if (onlyTasks && !onlyTasks.has(task)) continue;
    if (share.landed.has(line) || share.refused.has(line)) continue;
    share.held.delete(line);
    share.left += 1;
    forgetAsked(share.references, task);
    const entry = share.tasks.get(task);
    if (entry) entry.givenBack = true;
  }
  return share.left > 0;
}
