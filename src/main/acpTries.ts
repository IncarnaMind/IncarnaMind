import { object } from "./agentCommand";
import type { ServiceTry } from "./serviceTries";

const updateOf = (message: Record<string, unknown>) => object(object(message.params).update);
const saysWords = (update: Record<string, unknown>) => Boolean(object(update.content).text);

/**
 * OpenCode 2.4.2 tells each try in `opencode/retry`: why the last one failed, then null as the next
 * begins, before anything says whether that one gets through.
 */
export function opencodeTries(update: Record<string, unknown>): ServiceTry | null {
  const meta = object(update._meta);
  if (!("opencode/retry" in meta)) return null;
  const retry = meta["opencode/retry"];
  if (retry === null) return "begins";
  const { type } = object(object(retry).error);
  return { failed: type === "provider.transport" ? "offline" : null };
}

/** Qwen Code 0.29.1 sends an empty part as each try starts and ends, and never why one failed. */
export function qwenTries(update: Record<string, unknown>): ServiceTry | null {
  const { phase, outcome } = object(object(update._meta).executionLifecycle);
  if (saysWords(update)) return null;
  if (outcome === "error") return { failed: "unsaid" };
  return phase === "started" ? "begins" : null;
}

const FROM_THE_AI = new Set(["tool_call", "tool_call_update"]);
const WORDS = new Set(["agent_message_chunk", "agent_thought_chunk"]);

/** How `followTries` reads an ACP program, with what it says of its own tries, if it says any. */
export const acpTries = (tries?: (update: Record<string, unknown>) => ServiceTry | null) => ({
  tries: (message: Record<string, unknown>) => tries?.(updateOf(message)) ?? null,
  answers(message: Record<string, unknown>): boolean {
    const update = updateOf(message);
    const kind = String(update.sessionUpdate);
    return FROM_THE_AI.has(kind) || (WORDS.has(kind) && saysWords(update));
  },
});
