/**
 * Sibling button accessible names for `CommentsList` rows and `claim.fixing` margin marks:
 * each carries a short snippet of the passage/sentence it belongs to, in both English and
 * Simplified Chinese, so adjacent buttons never share an identical accessible name.
 */
import { describe, expect, it } from "vitest";
import type { Language } from "../../src/core/language";
import {
  commentListRowLabels,
  fixingClaimLabel,
} from "../../src/renderer/src/editor/siblingLabels";
import { type MessageKey, translate } from "../../src/shared/i18n";

const translator =
  (language: Language) => (key: MessageKey, values?: Record<string, string | number>) =>
    translate(language, key, values);

describe("distinct accessible labels for sibling comment rows and fixing marks", () => {
  for (const language of ["en", "zh-CN"] as const) {
    it(`distinguishes sibling comments with identical text by commented words (${language})`, () => {
      const t = translator(language);
      const commentText =
        language === "en"
          ? "Verify this figure before next week's review."
          : "请在下周会议前核对这项数据。";
      const labels = commentListRowLabels(
        [
          {
            id: "c1",
            author: "Test Author",
            text: commentText,
            resolved: false,
            quote:
              language === "en"
                ? "Sentence 3: berth 2 logged 120 calls."
                : "第 3 句：二号泊位记录 120 次靠泊。",
          },
          {
            id: "c2",
            author: "Test Author",
            text: commentText,
            resolved: false,
            quote:
              language === "en"
                ? "Sentence 9: berth 4 logged 131 calls."
                : "第 9 句：四号泊位记录 131 次靠泊。",
          },
          {
            id: "c3",
            author: "Test Author",
            text: commentText,
            resolved: true,
            quote: null,
          },
          {
            id: "c4",
            author: "Test Author",
            text: commentText,
            resolved: true,
            quote: null,
          },
        ],
        t,
      );

      const values = [...labels.values()];
      expect(new Set(values).size).toBe(4);
      expect(labels.get("c1")).toContain(language === "en" ? "Sentence 3" : "第 3 句");
      expect(labels.get("c2")).toContain(language === "en" ? "Sentence 9" : "第 9 句");
      expect(labels.get("c3")).not.toBe(labels.get("c4"));
    });

    it(`distinguishes sibling fixing marks by their sentence snippet (${language})`, () => {
      const t = translator(language);
      const first = fixingClaimLabel(
        t,
        "Claude Code",
        language === "en" ? "Fuel cost doubled over the year." : "全年燃料成本翻了一番。",
      );
      const second = fixingClaimLabel(
        t,
        "Claude Code",
        language === "en"
          ? "The board approved a new booking system for 2026."
          : "董事会批准了 2026 年的新订票系统。",
      );
      const empty = fixingClaimLabel(t, "Claude Code", "   ");

      expect(first).not.toBe(second);
      expect(first).toContain("Claude Code");
      expect(second).toContain("Claude Code");
      expect(first).toContain(language === "en" ? "Fuel cost doubled" : "全年燃料成本翻了一番");
      expect(second).toContain(
        language === "en" ? "The board approved" : "董事会批准了 2026 年的新订票系统",
      );
      expect(empty).toBe(t("claim.fixing", { agent: "Claude Code" }));
    });
  }
});
