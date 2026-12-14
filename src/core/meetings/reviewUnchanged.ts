import { stableJson } from "../../shared/stableJson";
import type { Document } from "../api";
import { InvalidInputError } from "../errors";

/**
 * Refuses a change made against a Transcript that has changed since the review read it: its
 * content, or its speakers, compared whatever order their keys were written in.
 */
export function assertReviewUnchanged(
  input: Record<string, unknown>,
  current: Pick<Document, "contentHash" | "speakers">,
): void {
  const contentChanged =
    input.expectedContentHash !== undefined && input.expectedContentHash !== current.contentHash;
  const speakersChanged =
    Object.hasOwn(input, "expectedSpeakers") &&
    stableJson(input.expectedSpeakers) !== stableJson(current.speakers);
  if (contentChanged || speakersChanged) {
    throw new InvalidInputError({ key: "error.meeting.reviewChanged" });
  }
}
