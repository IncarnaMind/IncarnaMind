import { describe, expect, test } from "vitest";
import { usualWait } from "../../src/core/answers/usualWait";

/**
 * How long a model usually takes before its Answers have words (#899): the
 * median of its latest waits to Questions of the same kind, through the core's
 * public interface, as the assistant's line asks for it.
 */

describe("The usual wait of a model", () => {
  // protects=the usual wait is the median of the latest waits, and says nothing from too few; fails_when=two waits give a number, or an old wait outweighs the newest ten; no_claim=the waits are given, not measured.
  test("is the median of its latest ten waits in whole seconds, and nothing from fewer than three", () => {
    expect(usualWait([])).toBeNull();
    expect(usualWait([60_000, 70_000])).toBeNull();
    expect(usualWait([30_000, 90_000, 60_000])).toBe(60);
    expect(usualWait([20_000, 40_000, 60_000, 80_000])).toBe(50);
    expect(usualWait([400, 600, 500])).toBe(1);
    const newestTen = Array.from({ length: 10 }, () => 8_000);
    expect(usualWait([...newestTen, ...Array.from({ length: 20 }, () => 90_000)])).toBe(8);
  });
});




