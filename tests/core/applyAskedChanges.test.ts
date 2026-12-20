/**
 * `core.applyAskedChanges` input validation (`core/answers/applyAsked.ts :: parseInput`).
 */
import { describe, expect, test } from "vitest";
import { InvalidInputError } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";

describe("applyAskedChanges input validation", () => {
  test("rejects non-object input and missing or empty answerId", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Plan" });

    await expect(core.applyAskedChanges(null as never)).rejects.toThrow(InvalidInputError);
    await expect(
      core.applyAskedChanges({ answerId: "", mindId: mind.id, requests: [] }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      core.applyAskedChanges({ answerId: "ans-1", mindId: mind.id, requests: [] }),
    ).resolves.toBeNull();
    core.close();
  });
});
