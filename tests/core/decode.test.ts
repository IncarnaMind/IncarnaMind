import { describe, expect, test } from "vitest";
import { decodeText, readText } from "../../src/core/documents/decode";
import { zhCN } from "../../src/shared/i18n/zh-CN";
import { encodable, encode, utf16 } from "../helpers/encodings";

/** How a text file was decoded before #4032: UTF-16 by its mark, else UTF-8, else GB18030. */
function decodedBefore(bytes: Uint8Array): string | null {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : undefined;
  let text: string | undefined;
  if (encoding) text = new TextDecoder(encoding).decode(bytes);
  else {
    for (const candidate of ["utf-8", "gb18030"]) {
      try {
        text = new TextDecoder(candidate, { fatal: true }).decode(bytes);
        break;
      } catch {}
    }
    text ??= new TextDecoder("utf-8").decode(bytes);
  }
  if (text.includes("\u0000")) return null;
  return text.replace(/\r\n?/g, "\n");
}

/** Every Chinese string of the interface GBK writes: a few thousand everyday sentences. */
const chinese = Object.values(zhCN).filter(
  (text) => /[一-鿿]/.test(text) && encodable("gb18030", text),
);

const ENGLISH = "Spring tides happen at new moon.\r\nNeap tides at the quarters.\n";
const MIXED = "Harbour dues 港口费 — £1,200 (2026)\n第二行：潮汐表 ✓ 🌊\n";

describe("A text file in UTF-8, GBK or marked UTF-16 reads as it did (#4032)", () => {
  test("UTF-8, with and without its mark, byte for byte and sure", () => {
    for (const text of [ENGLISH, MIXED, "", "﻿标题\n正文", ...chinese.slice(0, 200)]) {
      const bytes = new TextEncoder().encode(text);
      expect(readText(bytes)).toEqual({ text: decodedBefore(bytes), unsure: false });
    }
  });

  test("UTF-16 with its mark, either way round, byte for byte and sure", () => {
    for (const text of [ENGLISH, MIXED, ...chinese.slice(0, 200)]) {
      for (const endian of ["le", "be"] as const) {
        const bytes = utf16(text, endian, true);
        expect(readText(bytes)).toEqual({ text: decodedBefore(bytes), unsure: false });
      }
    }
  });

  test("Chinese quoting a Japanese word in kana reads byte for byte and sure", () => {
    for (const text of [
      "找不到麦克风。（テレビ）",
      "根据你的文档计算得出（アニメ）",
      "索尼（ソニー）新品发布会",
      "这家店的拉面（ラーメン）很好吃。\n周末人很多。\n",
    ]) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toEqual({ text: decodedBefore(bytes), unsure: false });
    }
  });

  test("every GBK sentence of the interface reads byte for byte, and a file of them is sure", () => {
    expect(chinese.length).toBeGreaterThan(3000);
    for (const text of chinese) {
      const bytes = encode("gb18030", text);
      expect(decodeText(bytes), text).toBe(decodedBefore(bytes));
    }
    for (let at = 0; at < chinese.length; at += 10) {
      const bytes = encode("gb18030", chinese.slice(at, at + 10).join("\n"));
      const read = readText(bytes);
      expect(read?.text).toBe(decodedBefore(bytes));
      expect(read?.unsure, chinese.slice(at, at + 10).join("\n")).toBe(false);
    }
  });
});

const TAIWAN =
  "本公司董事會於民國一一五年三月十日通過年度財務報告。\n營業收入較去年同期增加百分之十二，主要來自海外市場。\n";
const JAPANESE =
  "東京の会議は来週の月曜日に行います。\n資料は事前に共有してください。よろしくお願いします。\n";
const KOREAN = "다음 주 회의는 월요일 오전에 진행됩니다.\n자료는 미리 공유해 주시기 바랍니다.\n";
const FRENCH =
  "Le café de la gare ouvre à sept heures.\nRéunion prévue à l’hôtel de ville, côté rue.\n";
const GERMAN =
  "Die Größe des Raums ist für zwölf Personen geeignet.\nÜbermorgen früh beginnt die Prüfung.\n";
const RUSSIAN = "Отчёт о продажах за третий квартал.\nВстреча назначена на понедельник.\n";

