import type { OwnAiDeliverPrompt } from "../adapters";
import { InvalidInputError } from "../errors";
import { formatAcpFirstPrompt } from "./acpFirstPrompt";
import { requestBytesFor } from "./hostResultLimits";
import { AgentRefusedError } from "./refusals";

/** Which of what was prepared for a Note's request goes into it (#4213, #4341, #4852). */
export interface RequestPreloads {
  readonly note: boolean;
  readonly transcript: boolean;
  readonly offer: boolean;
}

export const NO_PRELOADS: RequestPreloads = { note: false, transcript: false, offer: false };

const utf8 = new TextEncoder();

/**
 * What of a request's prepared Note text, Transcript and check offer goes to `client`: all of it,
 * unless the request as the program is first sent it, its instructions wrapped in, would reach or
 * exceed `requestBytesFor` (it must stay strictly under that limit). Drops Note text before
 * dropping a Transcript or check offer so a Transcript is never lost for Note text, then falls
 * back to the check offer or Note text alone so nothing goes in part (#4341, #4852). `requestWith`
 * only builds the request.
 */
export function preloadsThatFit(
  client: string,
  instructions: string,
  prepared: RequestPreloads,
  requestWith: (preloads: RequestPreloads) => string,
): RequestPreloads {
  const most = requestBytesFor(client);
  if (most === undefined || (!prepared.note && !prepared.transcript && !prepared.offer)) {
    return prepared;
  }
  const fits = (preloads: RequestPreloads) =>
    utf8.encode(formatAcpFirstPrompt(instructions, requestWith(preloads))).length < most;
  if (fits(prepared)) return prepared;
  const candidates: RequestPreloads[] = [
    ...(prepared.note && (prepared.transcript || prepared.offer)
      ? [{ note: false, transcript: prepared.transcript, offer: prepared.offer }]
      : []),
    ...(prepared.transcript && prepared.offer
      ? [{ note: false, transcript: false, offer: true }]
      : []),
    ...(prepared.note && (prepared.transcript || prepared.offer)
      ? [{ note: true, transcript: false, offer: false }]
      : []),
  ];
  for (const candidate of candidates) {
    if (fits(candidate)) return candidate;
  }
  return NO_PRELOADS;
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
 * request with none of it, to send if that can't be built (#4253). A request refused itself, as one
 * quoting a Document shared no longer (#822), isn't sent at all: that throws.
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
        if (error instanceof InvalidInputError) throw error;
        if (!(error instanceof AgentRefusedError)) {
          console.warn("Could not deliver turn prompt:", error);
        }
        return plain;
      }
    },
    { plain },
  );
}
