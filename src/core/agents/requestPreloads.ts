import type { OwnAiDeliverPrompt } from "../adapters";
import { formatAcpFirstPrompt } from "./acpFirstPrompt";
import { requestBytesFor } from "./hostResultLimits";
import { AgentRefusedError } from "./refusals";

/** Which of what was prepared for a Note's request goes into it (#4213, #4341). */
export interface RequestPreloads {
  readonly transcript: boolean;
  readonly offer: boolean;
}

export const NO_PRELOADS: RequestPreloads = { transcript: false, offer: false };

const utf8 = new TextEncoder();

/**
 * What of a request's prepared Transcript and check offer goes to `client`: all of it, unless the
 * request as the program is first sent it, its instructions wrapped in, would reach or exceed
 * `requestBytesFor` (it must stay strictly under that limit). Then the Transcript stays out, and
 * then the offer, each read through its Tool as without them: nothing goes in part, and no request
 * goes that the program would cut (#4341). `requestWith` only builds the request.
 */
export function preloadsThatFit(
  client: string,
  instructions: string,
  prepared: RequestPreloads,
  requestWith: (preloads: RequestPreloads) => string,
): RequestPreloads {
  const most = requestBytesFor(client);
  if (most === undefined || (!prepared.transcript && !prepared.offer)) return prepared;
  const fits = (preloads: RequestPreloads) =>
    utf8.encode(formatAcpFirstPrompt(instructions, requestWith(preloads))).length < most;
  if (fits(prepared)) return prepared;
  const offerOnly: RequestPreloads = { transcript: false, offer: prepared.offer };
  return prepared.transcript && prepared.offer && fits(offerOnly) ? offerOnly : NO_PRELOADS;
}

/**
 * The request built to go: with `only`, or else what of `prepared` fits (`preloadsThatFit`), each
 * try built without `record` and so without effect.
 */
export function fittingRequest<T extends { readonly prompt: string }>(
  client: string,
  instructions: string,
  prepared: RequestPreloads,
  build: (preloads: RequestPreloads, record?: boolean) => T,
  record: boolean,
  only: RequestPreloads | undefined,
): T {
  const sent =
    only ?? preloadsThatFit(client, instructions, prepared, (each) => build(each).prompt);
  return build(sent, record);
}

/**
 * A run's request built as the program sends it, with what was prepared for it that fits, and the
 * request with none of it, to send if that can't be built (#4253).
 */
export function deliveryOf(
  promptFor: (record: boolean, only?: RequestPreloads) => string,
): OwnAiDeliverPrompt {
  const plain = promptFor(false, NO_PRELOADS);
  return Object.assign(
    () => {
      try {
        return promptFor(true);
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) {
          console.warn("Could not deliver turn prompt:", error);
        }
        return plain;
      }
    },
    { plain },
  );
}

/**
 * Calls `deliverPrompt` when present, falling back to its plain request (or `fallback`) if
 * delivery throws so a refusal at delivery never rejects on any program's path (#4253).
 */
export function deliverPromptText(
  deliverPrompt: OwnAiDeliverPrompt | (() => string) | undefined,
  fallback: string,
  onError?: (error: unknown) => void,
): string {
  if (!deliverPrompt) return fallback;
  try {
    return deliverPrompt();
  } catch (error) {
    onError?.(error);
    return "plain" in deliverPrompt && typeof deliverPrompt.plain === "string"
      ? deliverPrompt.plain
      : fallback;
  }
}
