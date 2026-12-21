/** A prompt handed to a running agent: either ready text or a lazy builder evaluated at delivery (#4059). */
export type OwnAiPrompt = string | (() => string);

/**
 * Builds a run's request right as the program sends it (#4059); `plain`: the request without the
 * Transcript or check prepared for it, to send when it can't be built (#4253).
 */
export type OwnAiDeliverPrompt = (() => string) & { readonly plain: string };

/**
 * Evaluates a lazy or static agent prompt right when the adapter sends it (#4059). If a delivery
 * builder throws, falls back to its `plain` request (or `fallback` when given) so a refusal at
 * delivery never rejects on any program's path (#4253).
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
