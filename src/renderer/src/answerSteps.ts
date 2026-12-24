import type { Citation, ConversationAnswer } from "../../core/api";

/**
 * What an old Answer's Tool calls did (#391), from what its row keeps.
 */

/** The Tool an Answer searches the Documents with. */
export const SEARCH = "search_documents";
export const RUN_SCRIPT = "run_skill_script";

/**
 * Every Citation the Answer gave the User: its reply's, then those of the text it wrote into
 * Notes (#2768), which are as much the sources it used. The last Answer written in as it was
 * cites what that Answer used, not this one.
 */
export const citedBy = ({
  citations,
  toolCalls,
}: Pick<ConversationAnswer, "citations" | "toolCalls">): Citation[] => [
  ...citations,
  ...toolCalls.flatMap((call) =>
    call.input.answer === true ? [] : (call.mindChange?.citations ?? []),
  ),
];
