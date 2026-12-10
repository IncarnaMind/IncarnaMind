import type { OwnAiCheckStarted } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import type { Translate } from "../../shared/locations";
import { conversationOnScreen } from "./conversationsOnScreen";
import type { CheckButtonInput } from "./editor/checkButtonState";

/** What a Check asked in the Note's conversation keeps, on a program with no background Check (#4343). */
export interface AskedInConversation {
  /** The conversation it was asked in. */
  conversationId?: string;
  /** Its request waits behind another of that conversation's. */
  queued?: true;
  /** It failed while that conversation was on screen, where its request says why. */
  toldThere?: true;
}

export const inConversationOf = (
  started: Pick<OwnAiCheckStarted, "conversationId" | "queued">,
): AskedInConversation => ({
  ...(started.conversationId !== undefined && { conversationId: started.conversationId }),
  ...(started.queued && { queued: true as const }),
});

/** Whether `told` is the run a press just started on `pairing`, already heard from its event. */
export const toldOfRun = (
  told: { background?: boolean; state: string; agent: { id: string } } | undefined,
  pairing: { id: string },
): boolean => told?.background === true && told.state === "working" && told.agent.id === pairing.id;

/** At a failed end: whether the conversation it was asked in is on screen, saying why already. */
export const toldThereOf = ({ conversationId }: AskedInConversation): AskedInConversation =>
  conversationId !== undefined && conversationOnScreen(conversationId) ? { toldThere: true } : {};

const WORKING = {
  check: "agents.asked.checking",
  organize: "agents.asked.organizing",
  change: "agents.asked.changing",
  explain: "agents.asked.changing",
} as const;

/** The line of a run on the User's own AI while it works; a file's check says file, not note. */
export const workingKey = (
  kind: keyof typeof WORKING,
  onFile: boolean,
  queued: boolean,
): MessageKey =>
  queued ? "agents.asked.queued" : onFile ? "agents.asked.checking.file" : WORKING[kind];

/** The Check button's run for a background Check: Queued… while its request waits. */
export const askedRunOf = (
  asked: { asked: AskedInConversation & { progress?: { done: number; total: number } } },
  words: string,
  t: Translate,
): NonNullable<CheckButtonInput["running"]> => ({
  words,
  done: 0,
  total: 0,
  ...asked.asked.progress,
  ...(asked.asked.queued && { short: t("checkButton.queued") }),
});

/**
 * Whether the Check's card opens by itself: for a question before a run or a problem, and for a
 * failed run on the User's own AI unless its request in the conversation on screen says why.
 */
export const checkCardOpensItself = (input: {
  asking: boolean;
  problem: boolean;
  failed: AskedInConversation | null;
}): boolean => input.asking || input.problem || (input.failed !== null && !input.failed.toldThere);
