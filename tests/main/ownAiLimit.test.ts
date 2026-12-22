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

  test("a time no date can hold leaves the kind alone", () => {
    const words = "You've hit your usage limit. Resets in 100000000d.";
    expect(extractOwnAiLimit([words], now)).toEqual({ kind: "plan" });
    expect(extractOwnAiLimit([{ limit_kind: "plan", retry_after: 1e300 }], now)).toEqual({
      kind: "plan",
    });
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

  const local = (iso: string) => new Date(iso);
  const codex = (at: string, apostrophe = "’") =>
    `You${apostrophe}ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${at}.`;

  // protects=#4995: Codex's own sentence gives its plan and when it resets, in this computer's time as Codex writes it: the time alone today, the date as well on another day; fails_when=the card says no time, or one in another time zone
  test.each([
    ["Dec 26th, 2026 9:51 PM", "2026-12-26T21:51"],
    ["Jan 1st, 2027 12:05 AM", "2027-01-01T00:05"],
    ["Dec 23rd, 2026 12:30 PM", "2026-12-23T12:30"],
    ["5:07 PM", "2026-12-22T17:07"],
  ])("reads Codex's reset %s", (said, at) => {
    const today = local("2026-12-22T09:15");
    for (const apostrophe of ["’", "'"]) {
      expect(extractOwnAiLimit([codex(said, apostrophe)], today)).toEqual({
        kind: "plan",
        resetsAt: local(at).toISOString(),
      });
    }
  });

  // protects=#4995: a time already gone, or a sentence without one, gives no reset; fails_when=the card promises a reset that has passed, or guesses one
  test("gives no reset for a time that has passed or was never given", () => {
    const evening = local("2026-12-22T18:00");
    expect(extractOwnAiLimit([codex("5:07 PM")], evening)).toEqual({ kind: "plan" });
    expect(extractOwnAiLimit(["You’ve hit your usage limit. Try again later."], evening)).toEqual({
      kind: "plan",
    });
    expect(extractOwnAiLimit(["Something broke, try again at 7:30 PM."], evening)).toBeUndefined();
  });

  // protects=#4995: Antigravity's "Resets in 71h3m31s" is counted from when it was said, past a day as well; fails_when=hours over 24 are dropped
  test.each([
    ["Resets in 71h3m31s.", ((71 * 60 + 3) * 60 + 31) * 1000],
    ["Resets in 4h12m3s.", ((4 * 60 + 12) * 60 + 3) * 1000],
    ["Resets in 45m.", 45 * 60_000],
    ["Resets in 2d 3h.", (2 * 24 + 3) * 3_600_000],
  ])("counts %s from now", (words, ms) => {
    expect(
      extractOwnAiLimit(
        [
          {
            message: `Individual quota reached. Please upgrade your subscription to increase your limits. ${words}`,
          },
        ],
        now,
      ),
    ).toEqual({ kind: "plan", resetsAt: new Date(now.getTime() + ms).toISOString() });
  });
});
