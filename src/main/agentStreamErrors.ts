import type { OwnAiFailure } from "../core/adapters";

/** The run got nowhere for as long as `stallMs`, and was stopped. */
export class StalledError extends Error {
  constructor(
    agent: string,
    /** Why, where the program said what it tried again for. */
    readonly reason: OwnAiFailure = "stalled",
  ) {
    super(`${agent} made no progress for too long, so the request was stopped.`);
    this.name = "StalledError";
  }
}

/** A line of the run's stream wasn't JSON. */
export class UnreadableLineError extends Error {
  constructor(agent: string) {
    super(`${agent} returned an unreadable result.`);
    this.name = "UnreadableLineError";
  }
}

/** The run kept more of one request than `kept` may hold, or printed a line longer than `lineMaxBytes`, and was stopped. */
export class OutputTooLargeError extends Error {
  constructor(agent: string) {
    super(`${agent} printed more than IncarnaMind keeps of one request.`);
    this.name = "OutputTooLargeError";
  }
}

/**
 * The longest one line of a working run may be: what reading it holds at once, whether IncarnaMind
 * keeps any of it or not. Pictures in a Tool's result come whole on one line, a few hundred KiB each.
 */
export const MAX_LINE_BYTES = 64 * 1024 * 1024;
