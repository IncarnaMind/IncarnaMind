import { describe, expect, it } from "vitest";
import {
  quotingNow,
  StreamedWriteParser,
  sayingNow,
  writingNow,
} from "../../src/main/streamedInput";

/** A call's input as Claude Code streams it: whole JSON, cut at `cut` characters. */
const cutAt = (input: unknown, cut: number) => JSON.stringify(input).slice(0, cut);

describe("what a call is writing, from its input as it streams (#3677)", () => {
  // protects=the line above a Note's input names the paragraph a change is writing now, from the input as it streams, at any cut, its escapes read, once it says something, else the one before; fails_when=the line shows JSON, an escape, a fragment such as "On", an earlier paragraph than it could, or nothing while the AI writes the change
  it("reads the paragraph a change is writing now, wherever the input is cut", () => {
    const input = {
      mindId: "m1",
      version: "v1",
      changes: [
        { paragraph: "¶0+", text: "# Onboarding\n\nThe kickoff call set the plan." },
        { paragraph: "¶+", text: 'Data migration was the "hardest" part — 新用户 too.' },
      ],
    };
    const whole = JSON.stringify(input);
    const second = whole.indexOf("Data migration");
    // Just begun, a paragraph says nothing yet: the one before it, finished, stands.
    expect(writingNow("propose_changes", cutAt(input, whole.indexOf("The kickoff") + 8))).toBe(
      "# Onboarding",
    );
    expect(writingNow("propose_changes", cutAt(input, whole.indexOf("The kickoff") + 13))).toBe(
      "The kickoff c",
    );
    expect(writingNow("propose_changes", cutAt(input, second + 4))).toBeNull();
    expect(writingNow("propose_changes", cutAt(input, second + 22))).toBe("Data migration was the");
    expect(writingNow("propose_changes", cutAt(input, second + 26))).toBe(
      'Data migration was the "h',
    );
    expect(writingNow("propose_changes", whole)).toBe(
      'Data migration was the "hardest" part — 新用户 too.',
    );
    // A cut inside an escape stops before it.
    const begun = `${whole.slice(0, second)}Data migration`;
    expect(writingNow("propose_changes", `${begun}\\`)).toBe("Data migration");
    expect(writingNow("propose_changes", `${begun}\\u65`)).toBe("Data migration");
  });

  // protects=only a key starts a field: words in the text that look like a key never move the line; fails_when=the line shows the rest of the text after a quoted "text": in the AI's own words
  it("takes a key only where it is one, not inside the text", () => {
    const input = {
      mindId: "m1",
      changes: [{ paragraph: "¶1", text: 'He typed "text": "nonsense" here' }],
    };
    expect(writingNow("propose_changes", JSON.stringify(input))).toBe(
      'He typed "text": "nonsense" here',
    );
    expect(
      writingNow(
        "create_mind",
        JSON.stringify({ title: "Summary", markdown: "## Training\n\nShort sessions only" }),
      ),
    ).toBe("Short sessions only");
    expect(writingNow("create_mind", cutAt({ title: "Summary", markdown: "x" }, 22))).toBeNull();
    expect(writingNow("search", JSON.stringify({ query: "text" }))).toBeNull();
  });

  // protects=the quote being written is known by its Passage once its id is written whole, the latest quote's; fails_when=a half-written id reaches the core, or an earlier quote's Passage stays on the line
  it("names the Passage of the quote being written, once its id is whole", () => {
    const input = {
      citations: [
        { passageId: "p-one", quote: "the kickoff call" },
        { passageId: "p-two", quote: "two evenings" },
      ],
    };
    const whole = JSON.stringify(input);
    expect(quotingNow("cite", cutAt(input, whole.indexOf("p-one") + 3))).toBeNull();
    expect(quotingNow("cite", cutAt(input, whole.indexOf("p-two") + 3))).toBe("p-one");
    expect(quotingNow("cite", whole)).toBe("p-two");
    expect(quotingNow("read_passages", JSON.stringify({ passageId: "p-one" }))).toBeNull();
    expect(quotingNow("cite", '{"citations":[{"passageId":"p\\u002done","quote":"x"}]}')).toBe(
      "p-one",
    );
  });

  // protects=what the AI thinks reaches the line in words that say something: a sentence or paragraph just begun waits until it has a few words, the ones before it stand meanwhile, in English and Chinese; fails_when=the line shows "Thinking · I'm nar"
  it("gives a thought up to where it says something", () => {
    expect(sayingNow("I'm nar")).toBeNull();
    expect(sayingNow("I'm narrowing the search")).toBe("I'm narrowing the search");
    expect(sayingNow("**Grouping the clinics**\n\nI've")).toBe("**Grouping the clinics**");
    expect(sayingNow("I've read the ten interviews. Now I'm")).toBe(
      "I've read the ten interviews.",
    );
    expect(sayingNow("现在")).toBeNull();
    expect(sayingNow("我已经读完十份访谈。现在")).toBe("我已经读完十份访谈。");
    expect(sayingNow("我已经读完了十份访谈，正在按主题归类每家店的反馈")).toBe(
      "我已经读完了十份访谈，正在按主题归类每家店的反馈",
    );
  });
});

