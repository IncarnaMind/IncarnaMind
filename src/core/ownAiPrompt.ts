import { InvalidInputError } from "./errors";

/** A prompt handed to a running agent: either ready text or a lazy builder evaluated at delivery (#4059). */
export type OwnAiPrompt = string | (() => string);

/**
 * Builds a run's request right as the program sends it (#4059); `plain`: the request without the
 * Transcript or check prepared for it, to send when it can't be built (#4253).
 */
export type OwnAiDeliverPrompt = (() => string) & { readonly plain: string };

/**
 * Evaluates a lazy or static agent prompt right when the adapter sends it (#4059). If a delivery
 * builder throws, falls back to its `plain` request (or `fallback` when given), so a preload that
 * can't be delivered never rejects on any program's path (#4253). A refusal of the request itself
 * is thrown: `plain` holds the same words, such as a quote of a Document shared no longer (#822).
 */
export function resolveOwnAiPrompt(
  prompt: OwnAiPrompt | OwnAiDeliverPrompt,
  fallback?: string,
  label = "turn",
): string {
  if (typeof prompt !== "function") return prompt;
  try {
    return prompt();
  } catch (error) {
    if (error instanceof InvalidInputError) throw error;
    const plain = "plain" in prompt && typeof prompt.plain === "string" ? prompt.plain : fallback;
    if (plain === undefined) throw error;
    console.warn(`Could not deliver ${label} prompt:`, error);
    return plain;
  }
}

export const deliverTurnPrompt = (
  turn: { readonly prompt: string; readonly deliverPrompt?: OwnAiDeliverPrompt | (() => string) },
  label = "turn",
): string => resolveOwnAiPrompt(turn.deliverPrompt ?? turn.prompt, turn.prompt, label);
