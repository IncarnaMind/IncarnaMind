/**
 * Oracle checks for the text decoder (#4032):
 *
 * The previous default decoder is copied here verbatim (not imported from `src`) so no edit inside
 * `src/core/documents/decode.ts` can hide a divergence. Whenever that oracle takes a strict branch
 * (BOM UTF-16, strict UTF-8, or strict GB18030 with no zero byte), `readText` must match its text
 * to the bit with `unsure: false`.
 */
import { describe, expect, test } from "vitest";
import { decodeDocumentText, readText } from "../../src/core/documents/decode";
import { zhCN } from "../../src/shared/i18n/zh-CN";
import {
  controlDelimited,
  gbkWithKana,
  hanBetweenLatin,
  kanjiOnly,
  oneByteFiles,
  readRightBefore,
  SINGLE_BYTE_WORDS,
  singleByteWords,
  twoCharacterGbkValidUtf8,
  utf8WithOneBadByte,
} from "../helpers/encodingCorpora";
import {
  everydayEdgeB1Corpora,
  gbkB1Corpora,
  HELDOUT_SEED,
  probeEncodingsCorpora,
  utf8B1Corpora,
  win1252B1Corpora,
} from "../helpers/encodingGateCorpora";
import { encodable, encode, utf16 } from "../helpers/encodings";

const T1_RANDOM_COUNT = 200_000;
const T1_SEED = 40322026;

/** Verbatim copy of the pre-#4032 decoder, plus whether it took a strict branch. */
function previousDefaultOracle(bytes: Uint8Array): {
  text: string | null;
  strict: boolean;
  encoding: string;
} {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : undefined;
  let text: string | undefined;
  let strict = false;
  let label = "utf-8";
  if (encoding) {
    text = new TextDecoder(encoding).decode(bytes);
    strict = true;
    label = encoding;
  } else {
    for (const candidate of ["utf-8", "gb18030"]) {
      try {
        text = new TextDecoder(candidate, { fatal: true }).decode(bytes);
        strict = true;
        label = candidate;
        break;
      } catch {
        // Not this encoding; try the next one.
      }
    }
    text ??= new TextDecoder("utf-8").decode(bytes);
  }
  if (text.includes("\u0000")) return { text: null, strict: false, encoding: label };
  return { text: text.replace(/\r\n?/g, "\n"), strict, encoding: label };
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function namedReviewBytes(): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const text of [
    "推荐《となりのトトロ》。",
    "我们公司かわいい",
    "李測test",
    "詔鹡h",
    "谢伟の打印纸",
    "胶带面积：252の",
    "建筑面积：120㎡",
    "Apple暨Google",
    "玥hello",
    "王玥hi",
    "VS Code或Cursor编辑器\n",
    "文テレビ档",
    "关カワイイ闭",
  ]) {
    out.push(encode("gb18030", text));
  }
  for (const text of ["Status: ok\b\bOK done", "N\bNAME", "Spring tides\u0000 happen.\n"]) {
    out.push(new TextEncoder().encode(text));
  }
  out.push(
    new Uint8Array([
      ...new TextEncoder().encode("Budget: 1,200 € total.\nSee you at the caf"),
      0xe9,
      0x2e,
    ]),
  );
  out.push(
    new Uint8Array([
      0x71, 0x51, 0x32, 0x00, 0x35, 0x00, 0x2a, 0x4e, 0x57, 0x5b, 0xb5, 0x6b, 0x02, 0x30,
    ]),
  );
  out.push(utf16("第一季度港口费用为一百二十万元。", "le", true));
  out.push(utf16("第一季度港口费用为一百二十万元。", "be", true));
  out.push(utf16("Spring tides happen at new moon.\n", "le", false));
  out.push(utf16("Spring tides happen at new moon.\n", "be", false));
  for (const text of Object.values(zhCN)) {
    out.push(new TextEncoder().encode(text));
    if (encodable("gb18030", text)) out.push(encode("gb18030", text));
  }
  return out;
}

function randomAndMixedInputs(count: number, seed: number): Uint8Array[] {
  const rng = seeded(seed);
  const inputs: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const mode = i % 5;
    const len = 1 + Math.floor(rng() * 64);
    const bytes = new Uint8Array(len);
    if (mode === 0) {
      for (let j = 0; j < len; j++) bytes[j] = Math.floor(rng() * 256);
    } else if (mode === 1) {
      for (let j = 0; j < len; j++) {
        bytes[j] = rng() < 0.7 ? 0x20 + Math.floor(rng() * 95) : 0x80 + Math.floor(rng() * 128);
      }
    } else if (mode === 2) {
      let j = 0;
      while (j < len) {
        if (rng() < 0.5 || j + 1 >= len) {
          bytes[j++] = 0x20 + Math.floor(rng() * 95);
        } else {
          bytes[j++] = 0x81 + Math.floor(rng() * 126);
          bytes[j++] = 0x40 + Math.floor(rng() * 190);
        }
      }
    } else if (mode === 3) {
      if (len >= 2 && rng() < 0.5) {
        bytes[0] = rng() < 0.5 ? 0xff : 0xfe;
        bytes[1] = bytes[0] === 0xff ? 0xfe : 0xff;
        for (let j = 2; j < len; j++) bytes[j] = Math.floor(rng() * 256);
      } else {
        for (let j = 0; j < len; j++) bytes[j] = j % 2 === 1 ? 0 : 0x20 + Math.floor(rng() * 95);
      }
    } else {
      for (let j = 0; j < len; j++) {
        bytes[j] = rng() < 0.85 ? 0x20 + Math.floor(rng() * 95) : Math.floor(rng() * 32);
      }
    }
    inputs.push(bytes);
  }
  return inputs;
}

