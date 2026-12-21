import type { OwnAiDeliverPrompt } from "../adapters";
import { InvalidInputError } from "../errors";
import { formatAcpFirstPrompt } from "./acpFirstPrompt";
import { requestBytesFor } from "./hostResultLimits";
import { AgentRefusedError } from "./refusals";

/** Which of what was prepared for a Note's request goes into it (#4213, #4341, #4852, #4854). */
export interface RequestPreloads {
  readonly note: boolean;
  readonly transcript: boolean;
  readonly offer: boolean;
  readonly places?: boolean;
}

export const NO_PRELOADS: RequestPreloads = {
  note: false,
  transcript: false,
  offer: false,
};

const utf8 = new TextEncoder();

/**
 * What of a request's prepared Note text, Transcript, check offer and closest places goes to
 * `client`: all of it, unless the request as the program is first sent it, its instructions
 * wrapped in, would reach or exceed `requestBytesFor` (it must stay strictly under that limit).
 * Drops closest places first, then Note text before Transcript or check offer, then falls back to
 * the check offer, Note text, or closest places alone so nothing goes in part (#4341, #4852,
 * #4854). `requestWith` only builds the request.
 */
export function preloadsThatFit(
  client: string,
  instructions: string,
  prepared: RequestPreloads,
  requestWith: (preloads: RequestPreloads) => string,
): RequestPreloads {
  const most = requestBytesFor(client);
  const hasPlaces = prepared.places === true;
  if (
    most === undefined ||
    (!prepared.note && !prepared.transcript && !prepared.offer && !hasPlaces)
  ) {
    return prepared;
  }
  const withPlaces = (
    base: { note: boolean; transcript: boolean; offer: boolean },
    places: boolean,
  ): RequestPreloads => (prepared.places === undefined ? base : { ...base, places });
  const fits = (preloads: RequestPreloads) =>
    utf8.encode(formatAcpFirstPrompt(instructions, requestWith(preloads))).length < most;
  if (fits(prepared)) return prepared;
  const candidates: RequestPreloads[] = [
    ...(hasPlaces && (prepared.note || prepared.transcript || prepared.offer)
      ? [
          withPlaces(
            { note: prepared.note, transcript: prepared.transcript, offer: prepared.offer },
            false,
          ),
        ]
      : []),
    ...(prepared.note && (prepared.transcript || prepared.offer)
      ? [withPlaces({ note: false, transcript: prepared.transcript, offer: prepared.offer }, false)]
      : []),
    ...(prepared.transcript && prepared.offer
      ? [withPlaces({ note: false, transcript: false, offer: true }, false)]
      : []),
    ...(prepared.note && (prepared.transcript || prepared.offer)
      ? [withPlaces({ note: true, transcript: false, offer: false }, false)]
      : []),
    ...(hasPlaces && (prepared.note || prepared.transcript || prepared.offer)
      ? [withPlaces({ note: false, transcript: false, offer: false }, true)]
      : []),
  ];
  for (const candidate of candidates) {
    if (fits(candidate)) return candidate;
  }
  return withPlaces({ note: false, transcript: false, offer: false }, false);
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
