import { describe, expect, test } from "vitest";
import { createWindowPresence } from "../../src/core/windowPresence";


describe("Which window holds what (#2921)", () => {






  // protects=one feature failing to let go leaves the others told, and its failure reported; fails_when=the failure stops the rest or is dropped; no_claim=what the host logs.
  test("a feature that fails to let go doesn't stop the next, and is reported", () => {
    const told: string[] = [];
    const reported: unknown[] = [];
    const stuck = new Error("stuck");
    const windows = createWindowPresence(
      [
        {
          calls: ["holdMindCheck"],
          gone: () => {
            throw stuck;
          },
        },
        {
          calls: ["editHeldInNote"],
          gone: (clientId) => told.push(`notes gone ${clientId}`),
        },
      ],
      (error) => reported.push(error),
    );
    windows.called(7, "holdMindCheck", { clientId: "window-a" });

    windows.gone(7);

    expect(told).toEqual(["notes gone window-a"]);
    expect(reported).toEqual([stuck]);
  });
});