describe("A text file in another encoding reads as written, by the evidence in its bytes (#4032)", () => {
  test.each([
    ["Big5", "big5", TAIWAN],
    ["Shift-JIS", "shift_jis", JAPANESE],
    ["EUC-JP", "euc-jp", JAPANESE],
    ["EUC-KR", "euc-kr", KOREAN],
    ["Windows-1252 (French)", "windows-1252", FRENCH],
    ["Windows-1252 (German)", "windows-1252", GERMAN],
    // Pairs of accented letters are valid GB18030 too, a Chinese character inside a word.
    [
      "Windows-1252 (a German CSV)",
      "windows-1252",
      "Name;Größe;Gewicht\nAnna;170;60\nBernd;182;80\n",
    ],
    [
      "Windows-1252 (Portuguese)",
      "windows-1252",
      "Produto;Descrição;Preço\nCafé;Grão torrado;12,50\n",
    ],
    [
      "Windows-1250 (Polish)",
      "windows-1250",
      "Spotkanie odbędzie się w poniedziałek rano.\nProszę przynieść dane.\n",
    ],
    ["Windows-1251 (Russian)", "windows-1251", RUSSIAN],
    ["KOI8-R (Russian)", "koi8-r", RUSSIAN],
    [
      "Windows-1253 (Greek)",
      "windows-1253",
      "Η συνάντηση θα γίνει τη Δευτέρα.\nΠαρακαλώ φέρτε τα στοιχεία.\n",
    ],
    [
      "Windows-1254 (Turkish)",
      "windows-1254",
      "Toplantı pazartesi sabahı yapılacak.\nLütfen verileri getirin.\n",
    ],
    [
      "Windows-1255 (Hebrew)",
      "windows-1255",
      "הפגישה תתקיים ביום שני בבוקר.\nנא להביא את הנתונים.\n",
    ],
  ])("%s", (_name, encoding, text) => {
    expect(readText(encode(encoding, text))).toEqual({ text, unsure: false });
  });

  test("UTF-16 without its mark, told by the zero bytes on every other byte or by its characters", () => {
    for (const text of [
      ENGLISH.replace(/\r\n/g, "\n"),
      MIXED,
      `${TAIWAN}Line 3\n`,
      "会议纪要第三季度销售报告",
      // 销 and 最 are U+9500 and U+6700: zero bytes on the other side.
      "本季度公司整体销售额同比增长百分之十二，其中华东地区贡献最大。",
    ]) {
      expect(readText(utf16(text, "le", false))).toEqual({ text, unsure: false });
      expect(readText(utf16(text, "be", false))).toEqual({ text, unsure: false });
    }
  });

  test("a text Chinese and Japanese read alike keeps GB18030's reading, and says it isn't sure", () => {
    // Kanji alone, a name: as likely Chinese characters as Japanese ones.
    const read = readText(encode("euc-jp", "山田太郎"));
    expect(read?.unsure).toBe(true);
  });

  test("a text in an encoding that can't be told is read, never called binary data", () => {
    for (const [encoding, text] of [
      ["windows-874", "การประชุมจะจัดขึ้นในวันจันทร์"],
      ["windows-1257", "Ūdens"],
    ] as const) {
      expect(readText(encode(encoding, text))).not.toBeNull();
    }
  });
});

describe("Text with stray bytes, and binary data (#4032)", () => {
  test("a few stray zero bytes are left out, and the text is read sure", () => {
    const bytes = new TextEncoder().encode("Spring tides\u0000 happen at new moon.\n\u0000");
    expect(readText(bytes)).toEqual({ text: "Spring tides happen at new moon.\n", unsure: false });
  });

  test("a manual page's letters overstruck with a backspace read once, and sure", () => {
    const page =
      "N\bNA\bAM\bME\bE\n     ls - list directory contents\n     l\bls\bs [_\bO_\bP_\bT]\n";
    expect(readText(new TextEncoder().encode(page))).toEqual({
      text: "NAME\n     ls - list directory contents\n     ls [OPT]\n",
      unsure: false,
    });
  });

  test("a control code no text uses reads, and says some characters may be wrong", () => {
    const read = readText(new TextEncoder().encode(`${ENGLISH}\u0007${ENGLISH}`));
    expect(read?.unsure).toBe(true);
    expect(read?.text).toContain("Neap tides");
  });

  test("bytes that are mostly no character are binary data, not text", () => {
    let seed = 7;
    const random = new Uint8Array(4096).map(() => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed >> 16;
    });
    expect(readText(random)).toBeNull();
    const png = new Uint8Array([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...new Uint8Array(64),
    ]);
    expect(readText(png)).toBeNull();
  });
});
