import type { MockLanguageModelV4 } from "ai/test";
import type { AnswerToolCall, ConversationAnswer, MindChange } from "../../src/core";
import { answerRequests } from "./models";

export const mindCalls = (answer: ConversationAnswer): AnswerToolCall[] =>
  answer.toolCalls.filter((call) => call.source === "minds");

export const changesIn = (answer: ConversationAnswer): MindChange[] =>
  mindCalls(answer).flatMap((call) => (call.mindChange ? [call.mindChange] : []));

/** The Answer's own requests to the model: not the check Runs of what it wrote into a Mind (#1111). */
export { answerRequests } from "./models";

/**
 * What the model was told a Tool call came to: the last Tool result its Answer read, whatever the
 * checks of what it wrote asked after it (#2830).
 */
export const lastResult = (model: MockLanguageModelV4) => {
  const prompt = answerRequests(model).at(-1)?.prompt ?? [];
  const results = prompt.flatMap((message) =>
    message.role === "tool"
      ? message.content.flatMap((part) =>
          part.type === "tool-result" &&
          (part.output.type === "text" || part.output.type === "error-text")
            ? [part.output.value]
            : [],
        )
      : [],
  );
  return results.at(-1) ?? "";
};
