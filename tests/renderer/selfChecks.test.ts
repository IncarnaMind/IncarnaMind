import { describe, expect, test } from "vitest";
import type { RegisteredDataFlow } from "../../src/core/api";
import { checksWaitIn, checksWaitNow } from "../../src/renderer/src/selfChecks";

/*
 * The lines under an Answer whose writes are checked once they land (#1111,
 * #1909, #2830): "Checking: 5 of 40 sentences done" while the check runs, then
 * "Checked 40 sentences · 1 needs a look · Show", and "1 sentence couldn't be
 * checked · Check", one action for everything left, one noun a line.
 */

describe("How a write's check goes, and what it left to do", () => {
  // protects=flows that can't be read leave checks waiting, the failure reported, never thrown where nothing catches it; fails_when=a failed or malformed read throws in its handler, or drops the waiting line on a guess.
  test("checks wait while the flows can't be read, and the failure is reported", async () => {
    const reported: unknown[] = [];
    const report = (error: unknown) => reported.push(error);
    expect(await checksWaitNow(() => Promise.reject(new Error("The bridge closed.")), report)).toBe(
      true,
    );
    expect(
      await checksWaitNow(
        () => Promise.resolve(undefined as unknown as readonly RegisteredDataFlow[]),
        report,
      ),
    ).toBe(true);
    expect(reported).toHaveLength(2);
    expect(await checksWaitNow(() => Promise.resolve([]), report)).toBe(false);
    expect(reported).toHaveLength(2);
  });

  // protects=checks wait only while a service is not allowed what they send now; fails_when=the waiting line stays once the User allowed it, or shows for a service they declined.
  test("checks wait only while a service is not allowed what they send now", () => {
    const flows = (consent: "accepted" | "declined" | "not-asked", decidedAt: string | null) => [
      {
        id: "checks" as const,
        sends: [],
        services: [
          {
            flow: {
              id: "checks" as const,
              service: { id: "api.anthropic.com", name: "Anthropic" },
              sends: [],
            },
            consent,
            decidedAt,
            chosen: false,
          },
        ],
      },
    ];
    expect(checksWaitIn(flows("not-asked", "2026-11-01T09:00:00.000Z"))).toBe(true);
    expect(checksWaitIn(flows("accepted", "2026-11-06T09:00:00.000Z"))).toBe(false);
    expect(checksWaitIn(flows("not-asked", null))).toBe(true);
    expect(checksWaitIn(flows("declined", "2026-11-06T09:00:00.000Z"))).toBe(false);
  });
});
