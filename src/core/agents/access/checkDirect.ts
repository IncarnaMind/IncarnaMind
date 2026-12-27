import type { CheckShare } from "../../answers/checks/judgedOutside";
import type { AccessStage3 } from "./base";
import type { DirectCheck } from "./checkTypes";
import { DIRECT_CHECKS_BEFORE, DIRECT_CHECKS_KEPT } from "./constants";

export function createCheckDirect(base: AccessStage3) {
  const { deps, directKey, grant, heldTasks, t } = base;
  const shareChanged = (kind: "drawn" | "landed" | "given-back") => {
    if (grant?.kind === "check") grant.onShareChanged?.(kind);
  };
  const releaseTask = (mindId: string, task: string, share: CheckShare) => {
    deps.giveBack(task, share);
    if (heldTasks.get(mindId) === task) heldTasks.delete(mindId);
    shareChanged("given-back");
  };
  const nextInOrder = () => {
    deps.checkRuns.order.last += 1;
    return deps.checkRuns.order.last;
  };
  const directCheck = (pairingId: string, mindId: string, start = false): DirectCheck => {
    const { direct } = deps.checkRuns;
    const key = directKey(pairingId, mindId);
    const going = direct.get(key);
    if (going && !start) return going;
    const check: DirectCheck = {
      tasks: new Map(),
      landed: new Map(),
      resultTasks: new Set(),
      ended: false,
      began: nextInOrder(),
      givenAt: new Map(),
      before: going ? [going, ...going.before].slice(0, DIRECT_CHECKS_BEFORE) : [],
    };
    if (going) going.before = [];
    direct.delete(key);
    direct.set(key, check);
    for (const oldest of direct.keys()) {
      if (direct.size <= DIRECT_CHECKS_KEPT) break;
      direct.delete(oldest);
    }
    return check;
  };
  /** Carries `check` on as the AI's check of the Note again, in place of the one it was over. */
  const resumeCheck = (pairingId: string, mindId: string, check: DirectCheck) => {
    const key = directKey(pairingId, mindId);
    const going = deps.checkRuns.direct.get(key);
    if (going && going !== check) {
      check.before = [going, ...going.before.filter((each) => each !== check)].slice(
        0,
        DIRECT_CHECKS_BEFORE,
      );
      going.before = [];
    }
    deps.checkRuns.direct.delete(key);
    deps.checkRuns.direct.set(key, check);
  };
  /**
   * What a plain check going on gave out and holds results for, told to a call that begins a check
   * of every sentence again over it (#3948); `stands` says which landed results still stand. Null
   * when none stands.
   */
  const overLine = (check: DirectCheck, stands: (id: string) => boolean): string | null => {
    const count = [...check.landed.keys()].filter(stands).length;
    const withSentences = [...check.tasks].filter(([, numbers]) => numbers.size > 0);
    const task = withSentences.at(-1)?.[0];
    if (count === 0 || task === undefined) return null;
    const given = new Set(withSentences.flatMap(([, numbers]) => [...numbers.values()])).size;
    if (withSentences.length > 1) {
      return t("agents.check.againOverTasks", {
        count,
        given,
        tasks: withSentences.length,
        task,
      });
    }
    return t(given === 1 ? "agents.check.againOver.one" : "agents.check.againOver.other", {
      count,
      given,
      task,
    });
  };
  return { shareChanged, releaseTask, nextInOrder, directCheck, resumeCheck, overLine };
}