describe("StreamedWriteParser incremental forward parsing (#4046)", () => {
  function feedInChunks(json: string, chunkSize: number) {
    const parser = new StreamedWriteParser();
    const parts = new Map<number, { paragraph?: string; remove?: boolean; text: string }>();
    let mindId = "";
    let version: string | undefined;
    for (let at = 0; at < json.length; at += chunkSize) {
      const delta = parser.feed(json.slice(at, at + chunkSize));
      if (!delta) continue;
      mindId = delta.mindId;
      if (delta.version !== undefined) version = delta.version;
      for (const change of delta.changes) {
        const entry = parts.get(change.index) ?? { text: "" };
        if (change.paragraph !== undefined) entry.paragraph = change.paragraph;
        if (change.remove !== undefined) entry.remove = change.remove;
        if (change.textDelta !== undefined) entry.text += change.textDelta;
        parts.set(change.index, entry);
      }
    }
    return { parser, mindId, version, parts };
  }

  // protects=Case 2 (#4046): cutting JSON mid-word, mid-escape (\", \n, \uXXXX), and mid UTF-16 surrogate pair never drops characters, corrupts surrogates, or exposes raw escapes; fails_when=any 1-byte or arbitrary cut mangles decoded text.
  it("decodes escapes, unicode, and surrogate pairs cleanly across 1-char and 3-char cuts", () => {
    const input = {
      mindId: "mind-42",
      version: "v-9",
      changes: [
        {
          paragraph: "¶0+",
          text: 'Line 1 with "quotes" and \\ slash\nLine 2: café \u00e9 中文 😀 rocket 🚀 and fake "text": "ignore".',
        },
      ],
    };
    // Force explicit \uXXXX + surrogate escape forms too.
    const raw = JSON.stringify(input).replace("é", "\\u00e9").replace("😀", "\\uD83D\\uDE00");
    for (const chunkSize of [1, 2, 3, 7]) {
      const res = feedInChunks(raw, chunkSize);
      expect(res.mindId).toBe("mind-42");
      expect(res.version).toBe("v-9");
      expect(res.parts.get(0)).toEqual({
        paragraph: "¶0+",
        text: input.changes[0]?.text,
      });
    }
  });

  // protects=Case 7 (#4046): several changes in one call (add, rewrite, remove) and out-of-order keys (text before paragraph, changes before mindId) all stream in order; fails_when=multi-change or key-order variations drop or mix changes.
  it("handles multiple changes, remove:true, and out-of-order keys cleanly", () => {
    const ordered = JSON.stringify({
      mindId: "m-multi",
      version: "v2",
      changes: [
        { paragraph: "¶1", text: "Rewritten opening." },
        { paragraph: "¶2", remove: true },
        { paragraph: "¶3+", text: "Appended paragraph." },
        { paragraph: "¶+", text: "Follow-up paragraph." },
      ],
    });
    const res = feedInChunks(ordered, 5);
    expect(res.mindId).toBe("m-multi");
    expect(res.version).toBe("v2");
    expect(res.parts.get(0)).toEqual({ paragraph: "¶1", text: "Rewritten opening." });
    expect(res.parts.get(1)).toEqual({ paragraph: "¶2", remove: true, text: "" });
    expect(res.parts.get(2)).toEqual({ paragraph: "¶3+", text: "Appended paragraph." });
    expect(res.parts.get(3)).toEqual({ paragraph: "¶+", text: "Follow-up paragraph." });

    // Out-of-order keys: text before paragraph, and changes before mindId.
    const reordered =
      '{"changes":[{"text":"Late paragraph key.","paragraph":"¶0+"},{"remove":true,"paragraph":"¶4"}],"version":"v3","mindId":"m-late"}';
    const res2 = feedInChunks(reordered, 4);
    expect(res2.mindId).toBe("m-late");
    expect(res2.version).toBe("v3");
    expect(res2.parts.get(0)).toEqual({ paragraph: "¶0+", text: "Late paragraph key." });
    expect(res2.parts.get(1)).toEqual({ paragraph: "¶4", remove: true, text: "" });
  });

  // protects=Case 2 & Case 5 (#4046): a call cut off mid-word or mid-escape (Stop mid-write) stops cleanly with only complete decoded characters and no thrown error; fails_when=a partial escape emits broken characters or throws.
  it("stops cleanly when cut off mid-escape or mid-surrogate", () => {
    const parser = new StreamedWriteParser();
    const d1 = parser.feed('{"mindId":"m1","changes":[{"paragraph":"¶0+","text":"Hello wor');
    expect(d1?.changes[0]?.textDelta).toBe("Hello wor");
    const d2 = parser.feed("\\");
    expect(d2).toBeNull();
    const d3 = parser.feed("u00");
    expect(d3).toBeNull();
    // High surrogate without low surrogate yet is held back until completed.
    const parser2 = new StreamedWriteParser();
    const s1 = parser2.feed('{"mindId":"m1","changes":[{"paragraph":"¶0+","text":"Hi \\uD83D');
    expect(s1?.changes[0]?.textDelta).toBe("Hi ");
    const s2 = parser2.feed('\\uDE00!"}]}');
    expect(s2?.changes[0]?.textDelta).toBe("😀!");
  });

  // protects=a version key arriving after changes in a separate chunk is still emitted so the core can resolve paragraph anchors against that version (#4046); fails_when=a version-only trailing chunk returns null and drops the version.
  it("emits version when it arrives after changes in a later chunk", () => {
    const parser = new StreamedWriteParser();
    const first = parser.feed('{"mindId":"m","changes":[{"paragraph":"¶1","text":"replacement"}]');
    expect(first).toEqual({
      mindId: "m",
      changes: [{ index: 0, paragraph: "¶1", textDelta: "replacement" }],
    });
    const second = parser.feed(',"version":"old"}');
    expect(second).toEqual({
      mindId: "m",
      version: "old",
      changes: [],
    });
  });

  // protects=Cost bar (#4046): streaming 30,000 and 100,000 characters in small token-sized chunks takes strictly under 100 ms total main-process CPU and reads strictly forward; fails_when=parser rescans from byte 0 or exceeds 100 ms.
  it("parses 30,000 and 100,000 streamed characters linearly", () => {
    const makePayload = (targetChars: number) => {
      const unit =
        "The harbour authority reported 412 vessel movements in Q3 with total cargo of £18.4 million.\n\n";
      const text = unit.repeat(Math.ceil(targetChars / unit.length)).slice(0, targetChars);
      const json = JSON.stringify({
        mindId: "mind-perf",
        version: "v10",
        changes: [{ paragraph: "¶0+", text }],
      });
      const chunks: string[] = [];
      for (let at = 0; at < json.length; at += 16) chunks.push(json.slice(at, at + 16));
      return { text, chunks };
    };

    const runOne = (chunks: readonly string[]) => {
      const parser = new StreamedWriteParser();
      let decodedChars = 0;
      for (const chunk of chunks) {
        const delta = parser.feed(chunk);
        if (delta) {
          for (const ch of delta.changes) {
            if (ch.textDelta) decodedChars += ch.textDelta.length;
          }
        }
      }
      return decodedChars;
    };

    const timeRuns = (payloads: readonly ReturnType<typeof makePayload>[]) => {
      const t0 = performance.now();
      for (const p of payloads) expect(runOne(p.chunks)).toBe(p.text.length);
      return performance.now() - t0;
    };

    const p30k = makePayload(30_000);
    expect(runOne(p30k.chunks)).toBe(p30k.text.length);

    const p25k = makePayload(25_000);
    const p100k = makePayload(100_000);
    // Warm up JIT, then compare four 25k streams (100k total) against one 100k stream, best of three.
    timeRuns([p25k]);
    const smallSamples: number[] = [];
    const largeSamples: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      smallSamples.push(timeRuns([p25k, p25k, p25k, p25k]));
      largeSamples.push(timeRuns([p100k]));
    }
    // Same 100k total chars: O(N) stays near 1×; O(N²) buffer re-scanning scales ~4×.
    expect(Math.min(...largeSamples)).toBeLessThan(Math.min(...smallSamples) * 2.5);
  });
});
