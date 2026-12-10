import { describe, expect, it } from "vitest";
import { runResultLimitProbe } from "../../eval/ownAiLive/resultLimitProbe";
import {
  buildProbeCases,
  DEFAULT_PROBE_SIZES,
  renderProbeMarkdown,
  scrubMachinePaths,
} from "../../eval/ownAiLive/resultLimitProbeCases";

describe("resultLimitProbe (#4339)", () => {
  it("builds exact-sized cases for english, numbers, and chinese across text and structured formats", () => {
    const cases = buildProbeCases();
    // 7 sizes x 2 formats for english & numbers (28) + 8 sizes (with 32kB) x 2 formats for chinese (16) = 44
    expect(cases).toHaveLength(44);
    for (const entry of cases) {
      expect(entry.payloadBytes).toBeLessThanOrEqual(entry.targetBytes);
      expect(entry.payloadBytes).toBeGreaterThanOrEqual(entry.targetBytes - 4);
      expect(entry.payloadJson).toContain(entry.payload.start);
      expect(entry.payloadJson).toContain(entry.payload.end);
    }
    const zh20k = cases.find((each) => each.caseId === "chinese-text-20k");
    const zh32k = cases.find((each) => each.caseId === "chinese-text-32k");
    expect(zh20k).toBeDefined();
    expect(zh32k).toBeDefined();
    // 20kB UTF-8 Chinese is under 10,000 chars, while 32kB UTF-8 Chinese exceeds 10,000 chars.
    expect(zh20k?.payloadChars ?? 0).toBeLessThan(8_500);
    expect(zh32k?.payloadChars ?? 0).toBeGreaterThan(10_500);
  });

  it("distinguishes text-only from text+structuredContent when the stand-in counts both", async () => {
    const summary = await runResultLimitProbe({
      dryRun: true,
      dryRunCutLimit: 18_000,
      dryRunCutUnit: "bytes",
      dryRunCountStructured: true,
      dryRunKeep: 10_000,
      sizes: DEFAULT_PROBE_SIZES,
      chineseExtraSizes: [],
      kinds: ["english", "numbers"],
      formats: ["text", "structured"],
      quiet: true,
    });

    const byKey = new Map(summary.boundaries.map((each) => [`${each.kind}:${each.format}`, each]));
    // Text-only stays whole up to 16kB and cuts at 20kB.
    expect(byKey.get("english:text")?.largestWhole?.payloadBytes).toBeGreaterThan(15_900);
    expect(byKey.get("english:text")?.smallestCut?.payloadBytes).toBeGreaterThan(19_900);
    // Structured doubles the payload, so 8kB (~16kB total) stays whole while 10kB (~20kB total) cuts.
    expect(byKey.get("english:structured")?.largestWhole?.payloadBytes).toBeLessThanOrEqual(8_000);
    expect(byKey.get("english:structured")?.smallestCut?.payloadBytes).toBeLessThanOrEqual(10_000);
    expect(byKey.get("english:structured")?.smallestCut?.keptPayloadBytes).toBeGreaterThan(9_000);

    const md = renderProbeMarkdown(summary);
    expect(md).toContain("english-structured-10k");
    expect(md).not.toContain("/tmp/fake-antigravity-spilled");
    expect(md).toContain("<path>");
  });

  it("distinguishes bytes from characters using the Chinese ladder", async () => {
    const summary = await runResultLimitProbe({
      dryRun: true,
      dryRunCutLimit: 10_000,
      dryRunCutUnit: "chars",
      dryRunCountStructured: false,
      dryRunKeep: 9_000,
      sizes: [8_000, 12_000, 20_000],
      chineseExtraSizes: [32_000],
      kinds: ["english", "chinese"],
      formats: ["text"],
      quiet: true,
    });

    const byKey = new Map(summary.boundaries.map((each) => [`${each.kind}:${each.format}`, each]));
    // Under a 10,000-character limit, English cuts at 12kB (~12k chars), while Chinese stays whole
    // at 20kB (~6.8k chars) and cuts at 32kB (~10.8k chars).
    expect(byKey.get("english:text")?.largestWhole?.caseId).toBe("english-text-8k");
    expect(byKey.get("english:text")?.smallestCut?.caseId).toBe("english-text-12k");
    expect(byKey.get("chinese:text")?.largestWhole?.caseId).toBe("chinese-text-20k");
    expect(byKey.get("chinese:text")?.smallestCut?.caseId).toBe("chinese-text-32k");
  });

  it("supports assert-bound mode: passes when whole and reports cut when over limit", async () => {
    const passSummary = await runResultLimitProbe({
      dryRun: true,
      mode: "assert-bound",
      maxBytes: 8_000,
      dryRunCutLimit: 20_000,
      dryRunCutUnit: "bytes",
      dryRunCountStructured: true,
      quiet: true,
    });
    expect(passSummary.results.every((each) => each.verdict === "whole")).toBe(true);

    const failSummary = await runResultLimitProbe({
      dryRun: true,
      mode: "assert-bound",
      maxBytes: 12_000,
      dryRunCutLimit: 20_000,
      dryRunCutUnit: "bytes",
      dryRunCountStructured: true,
      quiet: true,
    });
    expect(failSummary.results.every((each) => each.verdict === "cut")).toBe(true);
  });

  it("scrubs absolute machine paths from truncation notices", () => {
    expect(
      scrubMachinePaths("Output saved to /Users/alice/.antigravity/out/abc.txt and /tmp/run/x.txt"),
    ).toBe("Output saved to <path> and <path>");
  });
});
