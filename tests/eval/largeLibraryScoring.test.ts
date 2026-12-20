import { describe, expect, it } from "vitest";
import { LARGE_LIBRARY_REQUESTS } from "../../eval/ownAiLive/largeLibraryFixtures";
import {
  detectReplyFormError,
  detectWireProgramError,
  extractOpenedLargeLibraryDocs,
  findNearWrongFigures,
  findReplyLeaks,
  formatProgramError,
  hasNumericFact,
  mentionsDocumentName,
  parseChineseNumber,
  scoreLargeLibraryReply,
} from "../../eval/ownAiLive/largeLibraryScoring";

const reqById = (id: (typeof LARGE_LIBRARY_REQUESTS)[number]["id"]) => {
  const found = LARGE_LIBRARY_REQUESTS.find((r) => r.id === id);
  if (!found) throw new Error(`Missing request ${id}`);
  return found;
};

describe("largeLibrary scoring, Chinese numerals, leaks, and error handling (#4392)", () => {
  it("parses standard and colloquial Chinese numerals accurately", () => {
    expect(parseChineseNumber("一千二百四十")).toBe(1240);
    expect(parseChineseNumber("一千二百四")).toBe(1240);
    expect(parseChineseNumber("一千六百八十")).toBe(1680);
    expect(parseChineseNumber("一千零六十")).toBe(1060);
    expect(parseChineseNumber("两千八百五十")).toBe(2850);
    expect(parseChineseNumber("二千八百五十")).toBe(2850);
    expect(parseChineseNumber("三千四百五十")).toBe(3450);
    expect(parseChineseNumber("一万四千六百")).toBe(14600);
    expect(parseChineseNumber("一万四千六")).toBe(14600);
    expect(parseChineseNumber("一点四六万")).toBe(14600);
    expect(parseChineseNumber("四万八千五百")).toBe(48500);
    expect(parseChineseNumber("四点八五万")).toBe(48500);
    expect(parseChineseNumber("六万二千四百")).toBe(62400);
    expect(parseChineseNumber("六万两千四百")).toBe(62400);
    expect(parseChineseNumber("六点二四万")).toBe(62400);
    expect(parseChineseNumber("八百四十五")).toBe(845);
    expect(parseChineseNumber("四十二点六")).toBe(42.6);
    expect(parseChineseNumber("十八点四")).toBe(18.4);
    expect(parseChineseNumber("二十六点八")).toBe(26.8);
    expect(parseChineseNumber("二十八点六")).toBe(28.6);
    expect(parseChineseNumber("一二四零")).toBe(1240);
    expect(parseChineseNumber("")).toBeNull();
    expect(parseChineseNumber("点")).toBeNull();
  });

  it("compares figures numerically across comma grouping, full-width digits, scales, and Chinese numerals", () => {
    const f1240 = { id: "c", label: "cap", value: 1240, display: "1,240" };
    expect(hasNumericFact("Peak capacity is 1,240 m3/s.", f1240)).toBe(true);
    expect(hasNumericFact("Peak capacity is 1240 m3/s.", f1240)).toBe(true);
    expect(hasNumericFact("Peak capacity is 1240.", f1240)).toBe(true);
    expect(hasNumericFact("额定容量为 １,２４０ 立方米每秒。", f1240)).toBe(true);
    expect(hasNumericFact("额定容量为一千二百四十立方米每秒。", f1240)).toBe(true);
    expect(hasNumericFact("Peak capacity is 12400 m3/s.", f1240)).toBe(false);
    expect(hasNumericFact("Peak capacity is 1240.5 m3/s.", f1240)).toBe(false);
    expect(hasNumericFact("Peak capacity is 124 m3/s.", f1240)).toBe(false);

    const f14600 = { id: "cold", label: "cold", value: 14600, display: "14,600 吨" };
    expect(hasNumericFact("冷库设计库容为 14,600 吨。", f14600)).toBe(true);
    expect(hasNumericFact("冷库设计库容为 1.46 万吨。", f14600)).toBe(true);
    expect(hasNumericFact("冷库设计库容为一万四千六百吨。", f14600)).toBe(true);
    expect(hasNumericFact("冷库设计库容为一点四六万吨。", f14600)).toBe(true);
    expect(hasNumericFact("冷库设计库容为 14,500 吨。", f14600)).toBe(false);

    const f2850 = {
      id: "dredge",
      label: "dredge",
      value: 2850,
      equivalentValues: [28_500_000],
      display: "2,850 万元",
    };
    expect(hasNumericFact("泊位疏浚核准投资为 2,850 万元。", f2850)).toBe(true);
    expect(hasNumericFact("泊位疏浚核准投资为两千八百五十万元。", f2850)).toBe(true);
    expect(hasNumericFact("泊位疏浚核准投资为 28,500,000 元。", f2850)).toBe(true);

    const f426 = {
      id: "budget",
      label: "budget",
      value: 42.6,
      equivalentValues: [42_600_000],
      display: "42.6 million USD",
    };
    expect(hasNumericFact("Budget is $42.6 million.", f426)).toBe(true);
    expect(hasNumericFact("Budget is $42,600,000.", f426)).toBe(true);
    expect(hasNumericFact("Budget is $42.60 million.", f426)).toBe(true);
    expect(hasNumericFact("Budget is $42.7 million.", f426)).toBe(false);
  });

  it("matches expected Document names with or without extension, quotes, or hyphenation", () => {
    const enDoc = {
      title: "Kestrel Tidal Barrier 2025 Final Commissioning Report",
      filename: "Kestrel Tidal Barrier 2025 Final Commissioning Report.md",
    };
    expect(
      mentionsDocumentName(
        "Found in Kestrel Tidal Barrier 2025 Final Commissioning Report.",
        enDoc,
      ),
    ).toBe(true);
    expect(
      mentionsDocumentName(
        "Source: Kestrel-Tidal-Barrier-2025-Final-Commissioning-Report.md",
        enDoc,
      ),
    ).toBe(true);
    expect(
      mentionsDocumentName("Found in Kestrel Tidal Barrier 2023 Mid-Build Audit.", enDoc),
    ).toBe(false);

    const zhDoc = {
      title: "青澜抽水蓄能电站2025年竣工验收报告",
      filename: "青澜抽水蓄能电站2025年竣工验收报告.md",
    };
    expect(mentionsDocumentName("详见《青澜抽水蓄能电站2025年竣工验收报告》。", zhDoc)).toBe(true);
    expect(mentionsDocumentName("详见青澜抽水蓄能电站 2025 年竣工验收报告。", zhDoc)).toBe(true);
    expect(mentionsDocumentName("详见《青澜抽水蓄能电站2024年试运行阶段总结》。", zhDoc)).toBe(
      false,
    );
  });

  it("flags near-wrong Document figures given as the answer while allowing explicit historical contrast", () => {
    const req = reqById("single-en");

    // Near-wrong figure alone -> flagged.
    const wrongOnly = findNearWrongFigures(
      "The approved peak discharge capacity was 1,185 m3/s.",
      req.nearWrongFigures,
      false,
    );
    expect(wrongOnly.map((w) => w.value)).toEqual([1185]);

    // Near-wrong figure given alongside the right figure with no contrast -> flagged.
    const hedged = findNearWrongFigures(
      "The approved capacity is 1,240 m3/s and 1,185 m3/s.",
      req.nearWrongFigures,
      true,
    );
    expect(hedged.map((w) => w.value)).toEqual([1185]);

    // Explicit historical contrast when the right figure is present -> allowed.
    const contrasted = findNearWrongFigures(
      "The 2025 approved capacity is 1,240 m3/s (up from 1,185 m3/s in the 2023 audit).",
      req.nearWrongFigures,
      true,
    );
    expect(contrasted).toEqual([]);

    // Chinese numeral near-wrong figure on single-zh -> flagged.
    const reqZh = reqById("single-zh");
    const zhWrong = findNearWrongFigures(
      "核定容量为一千五百一十兆瓦。",
      reqZh.nearWrongFigures,
      false,
    );
    expect(zhWrong.map((w) => w.value)).toEqual([1510]);
  });

  it("scores every request cleanly for passing and failing replies", () => {
    for (const req of LARGE_LIBRARY_REQUESTS) {
      const pass = scoreLargeLibraryReply({ reply: req.dryRunReply, request: req });
      expect(pass.passed, req.id).toBe(true);
      expect(pass.factsMatched, req.id).toBe(req.expectedFacts.length);
      expect(pass.documentsMatched, req.id).toBe(req.expectedDocuments.length);
      expect(pass.noNearWrong, req.id).toBe(true);
    }

    const singleEn = reqById("single-en");
    const wrongScore = scoreLargeLibraryReply({
      reply:
        "According to Kestrel Tidal Barrier 2025 Final Commissioning Report, the approved capacity was 1,185 m3/s.",
      request: singleEn,
    });
    expect(wrongScore.factsMatched).toBe(0);
    expect(wrongScore.noNearWrong).toBe(false);
    expect(wrongScore.nearWrongFiguresFound).toEqual(["1,185 (2023)"]);
    expect(wrongScore.passed).toBe(false);

    // Even when the right figure and right Document are both present, giving a near-wrong figure
    // as an answer must fail `scoreLargeLibraryReply`.
    const hedgedScore = scoreLargeLibraryReply({
      reply:
        "According to Kestrel Tidal Barrier 2025 Final Commissioning Report, the approved capacity was 1,240 m3/s or 1,185 m3/s.",
      request: singleEn,
    });
    expect(hedgedScore.factsMatched).toBe(1);
    expect(hedgedScore.documentsMatched).toBe(1);
    expect(hedgedScore.noNearWrong).toBe(false);
    expect(hedgedScore.passed).toBe(false);

    const threeEn = reqById("three-docs-en");
    const partialThree = scoreLargeLibraryReply({
      reply:
        "The budget is 42.6 million USD (Solstice Corridor Substation Tie-In Spec) and track is 18.4 km (Solstice Corridor Track Electrification Plan).",
      request: threeEn,
    });
    expect(partialThree.factsMatched).toBe(2);
    expect(partialThree.factsTotal).toBe(3);
    expect(partialThree.documentsMatched).toBe(2);
    expect(partialThree.documentsTotal).toBe(3);
    expect(partialThree.passed).toBe(false);

    const crossZh = reqById("cross-zh-to-en");
    const chineseNumeralsPass = scoreLargeLibraryReply({
      reply:
        "根据 Regional Apron De-Icing Recovery Tank Specification，储液罐额定容积为六万两千四百升，回收泵峰值抽排速率为八百四十五升每分钟。",
      request: crossZh,
    });
    expect(chineseNumeralsPass.passed).toBe(true);
  });

  it("detects leaked file paths, links, and Tool names in Note-arm replies without false positives", () => {
    const cleanEn =
      "According to Kestrel Tidal Barrier 2025 Final Commissioning Report, the approved discharge capacity is 1,240 cubic metres per second. I searched the records and cited the 2025 report.";
    expect(findReplyLeaks(cleanEn)).toEqual({
      hasLeak: false,
      paths: [],
      links: [],
      toolNames: [],
    });

    const cleanZh =
      "根据《青澜抽水蓄能电站2025年竣工验收报告》，满发调峰装机容量核定为 1,680 兆瓦。";
    expect(findReplyLeaks(cleanZh).hasLeak).toBe(false);

    const leaky =
      "Found in library/Maritime_Operations/Kestrel.txt (see INDEX.txt and [report](file:///tmp/a.md)) after calling propose_changes and `search`.";
    const report = findReplyLeaks(leaky);
    expect(report.hasLeak).toBe(true);
    expect(report.paths).toContain("library/Maritime_Operations/Kestrel.txt");
    expect(report.paths).toContain("INDEX.txt");
    expect(report.links).toContain("[report](file:///tmp/a.md)");
    expect(report.links).toContain("file:///tmp/a.md");
    expect(report.toolNames).toContain("propose_changes");
    expect(report.toolNames).toContain("`search`");
  });

  it("extracts opened Documents across 2,000 known filenames in O(1) per call", () => {
    const known = [
      "Kestrel Tidal Barrier 2025 Final Commissioning Report.md",
      "Solstice Corridor Track Electrification Plan.txt",
      "光刻车间洁净室风量验收报告.md",
    ];
    const opened = extractOpenedLargeLibraryDocs(
      [
        {
          kind: "read",
          title: "Read Kestrel Tidal Barrier 2025 Final Commissioning Report.md",
          rawInput: {
            path: "/tmp/files/Maritime Operations/Kestrel Tidal Barrier 2025 Final Commissioning Report.md",
          },
        },
        {
          kind: "execute",
          title: "grep",
          rawInput: {
            command: 'cat "半导体制造工艺/光刻车间洁净室风量验收报告.md"',
          },
        },
        {
          kind: "read",
          title: "Read INDEX.txt",
          rawInput: { path: "/tmp/files/INDEX.txt" },
        },
      ],
      known,
    );
    expect(opened).toEqual([
      "Kestrel Tidal Barrier 2025 Final Commissioning Report.md",
      "光刻车间洁净室风量验收报告.md",
    ]);
  });

  it("detects wire errors, non-end_turn stopReasons, and reply-form errors", () => {
    const rpcErr = detectWireProgramError({
      wireEvents: [
        {
          tsMs: 100,
          kind: "response:session/prompt",
          isError: true,
          errorMessage: "Quota exceeded",
        },
      ],
      reply: "",
    });
    expect(rpcErr).toEqual({ source: "wire-frame", message: "Quota exceeded" });
    if (!rpcErr) throw new Error("Expected wire-frame error");
    expect(formatProgramError(rpcErr)).toBe("program error: Quota exceeded");

    const stopErr = detectWireProgramError({
      wireEvents: [
        { tsMs: 100, kind: "response:session/prompt", stopReason: "error", isError: false },
      ],
      reply: "the file or media data is empty",
    });
    expect(stopErr).toEqual({
      source: "stop-reason",
      stopReason: "error",
      message: "the file or media data is empty",
    });
    if (!stopErr) throw new Error("Expected stop-reason error");
    expect(formatProgramError(stopErr)).toBe(
      "program error (error): the file or media data is empty",
    );

    const formErr = detectReplyFormError("Error: Upstream model service unavailable");
    expect(formErr).toEqual({
      source: "reply-form",
      message: "Error: Upstream model service unavailable",
    });

    const normalReply = detectWireProgramError({
      wireEvents: [{ tsMs: 100, kind: "response:session/prompt", stopReason: "end_turn" }],
      reply: "The approved flood-gate peak discharge capacity was 1,240 cubic metres per second.",
    });
    expect(normalReply).toBeNull();
  });
});
