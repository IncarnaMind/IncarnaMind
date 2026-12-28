import type { CheckShare } from "../../answers/checks/judgedOutside";
import type { OnlyCheckApi, OnlyScope } from "../../answers/checks/onlyScope";
import { RULES_GIVEN } from "../ownCheck";
import type { AgentCheckTask, AgentReported } from "./checkTypes";

export interface HeldConversationPage {
  readonly share: CheckShare;
  readonly task: string;
  readonly result: AgentCheckTask;
  readonly sheetsKey?: string;
}

/** A check of only some sentences that has some still to judge. */
interface GoingOnly {
  readonly share: CheckShare;
  readonly scope: OnlyScope;
  /** How often the AI had written in the Note by then: what it writes after is checked whole. */
  readonly writes: number;
}

/**
 * Per-connection state for one-page-at-a-time Note-conversation checks and `only` narrowed draws
 * (#4036).
 */
export function createConversationHeldPages() {
  const heldPages = new Map<string, HeldConversationPage>();
  const onlyScopes = new Map<string, OnlyScope>();
  const onlyGoing = new Map<string, GoingOnly>();

  return {
    get: (mindId: string) => heldPages.get(mindId),
    set: (mindId: string, page: HeldConversationPage) => {
      heldPages.set(mindId, page);
    },
    delete: (mindId: string) => {
      heldPages.delete(mindId);
    },
    setOnlyScope: (task: string, only: OnlyScope) => {
      onlyScopes.set(task, only);
    },
    onlyScopeOf: (task: string) => onlyScopes.get(task),
    /** Begins a check of only some sentences, or with none, ends the one that was going. */
    keepOnly: (mindId: string, going?: GoingOnly) => {
      if (going) onlyGoing.set(mindId, going);
      else onlyGoing.delete(mindId);
    },
    /**
     * The sentences a call that names none goes on with, as they read now: a page refused for an
     * edit, or a sentence too long to come with a report, is asked for by such a call (#4036).
     */
    goingOnly: (
      mindId: string,
      share: CheckShare,
      writes: number,
      follow: OnlyCheckApi["follow"] | undefined,
    ): OnlyScope | undefined => {
      const going = onlyGoing.get(mindId);
      if (!going || going.share !== share || going.writes !== writes) return undefined;
      return follow ? follow(mindId, going.scope) : going.scope;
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
        ...(reported.citedNumbers && { citedNumbers: reported.citedNumbers }),
        ...(reported.references && { references: reported.references }),
        ...(reported.passages !== undefined && { passages: reported.passages }),
        ...(reported.left !== undefined && { left: reported.left }),
        ...(reported.slides && { slides: reported.slides }),
        ...(reported.sheets && reported.sheets.length > 0 && { sheets: reported.sheets }),
        ...(reported.sheetsNext !== undefined && { sheetsNext: reported.sheetsNext }),
        ...(reported.notRead !== undefined && { notRead: reported.notRead }),
        ...(reported.textEnds && { textEnds: reported.textEnds }),
      };
    },
  };
}
