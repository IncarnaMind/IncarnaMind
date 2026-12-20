import { describe, expect, test } from "vitest";
import type {  ProviderError } from "../../src/core";
import { failureOf } from "../../src/core/answers/checks/checkResults";
import { cellProblemMessage } from "../../src/shared/comparisons";
import { translate } from "../../src/shared/i18n";























describe("Places that keep their own lines (#3045)", () => {
  const SMALL: ProviderError = {
    kind: "window-too-small",
    message:
      "The model's context window is too small to read a Passage beside the model's instructions.",
  };

  // protects=a comparison's cell whose Answer found the window too small, or was cut at a lowered cap, says the cell couldn't be written, with the core's plain message as its tooltip, never "too long for the model"; fails_when=it shows the too-long label; no_claim=the cell's tooltip, which is the message as kept.
  test("a comparison's cell: couldn't be written, never too long for the model", () => {
    for (const kind of ["window-too-small", "cut-short-small-window"] as const) {
      const { key } = cellProblemMessage(kind);
      expect(key).toBe("comparison.cell.failed");
      expect(translate("en", key)).toBe("couldn’t be written");
      expect(translate("zh-CN", key)).toBe("未能生成");
    }
  });

  // protects=a check's sentence whose Answer found the window too small says the check failed, with the core's plain message, no token counts in it; one cut at a lowered cap is a cut reply, as one cut at the whole cap is; fails_when=it tells the User to shorten anything, or the message holds numbers; no_claim=the run's own line above the card.
  test("a check's sentence: the check failed, with the core's plain message", () => {
    expect(failureOf(SMALL)).toEqual({ reason: "failed", detail: SMALL.message });
    expect(SMALL.message).not.toMatch(/\d/);
    expect(translate("en", "claim.reason.failed", { detail: failureOf(SMALL).detail ?? "" })).toBe(
      "The check failed: The model's context window is too small to read a Passage beside the model's instructions.",
    );
    expect(failureOf({ kind: "cut-short-small-window", message: "Cut." })).toEqual({
      reason: "cut-short",
      detail: null,
    });
  });
});

