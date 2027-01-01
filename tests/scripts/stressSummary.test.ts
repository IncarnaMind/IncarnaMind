import { describe, expect, test } from "vitest";
import {
  parsePlaywrightCounts,
  renderStressSummary,
  rowsFromNeeds,
} from "../../scripts/stressSummary";

describe("parsePlaywrightCounts", () => {
  test("parses passed, failed, skipped counts and closing duration from Playwright list output", () => {
    const log = [
      "Running 10 tests using 1 worker",
      "  ✓  1 meetingsCore.stress.ts:72:5 › M1-scripted (12.1s)",
      "  ✘  2 meetingsCore.stress.ts:200:5 › M2-real (45.2s)",
      "  1 failed",
      "    meetingsCore.stress.ts:200:5 › M2-real",
      "  1 skipped",
      "  8 passed (9.4m)",
    ].join("\n");
    expect(parsePlaywrightCounts(log)).toEqual({
      passed: 8,
      failed: 1,
      skipped: 1,
      duration: "9.4m",
    });
  });

  test("strips ANSI escapes and handles a clean green run", () => {
    const log = "\u001b[32m  5 passed\u001b[39m (1.4m)\n";
    expect(parsePlaywrightCounts(log)).toEqual({
      passed: 5,
      failed: 0,
      skipped: 0,
      duration: "1.4m",
    });
  });
});

describe("rowsFromNeeds and renderStressSummary", () => {
  test("shows the long-day matrix result without inventing its test counts", () => {
    const rows = rowsFromNeeds({ "stress-long-day": { result: "failure" } });
    const md = renderStressSummary(rows);
    expect(md).toContain("| `stress:long-day` | failure | — | — | — | — |");
    expect(md).toContain("| **Total** | — | **—** | **—** | **—** | — |");
  });

  test("omits skipped suites, keeps active suites in order, and renders totals", () => {
    const rows = rowsFromNeeds({
      "stress-window": {
        result: "success",
        outputs: { passed: "5", failed: "0", skipped: "0", duration: "1.4m" },
      },
      "stress-note": {
        result: "failure",
        outputs: { passed: "10", failed: "1", skipped: "0", duration: "4.1m" },
      },
      "stress-meetings-duration": {
        result: "skipped",
      },
    });
    expect(rows).toHaveLength(2);
    const md = renderStressSummary(rows);
    expect(md).toContain("| `stress:window` | success | 5 | 0 | 0 | 1.4m |");
    expect(md).toContain("| `stress:note` | failure | 10 | 1 | 0 | 4.1m |");
    expect(md).not.toContain("stress:meetings:duration");
    expect(md).toContain("| **Total** | — | **15** | **1** | **0** | — |");
  });
});
