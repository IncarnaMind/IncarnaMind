import { describe, expect, test } from "vitest";
import { classifyFocusIndicator, type FocusStyleSample } from "../../e2e/audit/focusCheck";
import { summarizeAudit } from "../../e2e/audit/summary";

function baseStyle(overrides: Partial<FocusStyleSample["element"]> = {}) {
  return {
    outlineStyle: "none",
    outlineWidth: "0px",
    outlineColor: "rgb(0, 0, 0)",
    boxShadow: "none",
    backgroundColor: "rgba(0, 0, 0, 0)",
    backgroundImage: "none",
    borderTopColor: "rgb(0, 0, 0)",
    borderTopWidth: "0px",
    borderRightColor: "rgb(0, 0, 0)",
    borderRightWidth: "0px",
    borderBottomColor: "rgb(0, 0, 0)",
    borderBottomWidth: "0px",
    borderLeftColor: "rgb(0, 0, 0)",
    borderLeftWidth: "0px",
    ...overrides,
  };
}

function baseSample(overrides: Partial<FocusStyleSample> = {}): FocusStyleSample {
  return {
    accent: "rgb(42, 91, 215)",
    isTextField: false,
    isSeparator: false,
    element: baseStyle(),
    before: null,
    after: null,
    children: [],
    row: null,
    cssHighlight: false,
    ...overrides,
  };
}

describe("classifyFocusIndicator", () => {
  test("recognises outlines, shadows, accent fills, gradients, borders, pseudo-elements, and CSS highlights", () => {
    expect(
      classifyFocusIndicator(
        baseSample({
          element: baseStyle({
            outlineStyle: "solid",
            outlineWidth: "2px",
            outlineColor: "rgb(42, 91, 215)",
          }),
        }),
      ),
    ).toEqual({ visibleFocus: true, indicator: "outline 2px rgb(42, 91, 215)" });

    expect(
      classifyFocusIndicator(
        baseSample({
          isSeparator: true,
          element: baseStyle({
            backgroundColor: "rgb(42, 91, 215)",
          }),
        }),
      ),
    ).toEqual({ visibleFocus: true, indicator: "fill rgb(42, 91, 215)" });

    expect(
      classifyFocusIndicator(
        baseSample({
          isSeparator: true,
          element: baseStyle({
            backgroundImage: "linear-gradient(rgb(42, 91, 215), rgb(42, 91, 215))",
          }),
        }),
      ),
    ).toMatchObject({ visibleFocus: true, indicator: expect.stringContaining("gradient element") });

    expect(
      classifyFocusIndicator(
        baseSample({
          isSeparator: true,
          before: {
            ...baseStyle(),
            content: '"•\\A•\\A•"',
            opacity: 1,
            width: 8,
            height: 22,
          },
        }),
      ),
    ).toMatchObject({ visibleFocus: true, indicator: expect.stringContaining("pseudo ::before") });

    expect(
      classifyFocusIndicator(
        baseSample({
          before: {
            ...baseStyle({ backgroundColor: "rgb(42, 91, 215)" }),
            content: '""',
            opacity: 1,
            width: 2,
            height: 24,
          },
        }),
      ),
    ).toEqual({ visibleFocus: true, indicator: "pseudo-fill ::before rgb(42, 91, 215)" });

    expect(
      classifyFocusIndicator(
        baseSample({
          element: baseStyle({ borderBottomWidth: "2px", borderBottomColor: "rgb(42, 91, 215)" }),
        }),
      ),
    ).toEqual({ visibleFocus: true, indicator: "border 2px rgb(42, 91, 215)" });

    expect(classifyFocusIndicator(baseSample({ cssHighlight: true }))).toEqual({
      visibleFocus: true,
      indicator: "highlight cited-words-focus",
    });
  });

  test("flags truly invisible focus and ignores hidden pseudo-elements", () => {
    expect(
      classifyFocusIndicator(
        baseSample({
          before: {
            ...baseStyle({ backgroundColor: "rgb(42, 91, 215)" }),
            content: '"•"',
            opacity: 0,
            width: 8,
            height: 22,
          },
        }),
      ),
    ).toEqual({ visibleFocus: false, indicator: "none" });
  });
});

describe("summarizeAudit", () => {
  test("reports internal failures and missing metric keys while preserving partial data", () => {
    const summary = summarizeAudit({
      "walk.states.ask": { rest: {}, hover: {}, active: {} },
      "walk.failures": [{ test: "A6", step: "window sizes", error: "Timeout 30000ms" }],
    });
    expect(summary.status).toBe("failed");
    expect(summary.internalFailureCount).toBe(1);
    expect(summary.cases.A6).toMatchObject({
      status: "partial",
      partialData: true,
      presentKeys: ["walk.states.ask"],
    });
    expect(summary.cases.A6?.missingKeys).toContain("walk.size.900x560");
    expect(summary.cases.A6?.internalFailures).toHaveLength(1);
  });

  test("preserves blocked states alongside partial metrics and checks sample counts", () => {
    const summary = summarizeAudit({
      "speed.startup.cold": [
        { toInteractiveMs: 1000 },
        { toInteractiveMs: 1100 },
        { toInteractiveMs: 1050 },
      ],
      "speed.startup.warm": [{ toInteractiveMs: 900 }],
      "speed.startup.summary": { warmAnswerShownMedian: null },
      "audit.blocked": {
        B4: {
          reason: "Baseline document row missing",
          partial: { baselineDocs: 14 },
        },
      },
    });
    expect(summary.status).toBe("blocked");
    expect(summary.cases.B1).toMatchObject({
      status: "partial",
      partialData: true,
      validationErrors: [
        "speed.startup.warm has 1/3 samples",
        "speed.startup.summary missing numeric warmAnswerShownMedian",
        "speed.startup.summary missing readiness definition",
      ],
    });
    expect(summary.cases.B4).toMatchObject({
      status: "blocked",
      blockedReason: "Baseline document row missing",
      partialData: true,
    });
  });

  test("never turns known placeholder exclusions into a product contrast pass", () => {
    const summary = summarizeAudit({
      "walk.escape.claimCard": { closes: true },
      "walk.focus.exampleMind": [
        { step: 1, what: "button", visibleFocus: true, indicator: "outline 2px blue" },
      ],
      "walk.contrast": {
        "A01-first-run": {
          checked: 50,
          issues: [],
          exclusions: { placeholders: 2, disabled: 1 },
          placeholderExclusionsApplied: true,
        },
      },
    });
    expect(summary.status).toBe("complete");
    expect(summary.cases.A1?.partialData).toBe(false);
    expect(summary.contrast).toMatchObject({
      snapshots: 1,
      checked: 50,
      issues: 0,
      excludedPlaceholders: 2,
      excludedDisabled: 1,
      productContrastPass: false,
    });
    expect(summary.contrast.note).toContain("2 visible placeholder(s) excluded");
  });
});
