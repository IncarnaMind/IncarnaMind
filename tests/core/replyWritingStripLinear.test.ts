/**
 * Linear-time work-count and prefix-shape parity tests for `stripWrittenSegments` (#4392,
 * follow-up 1 of #4431): verifies that a 30,000-character writing grown 1 character at a time
 * with trailing never-streamed words on the same line does O(N) character comparisons (never
 * O(N^2)), while preserving identical results across every prefix shape (prose equal to an
 * earlier prefix, one-character prefix, word prefix, same sentence said and written, Chinese
 * without spaces, multi-line splitGrow, and trailing-word shapes).
 */
import { describe, expect, it } from "vitest";
import { type StripWorkStats, stripWrittenSegments } from "../../src/core/agents/replyWritingStrip";
import type { ReplySegment } from "../../src/core/agents/replyWritingTypes";

const GLUE_PUNCT = /[\s：:，,。！？；—\-(（[]/;

/** Pre-change quadratic implementation kept here as a differential oracle on small shapes. */
function referenceStripWrittenSegments(reply: string, segments: readonly ReplySegment[]): string {
  const raw = reply.trim();
  if (raw === "") return "";
  const nonEmpty = segments
    .map((seg) => ({
      kind: seg.kind,
      text: seg.text.trim(),
      parts: (seg.parts ?? []).filter((each) => each.text.trim() !== ""),
    }))
    .filter((seg) => seg.text !== "");
  const lastWriteIdx = nonEmpty.findLastIndex((seg) => seg.kind === "writing");
  if (lastWriteIdx === -1) return raw;
  const allProse = nonEmpty.filter((seg) => seg.kind === "prose").map((seg) => seg.text);
  const postProse = nonEmpty
    .slice(lastWriteIdx + 1)
    .filter((seg) => seg.kind === "prose")
    .map((seg) => seg.text);
  const matchesJoined = (parts: readonly string[]) =>
    parts.length > 0 &&
    (raw === parts.join("\n\n") ||
      raw === parts.join("\n") ||
      raw === parts.join(" ") ||
      raw === parts.join(""));
  if (
    matchesJoined(allProse) ||
    (postProse.length > 0 && (raw === postProse.at(-1) || matchesJoined(postProse)))
  ) {
    return raw;
  }

  const findWrittenRange = (
    text: string,
    target: string,
    pos: number,
    nextProse: string | null,
  ) => {
    let searchFrom = pos;
    while (searchFrom <= text.length) {
      const idx = text.indexOf(target, searchFrom);
      if (idx === -1) break;
      const endIdx = idx + target.length;
      const immediatelyAfterAnchor = text.slice(pos, idx).trim() === "";
      const lineOrEndBefore = idx === 0 || text[idx - 1] === "\n";
      const lineOrEndAfter = endIdx === text.length || text[endIdx] === "\n";
      const followedByNextProse =
        nextProse !== null && text.slice(endIdx).trimStart().startsWith(nextProse);
      const beforeOk =
        lineOrEndBefore ||
        immediatelyAfterAnchor ||
        (followedByNextProse && (pos > 0 || GLUE_PUNCT.test(text[idx - 1] ?? "")));
      const afterOk =
        lineOrEndAfter ||
        (followedByNextProse && !(nextProse !== null && text.slice(idx).startsWith(nextProse)));
      if (beforeOk && afterOk) return { start: idx, end: endIdx };
      searchFrom = idx + 1;
    }
    return null;
  };

  let pos = 0;
  const removals: { start: number; end: number }[] = [];
  for (let i = 0; i < nonEmpty.length; i += 1) {
    const seg = nonEmpty[i];
    if (!seg) continue;
    if (seg.kind === "prose") {
      const idx = raw.indexOf(seg.text, pos);
      if (idx !== -1) pos = idx + seg.text.length;
      continue;
    }
    const nextProse = nonEmpty.slice(i + 1).find((each) => each.kind === "prose")?.text ?? null;
    const hasPrefixes = seg.parts.some((each) => (each.prefixLengths?.length ?? 0) > 0);
    const whole = findWrittenRange(raw, seg.text, pos, nextProse);
    if (whole && (!hasPrefixes || raw.slice(pos, whole.start).trim() === "")) {
      removals.push(whole);
      pos = whole.end;
      continue;
    }
    for (const part of seg.parts) {
      const finalText = part.text.trim();
      if (finalText === "") continue;
      const direct = findWrittenRange(raw, finalText, pos, nextProse);
      const partHasPrefixes = (part.prefixLengths?.length ?? 0) > 0;
      if (direct && (!partHasPrefixes || raw.slice(pos, direct.start).trim() === "")) {
        removals.push(direct);
        pos = direct.end;
        continue;
      }
      const cands: string[] = [];
      for (const len of part.prefixLengths ?? []) {
        const snap = part.text.slice(0, len).trim();
        if (snap !== "" && snap !== cands.at(-1)) cands.push(snap);
      }
      if (finalText !== cands.at(-1)) cands.push(finalText);
      const first = cands[0];
      if (first === undefined || raw.indexOf(first, pos) === -1) continue;
      let cursor = pos;
      const maxPrefixStart = direct ? direct.start : Number.POSITIVE_INFINITY;
      for (let k = 0; k < cands.length; k += 1) {
        const cand = cands[k];
        if (cand === undefined) continue;
        const isFinal = k === cands.length - 1;
        const range = findWrittenRange(raw, cand, cursor, nextProse);
        if (!range || (!isFinal && range.start >= maxPrefixStart)) continue;
        if (!isFinal) {
          let shadowed = false;
          for (let j = cands.length - 1; j > k; j -= 1) {
            const longer = cands[j];
            if (
              longer !== undefined &&
              raw.startsWith(longer, range.start) &&
              findWrittenRange(raw, longer, range.start, nextProse)?.start === range.start
            ) {
              shadowed = true;
              break;
            }
          }
          if (shadowed) continue;
        }
        removals.push(range);
        cursor = range.end;
      }
      pos = cursor;
    }
  }
  if (removals.length === 0) return raw;
  let out = raw;
  for (let i = removals.length - 1; i >= 0; i -= 1) {
    const range = removals[i];
    if (!range) continue;
    const before = out.slice(0, range.start);
    const after = out.slice(range.end);
    if (before.trim() === "") out = after.replace(/^\s+/, "");
    else if (after.trim() === "") out = before.replace(/\s+$/, "");
    else if (before.endsWith("\n") || after.startsWith("\n")) {
      const sep =
        before.endsWith("\n\n") ||
        after.startsWith("\n\n") ||
        (before.endsWith("\n") && after.startsWith("\n"))
          ? "\n\n"
          : "\n";
      out = `${before.replace(/\n+$/, "")}${sep}${after.replace(/^\n+/, "")}`;
    } else {
      out = `${before}${after}`;
    }
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

const oneByOnePrefixes = (len: number): number[] =>
  Array.from({ length: Math.max(0, len - 1) }, (_, idx) => idx + 1);

describe("stripWrittenSegments linear work bound and prefix-shape parity (#4392)", () => {
  // protects=removing a 30,000-character writing grown 1 character at a time when the final reply appends never-streamed words on the same line does linear character comparisons (small constant times 30,000), including on repeated-character and multi-line inputs; fails_when=stripWrittenSegments searches or slices every prefix snapshot quadratically
  it("does linear character comparisons on 30,000 characters grown 1 at a time with trailing words", () => {
    const buildText = (len: number) =>
      "Harbour ferry schedules and tonnage reports for the quarter. "
        .repeat(Math.ceil(len / 61))
        .slice(0, len);

    const runTrailing = (len: number) => {
      const writing = buildText(len).trimEnd();
      const raw = `${writing} words never streamed on the same line.`;
      const segments: ReplySegment[] = [
        {
          kind: "writing",
          text: writing,
          parts: [{ text: writing, prefixLengths: oneByOnePrefixes(writing.length) }],
        },
      ];
      const stats: StripWorkStats = { comparisons: 0 };
      const out = stripWrittenSegments(raw, segments, stats);
      expect(out).toBe(raw);
      return { rawLen: raw.length, comparisons: stats.comparisons };
    };

    const small = runTrailing(3_000);
    const large = runTrailing(30_000);
    expect(large.comparisons).toBeLessThanOrEqual(6 * large.rawLen);
    expect(large.comparisons / Math.max(1, small.comparisons)).toBeLessThanOrEqual(12);

    // Adversarial all-identical characters grown 1 at a time with trailing words stays strictly linear.
    const repeated = "a".repeat(30_000);
    const repeatedRaw = `${repeated} never streamed`;
    const repeatedStats: StripWorkStats = { comparisons: 0 };
    const repeatedOut = stripWrittenSegments(
      repeatedRaw,
      [
        {
          kind: "writing",
          text: repeated,
          parts: [{ text: repeated, prefixLengths: oneByOnePrefixes(repeated.length) }],
        },
      ],
      repeatedStats,
    );
    expect(repeatedOut).toBe(repeatedRaw);
    expect(repeatedStats.comparisons).toBeLessThanOrEqual(6 * repeatedRaw.length);

    // Multi-line 30,000-character writing with trailing words on its last line strips only the earlier line.
    const line1 = buildText(15_000).trimEnd();
    const line2 = buildText(15_000).trimEnd();
    const multiWriting = `${line1}\n${line2}`;
    const multiRaw = `${multiWriting} trailing never streamed`;
    const multiStats: StripWorkStats = { comparisons: 0 };
    const multiOut = stripWrittenSegments(
      multiRaw,
      [
        {
          kind: "writing",
          text: multiWriting,
          parts: [{ text: multiWriting, prefixLengths: oneByOnePrefixes(multiWriting.length) }],
        },
      ],
      multiStats,
    );
    expect(multiOut).toBe(`${line2} trailing never streamed`);
    expect(multiStats.comparisons).toBeLessThanOrEqual(6 * multiRaw.length);

    // With trailing nextProse that does not match at the end of the writing, work still stays linear.
    const proseRaw = `${buildText(30_000).trimEnd()} extra text.\n\nFinal note.`;
    const proseWriting = buildText(30_000).trimEnd();
    const proseStats: StripWorkStats = { comparisons: 0 };
    const proseOut = stripWrittenSegments(
      proseRaw,
      [
        {
          kind: "writing",
          text: proseWriting,
          parts: [{ text: proseWriting, prefixLengths: oneByOnePrefixes(proseWriting.length) }],
        },
        { kind: "prose", text: "Final note." },
      ],
      proseStats,
    );
    expect(proseOut).toBe(proseRaw);
    expect(proseStats.comparisons).toBeLessThanOrEqual(10 * proseRaw.length);
  });

  // protects=a writing that matches at every position of a reply of equal letters, followed by long prose of the same letters, checks the prose once per window, not once per candidate; fails_when=every candidate match compares the whole next prose again
  it("compares the next prose once per window when the writing matches everywhere", () => {
    const run = (len: number) => {
      const raw = "a".repeat(len);
      const segments: ReplySegment[] = [
        { kind: "writing", text: "a".repeat(100) },
        { kind: "prose", text: "a".repeat(len / 2) },
      ];
      const stats: StripWorkStats = { comparisons: 0 };
      expect(stripWrittenSegments(raw, segments, stats)).toBe(
        referenceStripWrittenSegments(raw, segments),
      );
      return stats.comparisons;
    };
    const small = run(8_000);
    const large = run(16_000);
    expect(large).toBeLessThanOrEqual(20 * 16_000);
    expect(large / small).toBeLessThanOrEqual(3);
  });

  // protects=every prefix shape from the #4431 review (prose equal to earlier prefix, 1-char prefix, word prefix, same sentence said and written, Chinese without spaces, multi-line splitGrow, glue punctuation, leading/trailing whitespace, multi-part) produces identical output to the reference algorithm and never drops words said outside the writing; fails_when=linear matcher diverges on any boundary or drops prose
  it("matches the reference behaviour across all 14+ prefix shapes and never drops prose", () => {
    interface ShapeCase {
      name: string;
      reply: string;
      segments: ReplySegment[];
      expected: string;
    }

    const cases: ShapeCase[] = [
      {
        name: "1. prose before writing equals earlier prefix of writing",
        reply: "Closing\n\nClosing part one.",
        segments: [
          { kind: "prose", text: "Closing" },
          {
            kind: "writing",
            text: "Closing part one.",
            parts: [{ text: "Closing part one.", prefixLengths: [7] }],
          },
        ],
        expected: "Closing",
      },
      {
        name: "2. prose after writing equals earlier prefix of writing",
        reply: "Closing part one.\n\nClosing",
        segments: [
          {
            kind: "writing",
            text: "Closing part one.",
            parts: [{ text: "Closing part one.", prefixLengths: [7] }],
          },
          { kind: "prose", text: "Closing" },
        ],
        expected: "Closing",
      },
      {
        name: "3. unrecorded intro + writing + prose after equal to earlier prefix",
        reply: "Intro.\n\nClosing part one.\n\nClosing",
        segments: [
          {
            kind: "writing",
            text: "Closing part one.",
            parts: [{ text: "Closing part one.", prefixLengths: [7] }],
          },
          { kind: "prose", text: "Closing" },
        ],
        expected: "Intro.\n\nClosing",
      },
      {
        name: "4. one-character prefix does not strip prose line starting with that character",
        reply: "A note about ferries.\n\nAlpha beta.",
        segments: [
          { kind: "prose", text: "A note about ferries." },
          {
            kind: "writing",
            text: "Alpha beta.",
            parts: [{ text: "Alpha beta.", prefixLengths: [1, 2, 3, 4, 5] }],
          },
        ],
        expected: "A note about ferries.",
      },
      {
        name: "5. one-character standalone prose before writing stays intact",
        reply: "A\n\nAlpha beta.",
        segments: [
          { kind: "prose", text: "A" },
          {
            kind: "writing",
            text: "Alpha beta.",
            parts: [{ text: "Alpha beta.", prefixLengths: [1, 5] }],
          },
        ],
        expected: "A",
      },
      {
        name: "6. one-character standalone prose after writing stays intact",
        reply: "Alpha beta.\n\nA",
        segments: [
          {
            kind: "writing",
            text: "Alpha beta.",
            parts: [{ text: "Alpha beta.", prefixLengths: [1, 5] }],
          },
          { kind: "prose", text: "A" },
        ],
        expected: "A",
      },
      {
        name: "7. word prefix inside another sentence before writing stays intact",
        reply: "The harbour report is ready.\n\nThe summary covers Q4.",
        segments: [
          { kind: "prose", text: "The harbour report is ready." },
          {
            kind: "writing",
            text: "The summary covers Q4.",
            parts: [{ text: "The summary covers Q4.", prefixLengths: [3, 11] }],
          },
        ],
        expected: "The harbour report is ready.",
      },
      {
        name: "8. word prefix standalone as prose after writing stays intact",
        reply: "The summary covers Q4.\n\nThe",
        segments: [
          {
            kind: "writing",
            text: "The summary covers Q4.",
            parts: [{ text: "The summary covers Q4.", prefixLengths: [3, 11] }],
          },
          { kind: "prose", text: "The" },
        ],
        expected: "The",
      },
      {
        name: "9. same sentence said before start_writing and then written (joined twice)",
        reply: "The report is ready.\n\nThe report is ready.",
        segments: [
          { kind: "prose", text: "The report is ready." },
          {
            kind: "writing",
            text: "The report is ready.",
            parts: [{ text: "The report is ready.", prefixLengths: [3, 10] }],
          },
        ],
        expected: "The report is ready.",
      },
      {
        name: "10. same sentence said before start_writing and echoed once",
        reply: "The report is ready.",
        segments: [
          { kind: "prose", text: "The report is ready." },
          {
            kind: "writing",
            text: "The report is ready.",
            parts: [{ text: "The report is ready.", prefixLengths: [3, 10] }],
          },
        ],
        expected: "The report is ready.",
      },
      {
        name: "11. same sentence written and then repeated as closing prose",
        reply: "The report is ready.\n\nThe report is ready.",
        segments: [
          {
            kind: "writing",
            text: "The report is ready.",
            parts: [{ text: "The report is ready.", prefixLengths: [3, 10] }],
          },
          { kind: "prose", text: "The report is ready." },
        ],
        expected: "The report is ready.",
      },
      {
        name: "12. Chinese without spaces (pre + writing + post glued)",
        reply: "我写好了：渡轮全年运送了乘客。请查看。",
        segments: [
          { kind: "prose", text: "我写好了：" },
          {
            kind: "writing",
            text: "渡轮全年运送了乘客。",
            parts: [{ text: "渡轮全年运送了乘客。", prefixLengths: [2, 4, 7] }],
          },
          { kind: "prose", text: "请查看。" },
        ],
        expected: "我写好了：请查看。",
      },
      {
        name: "13. Chinese without spaces with splitGrow earlier snapshot",
        reply: "我写好了：渡轮全年\n\n渡轮全年运送了乘客。请查看。",
        segments: [
          { kind: "prose", text: "我写好了：" },
          {
            kind: "writing",
            text: "渡轮全年运送了乘客。",
            parts: [{ text: "渡轮全年运送了乘客。", prefixLengths: [2, 4] }],
          },
          { kind: "prose", text: "请查看。" },
        ],
        expected: "我写好了：\n\n请查看。",
      },
      {
        name: "14. Chinese prose after writing equals an earlier prefix without spaces",
        reply: "渡轮全年运送了乘客。\n\n渡轮全年",
        segments: [
          {
            kind: "writing",
            text: "渡轮全年运送了乘客。",
            parts: [{ text: "渡轮全年运送了乘客。", prefixLengths: [2, 4] }],
          },
          { kind: "prose", text: "渡轮全年" },
        ],
        expected: "渡轮全年",
      },
      {
        name: "15. multi-line writing followed by prose equal to first line",
        reply: "Intro.\n\nLine one\nLine two\n\nLine one",
        segments: [
          {
            kind: "writing",
            text: "Line one\nLine two",
            parts: [{ text: "Line one\nLine two", prefixLengths: [8] }],
          },
          { kind: "prose", text: "Line one" },
        ],
        expected: "Intro.\n\nLine one",
      },
      {
        name: "16. multi-line three-step splitGrow removes every earlier snapshot",
        reply: "Pre.\n\nLine 1\n\nLine 1\nLine 2\n\nLine 1\nLine 2\nLine 3",
        segments: [
          { kind: "prose", text: "Pre." },
          {
            kind: "writing",
            text: "Line 1\nLine 2\nLine 3",
            parts: [{ text: "Line 1\nLine 2\nLine 3", prefixLengths: [6, 13] }],
          },
        ],
        expected: "Pre.",
      },
      {
        name: "17. glue punctuation before writing glued to nextProse",
        reply: "Summary:Writing body.Closing.",
        segments: [
          {
            kind: "writing",
            text: "Writing body.",
            parts: [{ text: "Writing body.", prefixLengths: [7] }],
          },
          { kind: "prose", text: "Closing." },
        ],
        expected: "Summary:Closing.",
      },
      {
        name: "18. part text with leading/trailing whitespace and prefixes in whitespace",
        reply: "Intro.\n\nDraft one\n\nDraft one and two.",
        segments: [
          { kind: "prose", text: "Intro." },
          {
            kind: "writing",
            text: "  Draft one and two.  ",
            parts: [{ text: "  Draft one and two.  ", prefixLengths: [1, 2, 11, 12] }],
          },
        ],
        expected: "Intro.",
      },
      {
        name: "19. multi-part writing where second part grew with splitGrow",
        reply: "Pre.\n\nFirst part.\n\nSecond half\n\nSecond half finished.\n\nPost.",
        segments: [
          { kind: "prose", text: "Pre." },
          {
            kind: "writing",
            text: "First part.\n\nSecond half finished.",
            parts: [
              { text: "First part." },
              { text: "Second half finished.", prefixLengths: [6, 11] },
            ],
          },
          { kind: "prose", text: "Post." },
        ],
        expected: "Pre.\n\nPost.",
      },
      {
        name: "20. trailing never-streamed words on single line leaves reply untouched",
        reply: "Closing part one and part two. Extra words.",
        segments: [
          {
            kind: "writing",
            text: "Closing part one and part two.",
            parts: [{ text: "Closing part one and part two.", prefixLengths: [7, 16, 20] }],
          },
        ],
        expected: "Closing part one and part two. Extra words.",
      },
    ];

    for (const tc of cases) {
      const refOut = referenceStripWrittenSegments(tc.reply, tc.segments);
      const fastOut = stripWrittenSegments(tc.reply, tc.segments);
      expect(fastOut, `${tc.name} (expected)`).toBe(tc.expected);
      expect(fastOut, `${tc.name} (vs reference)`).toBe(refOut);
    }
  });

  // protects=removing many writings or said parts in one reply scales linearly (200 vs 2,000) in character comparisons and keeps exact splice parity with the reference implementation; fails_when=scanning or splicing grows quadratically with the number of writings or said parts
  it("scales linearly across 200 and 2,000 writings, said parts, and alternating parts with reference splice parity", () => {
    const buildWritings = (count: number) => {
      const segments: ReplySegment[] = [];
      const lines: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const w = `Written paragraph ${i} with enough words for the harbour brief.`;
        segments.push({ kind: "writing", text: w, parts: [{ text: w }] });
        lines.push(w);
      }
      segments.push({ kind: "prose", text: "Done." });
      lines.push("Done.");
      return { raw: lines.join("\n\n"), segments };
    };

    const buildSaid = (count: number) => {
      const segments: ReplySegment[] = [];
      const lines: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const p = `Said part ${i} explaining the ferry schedule.`;
        segments.push({ kind: "prose", text: p });
        lines.push(p);
      }
      const w = "Final written section.";
      segments.push({ kind: "writing", text: w, parts: [{ text: w }] });
      lines.push(w);
      return { raw: lines.join("\n\n"), segments };
    };

    const buildAlternating = (count: number) => {
      const segments: ReplySegment[] = [];
      const lines: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const p = `Said ${i}.`;
        const w = `Written ${i} paragraph text.`;
        segments.push(
          { kind: "prose", text: p },
          { kind: "writing", text: w, parts: [{ text: w }] },
        );
        lines.push(p, w);
      }
      return { raw: lines.join("\n\n"), segments };
    };

    const measure = (raw: string, segments: ReplySegment[]) => {
      const stats: StripWorkStats = { comparisons: 0 };
      const out = stripWrittenSegments(raw, segments, stats);
      return { out, comparisons: stats.comparisons, rawLen: raw.length };
    };

    const w200 = buildWritings(200);
    const w2000 = buildWritings(2_000);
    const wSmall = measure(w200.raw, w200.segments);
    const wLarge = measure(w2000.raw, w2000.segments);
    expect(wSmall.out).toBe("Done.");
    expect(wLarge.out).toBe("Done.");
    expect(wLarge.comparisons).toBeLessThanOrEqual(4 * wLarge.rawLen);
    expect(wLarge.comparisons / Math.max(1, wSmall.comparisons)).toBeLessThanOrEqual(15);

    const s200 = buildSaid(200);
    const s2000 = buildSaid(2_000);
    const sSmall = measure(s200.raw, s200.segments);
    const sLarge = measure(s2000.raw, s2000.segments);
    expect(sLarge.out).not.toContain("Final written section.");
    expect(sLarge.out).toContain("Said part 199 explaining the ferry schedule.");
    expect(sLarge.comparisons).toBeLessThanOrEqual(4 * sLarge.rawLen);
    expect(sLarge.comparisons / Math.max(1, sSmall.comparisons)).toBeLessThanOrEqual(15);

    const a200 = buildAlternating(200);
    const a2000 = buildAlternating(2_000);
    const aSmall = measure(a200.raw, a200.segments);
    const aLarge = measure(a2000.raw, a2000.segments);
    expect(aLarge.out).not.toContain("Written 0 paragraph text.");
    expect(aLarge.out).toContain("Said 1999.");
    expect(aLarge.comparisons).toBeLessThanOrEqual(4 * aLarge.rawLen);
    expect(aLarge.comparisons / Math.max(1, aSmall.comparisons)).toBeLessThanOrEqual(15);

    // Multi-removal separator parity across mixed newline/space boundaries against the reference.
    const seps = ["", " ", "\n", "\n\n", "\n\n\n", " \n ", " \n", "\n "];
    for (const sepA of seps) {
      for (const sepB of seps) {
        const reply = `Start.${sepA}WriteOne.${sepB}WriteTwo.${sepA}Middle.${sepB}WriteThree.${sepA}End.`;
        const segments: ReplySegment[] = [
          { kind: "prose", text: "Start." },
          { kind: "writing", text: "WriteOne.", parts: [{ text: "WriteOne." }] },
          { kind: "writing", text: "WriteTwo.", parts: [{ text: "WriteTwo." }] },
          { kind: "prose", text: "Middle." },
          { kind: "writing", text: "WriteThree.", parts: [{ text: "WriteThree." }] },
          { kind: "prose", text: "End." },
        ];
        expect(stripWrittenSegments(reply, segments)).toBe(
          referenceStripWrittenSegments(reply, segments),
        );
        const leadingRemoved = `${sepA}WriteOne.${sepB}WriteTwo.${sepA}End.${sepB}`;
        const leadingSegments: ReplySegment[] = [
          { kind: "writing", text: "WriteOne.", parts: [{ text: "WriteOne." }] },
          { kind: "writing", text: "WriteTwo.", parts: [{ text: "WriteTwo." }] },
          { kind: "prose", text: "End." },
        ];
        expect(stripWrittenSegments(leadingRemoved, leadingSegments)).toBe(
          referenceStripWrittenSegments(leadingRemoved, leadingSegments),
        );
      }
    }
  });

  // protects=bounded-window direct matching in replyWritingSplice.ts (512-char window) and substring search in replyWritingMatch.ts (256-char window) find matches that cross the window boundary at every overlap offset, including the exact `scanEnd - targetLen + 1` seam; fails_when=an off-by-one in the window overlap misses a boundary-crossing writing or said part
  it("finds matches crossing the 512-character direct-match window and 256-character substring window boundaries", () => {
    const target = "Boundary writing body.";
    const targetLen = target.length;
    // Direct-match window starts at 512 chars (window 1: [0, 512), window 2: [512 - L + 1, ...)).
    // Check every start offset across the first and second window boundaries (512 and 512 + 1024).
    const directOffsets = [
      512 - targetLen,
      512 - targetLen + 1,
      512 - targetLen + 2,
      512 - 1,
      512,
      512 + 1,
      512 - targetLen + 1 + 1024 - targetLen,
      512 - targetLen + 1 + 1024 - targetLen + 1,
    ];
    for (const startIdx of directOffsets) {
      // `startIdx - 1` is `\n` so the target begins on a line boundary; no prose segment before it so pos = 0.
      const prefix = `${"x".repeat(startIdx - 1)}\n`;
      const raw = `${prefix}${target}\n\nClosing line.`;
      const segments: ReplySegment[] = [
        { kind: "writing", text: target, parts: [{ text: target }] },
        { kind: "prose", text: "Closing line." },
      ];
      const expected = referenceStripWrittenSegments(raw, segments);
      expect(stripWrittenSegments(raw, segments), `direct offset ${startIdx}`).toBe(expected);
      expect(
        stripWrittenSegments(raw, segments, { comparisons: 0 }),
        `direct offset ${startIdx} (counted)`,
      ).toBe(expected);
      expect(expected).not.toContain(target);
      expect(expected).toContain("Closing line.");
    }

    // Substring search (`findSubstringFrom`) uses an initial 256-char window when `stats` is passed.
    const prose = "Prose anchor crossing.";
    const proseLen = prose.length;
    const subOffsets = [256 - proseLen, 256 - proseLen + 1, 256 - proseLen + 2, 256 - 1, 256];
    for (const startIdx of subOffsets) {
      const filler = "y".repeat(startIdx);
      const raw = `${filler}${prose}\n\nWritten tail.`;
      const segments: ReplySegment[] = [
        { kind: "prose", text: prose },
        { kind: "writing", text: "Written tail.", parts: [{ text: "Written tail." }] },
      ];
      const expected = referenceStripWrittenSegments(raw, segments);
      expect(stripWrittenSegments(raw, segments), `substring offset ${startIdx}`).toBe(expected);
      expect(
        stripWrittenSegments(raw, segments, { comparisons: 0 }),
        `substring offset ${startIdx} (counted)`,
      ).toBe(expected);
      expect(expected).not.toContain("Written tail.");
    }
  });
});
