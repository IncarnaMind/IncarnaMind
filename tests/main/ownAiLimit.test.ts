import { describe, expect, test } from "vitest";
import { extractOwnAiLimit, mergeOwnAiLimit } from "../../src/main/ownAiLimit";

describe("extractOwnAiLimit", () => {
  const now = new Date("2026-12-05T10:00:00.000Z");

  test("returns undefined when payload has neither kind nor reset time", () => {
    expect(
      extractOwnAiLimit([{ type: "system", subtype: "api_retry", error: "rate_limit" }], now),
    ).toBeUndefined();
    expect(extractOwnAiLimit([null, undefined, "Limit reached."], now)).toBeUndefined();
  });

  test("reads explicit plan kind and ISO resets_at", () => {
    expect(
      extractOwnAiLimit([{ limit_kind: "plan", resets_at: "2026-12-05T12:30:00.000Z" }], now),
    ).toEqual({
      kind: "plan",
      resetsAt: "2026-12-05T12:30:00.000Z",
    });
  });

  test("reads Claude Code rate_limit_event with Unix seconds resetsAt", () => {
    const resetsSeconds = Math.floor(Date.parse("2026-12-05T14:00:00.000Z") / 1000);
    expect(
      extractOwnAiLimit(
        [
          {
            type: "rate_limit_event",
            rate_limit_info: { rate_limit_type: "five_hour", resetsAt: resetsSeconds },
          },
        ],
        now,
      ),
    ).toEqual({
      kind: "plan",
      resetsAt: "2026-12-05T14:00:00.000Z",
    });
  });

  test("infers API key kind and computes resetsAt from retry_after seconds", () => {
    expect(
      extractOwnAiLimit(
        [{ error: { message: "Your API key quota has been exceeded", retry_after: 900 } }],
        now,
      ),
    ).toEqual({
      kind: "key",
      resetsAt: "2026-12-05T10:15:00.000Z",
    });
  });

  test("merges partial limit details across events", () => {
    expect(mergeOwnAiLimit({ resetsAt: "2026-12-05T12:00:00.000Z" }, { kind: "plan" })).toEqual({
      kind: "plan",
      resetsAt: "2026-12-05T12:00:00.000Z",
    });
  });
});
