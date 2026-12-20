import { beforeEach, expect, test, vi } from "vitest";
import type { CoreEvents } from "../../src/core";

/*
 * What waits on the model's rate limit says so in Tags' words, with when it resumes (#2944): the
 * store the Answer's line, the Note's check line and the written check's line read.
 */

const heard = vi.hoisted(() => ({
  handler: null as null | ((event: CoreEvents["rateLimit.waiting"]) => void),
}));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: (name: string, handler: (event: CoreEvents["rateLimit.waiting"]) => void) => {
      if (name === "rateLimit.waiting") heard.handler = handler;
      return () => undefined;
    },
  },
}));

const { installRateLimitWaits, useRateLimitWaits } = await import(
  "../../src/renderer/src/rateLimitWaits"
);

beforeEach(() => {
  useRateLimitWaits.setState({ resumes: {} });
  installRateLimitWaits();
});

const RESUMES = "2026-11-11T15:20:00.000Z";

// protects=what waits is told apart by its id: it holds the time it resumes while it waits and nothing once it doesn't, and another's wait is none of its own (#2944); fails_when=a wait outlives its end, or one id's wait shows under another; no_claim=the words.
test("a wait is kept by its id until its end is heard", () => {
  heard.handler?.({ id: "answer-1", resumesAt: RESUMES });
  heard.handler?.({ id: "check-2", resumesAt: "2026-11-11T15:21:00.000Z" });
  expect(useRateLimitWaits.getState().resumes).toEqual({
    "answer-1": RESUMES,
    "check-2": "2026-11-11T15:21:00.000Z",
  });

  heard.handler?.({ id: "answer-1", resumesAt: null });
  expect(useRateLimitWaits.getState().resumes).toEqual({ "check-2": "2026-11-11T15:21:00.000Z" });
});
