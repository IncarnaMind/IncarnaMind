import { createContext, useContext } from "react";
import type { ChatModelChoice, CitedOrigin, FigureScheduleRow } from "../../../core/api";
import type { SignOffRecord } from "../../../shared/signOffs";
import type { ViewerTarget } from "../store";

/** The Mind an editor shows, for its node views (Questions and Answers ask the core about it). */
export const MindIdContext = createContext<string | null>(null);
/**
 * The conversation an Answer is shown in, when it is shown in one: a Citation in it is judged
 * against that conversation's wall, as one in a Note is against the Note's (#2782).
 */
export const ConversationIdContext = createContext<string | null>(null);

/**
 * Writes the Answer an editor shows again: an Answer in the assistant (#201),
 * whose Citations offer it when a quote isn't found. Null in a Mind, whose
 * Answers are Blocks the Citation finds around it.
 */
export const RegenerateAnswerContext = createContext<(() => void) | null>(null);

/**
 * The Answer in the assistant whose sentences its Citations are judged by (#2311), with the model
 * that judged them; null in a Mind.
 */
export const JudgedAnswerContext = createContext<JudgedAnswer | null>(null);

export interface JudgedAnswer {
  id: string;
  conversationId: string;
  model: ChatModelChoice | null;
}

/**
 * Whether the assistant this is drawn in is folded (#2270): its Citations keep
 * their cards open but out of sight, and they come back with the assistant.
 * Null outside the assistant, where a Citation's page is opened from the Note.
 */
export const AssistantFoldedContext = createContext<boolean | null>(null);

/** The origin of a page opened from this component: the assistant it is drawn in, else the Note. */
export const useCitedOrigin = (): CitedOrigin =>
  useContext(AssistantFoldedContext) === null ? "note" : "assistant";

/**
 * In a reply of the User's own AI at a Note's foot, what opens a Citation before a Note's own way
 * does: a meeting's Transcript in the sheet over that meeting's Note (#3762). True when it opened
 * it; null outside a reply.
 */
export const ReplyCitationOpensContext = createContext<((cited: ViewerTarget) => boolean) | null>(
  null,
);

/** True inside a Note-conversation reply, where ClaimCards stay strictly read-only (#3889). */
export const InReplyContext = createContext<boolean>(false);

/**
 * Whether an editor holds one Answer's Blocks alone, as the assistant's does:
 * its pictures are that Answer's, whatever Block they are in (#2377). Null in
 * a Mind, where a picture's own Answer around it decides.
 */
export const PictureSurfaceContext = createContext<"answer" | null>(null);

/**
 * Where a Mind's composer is drawn: the assistant's composer slot, given only
 * to the Mind the assistant reads (see `MindTab`, `assistantTabOf`). Null for
 * every other Mind on screen, and until the slot is there.
 */
export const ComposerDockContext = createContext<HTMLElement | null>(null);

/**
 * The places on a Mind's page outside its text (#908, see `MindTab`): `top`,
 * above the text, for what is happening now and needs the User, as a Word
 * import's progress; `menu`, in the tab strip that shows it, for its check, comments and Show
 * conversation, and `more`, at that strip's end, for its ⋯ button (#3765); `count`
 * and `badge`, the page's bottom left and right, over the text, for the count
 * while writing and the check badge; `review`, beside the page or over its
 * right edge, for the reviewing pane (#697), and where it shows now;
 * `outlineButton`, the tab's top left, and `outline`, at the left of the page,
 * for the outline (#3414); `ask`, the page's foot under the text, for the input
 * where the User asks their own AI to change the Note (#3627). Each is null
 * until it is there.
 */
export const PageSlotsContext = createContext<{
  top: HTMLElement | null;
  menu: HTMLElement | null;
  more: HTMLElement | null;
  count: HTMLElement | null;
  badge: HTMLElement | null;
  review: HTMLElement | null;
  reviewShown: ReviewShown;
  outlineButton: HTMLElement | null;
  outline: HTMLElement | null;
  ask: HTMLElement | null;
  /** True while the tab hides this editor behind a read-only historical version view. */
  suspended?: boolean;
  /** True while this tab is the active Note in front, even with the old assistant panel unmounted (#4255). */
  front?: boolean;
}>({
  top: null,
  menu: null,
  more: null,
  count: null,
  badge: null,
  review: null,
  reviewShown: "closed",
  outlineButton: null,
  outline: null,
  ask: null,
});

/**
 * Tells the Mind's page whether its text has a Word file's look, so the page stays on paper with
 * it (#1262). The page is told rather than asking its text with :has(), which would search the
 * whole Note each time an element is added to it (#3943).
 */
export const WordPageContext = createContext<(onPaper: boolean) => void>(() => {});

/** Where a Mind's reviewing pane is: beside the page, over its right edge, folded to its button, or closed. */
export type ReviewShown = "beside" | "over" | "folded" | "closed";

/**
 * Where a Mind's Compare Documents sheet is drawn: at the foot of its tab,
 * below the note, which scrolls above it (see `MindTab`). Null until it is there.
 */
export const CompareSheetSlotContext = createContext<HTMLElement | null>(null);

/**
 * The footnote a node view is drawn in (`FootnoteText`), by its id, where a
 * Citation is part of the footnote and has no number of its own; null in the text.
 */
export const InFootnoteContext = createContext<string | null>(null);

/** The Note's own check marks (#1933), for the cards and the badge that show them. */
export const SignOffsContext = createContext<readonly SignOffRecord[]>([]);

/**
 * The Note's figure schedule's rows while they are of the text as it is (null otherwise), for the
 * figures and the badge that show their marks. Apart from the marks: typing in a sentence with
 * figures changes its rows, and every Citation, which reads only the marks, would draw again (#3943).
 */
export const FigureRowsContext = createContext<readonly FigureScheduleRow[] | null>(null);

export function useMindId(): string {
  const mindId = useContext(MindIdContext);
  if (!mindId) throw new Error("A node view is drawn outside a Mind's editor.");
  return mindId;
}