describe("Strict default oracle invariant and rival sure inventory (#4032)", () => {
  test("every strict oracle input matches to the bit with unsure: false, and viewer matches Passages everywhere", () => {
    const before = readRightBefore(2000);
    const corpusInputs: Uint8Array[] = [
      ...utf8B1Corpora(HELDOUT_SEED).flatMap((c) => c.files.map((f) => f.bytes)),
      ...gbkB1Corpora(HELDOUT_SEED).flatMap((c) => c.files.map((f) => f.bytes)),
      ...win1252B1Corpora(HELDOUT_SEED).flatMap((c) => c.files.map((f) => f.bytes)),
      ...everydayEdgeB1Corpora(HELDOUT_SEED).flatMap((c) => c.files.map((f) => f.bytes)),
      ...before.gbk.map((f) => f.bytes),
      ...before.utf8.map((f) => f.bytes),
      ...hanBetweenLatin(1000).map((f) => f.bytes),
      ...gbkWithKana(1000).map((f) => f.bytes),
      ...utf8WithOneBadByte(400).map((f) => f.bytes),
      ...probeEncodingsCorpora(HELDOUT_SEED).flatMap((c) => c.files.map((f) => f.bytes)),
      ...Object.keys(SINGLE_BYTE_WORDS).flatMap((lang) =>
        singleByteWords(lang, 500).map((f) => f.bytes),
      ),
      ...kanjiOnly(3, 200).map((f) => f.bytes),
      ...kanjiOnly(4, 200).map((f) => f.bytes),
      ...kanjiOnly(8, 200).map((f) => f.bytes),
      ...kanjiOnly(15, 200).map((f) => f.bytes),
      ...twoCharacterGbkValidUtf8().map((f) => f.bytes),
      ...controlDelimited().map((f) => f.bytes),
      ...oneByteFiles().map((f) => f.bytes),
      ...namedReviewBytes(),
      ...randomAndMixedInputs(T1_RANDOM_COUNT, T1_SEED),
    ];

    const corpusCount = corpusInputs.length - T1_RANDOM_COUNT;
    let strictChecked = 0;
    let tierADiffs = 0;
    const t2Total = new Map<string, number>();
    const t2Corpora = new Map<string, number>();
    const t2Random = new Map<string, number>();
    const unexpectedSure: string[] = [];
    let viewerMismatches = 0;

    for (let idx = 0; idx < corpusInputs.length; idx++) {
      const bytes = corpusInputs[idx] as Uint8Array;
      const oracle = previousDefaultOracle(bytes);
      const read = readText(bytes);
      if (read !== null && decodeDocumentText(bytes, read.encoding) !== read.text) {
        viewerMismatches++;
      }
      if (!bytes.includes(0) && read === null) {
        unexpectedSure.push(`non-zero input refused at index ${idx}`);
      }
      if (oracle.strict) {
        strictChecked++;
        if (
          read === null ||
          read.text !== oracle.text ||
          read.unsure !== false ||
          read.encoding !== oracle.encoding
        ) {
          tierADiffs++;
        }
      } else if (read !== null && !read.unsure) {
        t2Total.set(read.encoding, (t2Total.get(read.encoding) ?? 0) + 1);
        const bucket = idx < corpusCount ? t2Corpora : t2Random;
        bucket.set(read.encoding, (bucket.get(read.encoding) ?? 0) + 1);
        // Zero-byte inputs may only be sure as unmarked UTF-16 or stray-zero strict UTF-8.
        if (bytes.includes(0) && read.encoding !== "utf-8" && !read.encoding.startsWith("utf-16")) {
          unexpectedSure.push(`zero-byte sure as ${read.encoding}`);
        }
        // Non-zero-byte inputs are never sure as unmarked UTF-16.
        if (!bytes.includes(0) && read.encoding.startsWith("utf-16")) {
          unexpectedSure.push(`non-zero input sure as ${read.encoding}`);
        }
        // Damaged GB18030 is never sure.
        if (read.encoding === "gb18030") {
          unexpectedSure.push("non-strict gb18030 marked sure");
        }
      }
    }

    const fmt = (m: Map<string, number>) => JSON.stringify(Object.fromEntries([...m].sort()));
    console.log(
      `T1 total=${corpusInputs.length} (corpora=${corpusCount}, random=${T1_RANDOM_COUNT}, seed=${T1_SEED}), strictChecked=${strictChecked}, tierADiffs=${tierADiffs}, viewerMismatches=${viewerMismatches}`,
    );
    console.log(`T2 total=${fmt(t2Total)}`);
    console.log(`T2 corpora=${fmt(t2Corpora)} random=${fmt(t2Random)}`);
    expect(strictChecked).toBeGreaterThan(100_000);
    expect(tierADiffs).toBe(0);
    expect(viewerMismatches).toBe(0);
    expect(unexpectedSure).toEqual([]);
  });
});
