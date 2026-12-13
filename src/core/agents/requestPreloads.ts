import type { OwnAiDeliverPrompt } from "../adapters";
import { requestBytesFor } from "./hostResultLimits";

/** Which of what was prepared for a Note's request goes into it (#4213, #4341). */
export interface RequestPreloads {
  readonly transcript: boolean;
  readonly offer: boolean;
}

export const NO_PRELOADS: RequestPreloads = { transcript: false, offer: false };

const utf8 = new TextEncoder();

/**
 * What of a request's prepared Transcript and check offer goes to `client`: all of it, unless the
 * request with its instructions would pass what the program takes whole (`requestBytesFor`). Then
 * the Transcript stays out, and then the offer, each read through its Tool as without them: nothing
 * goes in part, and no request goes that the program would cut (#4341).
 */
export function preloadsThatFit(
  client: string,
  instructions: string,
  prepared: RequestPreloads,
  requestWith: (preloads: RequestPreloads) => string,
): RequestPreloads {
  const most = requestBytesFor(client);
  if (most === undefined || (!prepared.transcript && !prepared.offer)) return prepared;
  const room = most - utf8.encode(instructions).length;
  const fits = (preloads: RequestPreloads) => utf8.encode(requestWith(preloads)).length <= room;
  if (fits(prepared)) return prepared;
  const offerOnly: RequestPreloads = { transcript: false, offer: prepared.offer };
  return prepared.transcript && prepared.offer && fits(offerOnly) ? offerOnly : NO_PRELOADS;
}

/**
 * A run's request built as the program sends it, with what was prepared for it that fits, and the
 * request with none of it, to send if that can't be built (#4253).
 */
export function deliveryOf(
  promptFor: (record: boolean, only?: RequestPreloads) => string,
): OwnAiDeliverPrompt {
  return Object.assign(() => promptFor(true), { plain: promptFor(false, NO_PRELOADS) });
}
