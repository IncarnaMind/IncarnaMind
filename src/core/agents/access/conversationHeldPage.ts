import type { CheckShare } from "../../answers/checks/judgedOutside";
import type { SingleSentenceCheckScope } from "../askedChecks";
import { RULES_GIVEN } from "../ownCheck";
import type { AgentCheckTask, AgentReported } from "./checkTypes";

export interface HeldConversationPage {
  readonly share: CheckShare;
  readonly task: string;
  readonly result: AgentCheckTask;
  readonly sheetsKey?: string;
  readonly onlyNarrow?: SingleSentenceCheckScope;
}

/**
 * Per-connection state for one-page-at-a-time Note-conversation checks and `only` narrowed draws
 * (#4036).
 */
export function createConversationHeldPages() {
  const heldPages = new Map<string, HeldConversationPage>();
  const onlyScopes = new Map<string, SingleSentenceCheckScope>();
  const onlyByRulesTask = new Map<string, readonly string[]>();

  return {
    get: (mindId: string) => heldPages.get(mindId),
    set: (mindId: string, page: HeldConversationPage) => {
      heldPages.set(mindId, page);
    },
    delete: (mindId: string) => {
      heldPages.delete(mindId);
    },
    setOnlyScope: (task: string, narrow: SingleSentenceCheckScope) => {
      onlyScopes.set(task, narrow);
    },
    onlyScopeOf: (task: string) => onlyScopes.get(task),
    rememberRulesOnly: (task: string, queries: readonly string[]) => {
      onlyByRulesTask.set(task, queries);
    },
    peekRulesOnly: (task: string | undefined): readonly string[] | undefined =>
      task === undefined ? undefined : onlyByRulesTask.get(task),
    deleteRulesOnly: (task: string | undefined) => {
      if (task !== undefined) onlyByRulesTask.delete(task);
    },
    /** Whether `held` is still the active, unreported page on `share` for `mindId`. */
    isActive: (
      held: HeldConversationPage | undefined,
      share: CheckShare,
      heldTaskId: string | undefined,
    ): held is HeldConversationPage => {
      if (!held || held.share !== share || heldTaskId !== held.task) return false;
      const entry = share.tasks.get(held.task);
      if (!entry || entry.givenBack || entry.lines.length === 0) return false;
      return entry.lines.some(
        (id) => share.held.get(id) === held.task && !share.landed.has(id) && !share.refused.has(id),
      );
    },
    /** Prepends `reportFirstLine` to a replayed held page while keeping it inside the result bound. */
    repeatResult: (
      held: HeldConversationPage,
      reportFirstLine: string,
      fits: (value: object) => boolean,
    ): AgentCheckTask => {
      const full: AgentCheckTask = {
        ...held.result,
        how: `${reportFirstLine}\n${held.result.how}`,
      };
      if (fits(full)) return full;
      return {
        ...held.result,
        how: `${reportFirstLine}\n${RULES_GIVEN}`,
      };
    },
    /** Builds the `AgentCheckTask` view of a `report_check`-handed next page for replay. */
    taskFromReported: (reported: AgentReported, fallbackHow: string): AgentCheckTask | null => {
      if (!reported.task || !reported.sentences || reported.sentences.length === 0) return null;
      return {
        mindId: reported.mindId,
        title: reported.title,
        task: reported.task,
        how: reported.how ?? fallbackHow,
        ...(reported.frames && reported.frames.length > 0 && { frames: reported.frames }),
        sentences: reported.sentences,
        ...(reported.references && { references: reported.references }),
        ...(reported.passages !== undefined && { passages: reported.passages }),
        ...(reported.left !== undefined && { left: reported.left }),
        ...(reported.sheets && reported.sheets.length > 0 && { sheets: reported.sheets }),
        ...(reported.sheetsNext !== undefined && { sheetsNext: reported.sheetsNext }),
        ...(reported.notRead !== undefined && { notRead: reported.notRead }),
        ...(reported.textEnds && { textEnds: reported.textEnds }),
      };
    },
  };
}
