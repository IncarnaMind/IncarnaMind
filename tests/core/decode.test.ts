import { describe, expect, test } from "vitest";
import {
  decodeAsMain,
  decodeDocumentText,
  decodeText,
  readText,
} from "../../src/core/documents/decode";
import { zhCN } from "../../src/shared/i18n/zh-CN";
import { encodable, encode, utf16 } from "../helpers/encodings";

/** Every Chinese string of the interface GBK writes: a few thousand everyday sentences. */
const chinese = Object.values(zhCN).filter(
  (text) => /[一-鿿]/.test(text) && encodable("gb18030", text),
);

const ENGLISH = "Spring tides happen at new moon.\r\nNeap tides at the quarters.\n";
const MIXED = "Harbour dues 港口费 — £1,200 (2026)\n第二行：潮汐表 ✓ 🌊\n";

describe("A text file in UTF-8, GBK or marked UTF-16 reads as it did (#4032)", () => {
  test("UTF-8, with and without its mark, byte for byte and sure", () => {
    for (const text of [ENGLISH, MIXED, "", "\ufeff标题\n正文", ...chinese.slice(0, 200)]) {
      const bytes = new TextEncoder().encode(text);
      expect(readText(bytes)).toEqual({
        text: decodeAsMain(bytes),
        unsure: false,
        encoding: "utf-8",
      });
    }
  });

  test("UTF-16 with its mark, either way round, byte for byte and sure", () => {
    for (const text of [ENGLISH, MIXED, ...chinese.slice(0, 200)]) {
      for (const endian of ["le", "be"] as const) {
        const bytes = utf16(text, endian, true);
        expect(readText(bytes)).toEqual({
          text: decodeAsMain(bytes),
          unsure: false,
          encoding: `utf-16${endian}`,
        });
      }
    }
  });

  test("Chinese with Han between Latin letters and no spaces reads as GBK, and a sentence is sure", () => {
    for (const text of [
      "VS Code或Cursor编辑器\n",
      "A和B\n",
      "A股B股\n",
      "A面B面\n",
      "ChatGPT Plus 或 アニメPro\n",
    ]) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toMatchObject({
        text: decodeAsMain(bytes),
        encoding: "gb18030",
      });
    }
    for (const text of [
      "在VS Code或Cursor编辑器里打开这个文件\n",
      "这个项目支持VS Code或Cursor编辑器，方便快速切换。\n",
      "对比A和B两份报告的差异，确认最终方案。\n",
    ]) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toEqual({
        text: decodeAsMain(bytes),
        unsure: false,
        encoding: "gb18030",
      });
    }
  });

  test("Chinese quoting a Japanese word in kana reads as GBK, and a sentence is sure", () => {
    for (const text of [
      "找不到麦克风。（テレビ）",
      "根据你的文档计算得出（アニメ）",
      "索尼（ソニー）新品发布会",
      "这家店的拉面（ラーメン）很好吃。\n周末人很多。\n",
      "文テレビ档的说明已经更新完毕。\n",
    ]) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toEqual({
        text: decodeAsMain(bytes),
        unsure: false,
        encoding: "gb18030",
      });
    }
    for (const text of ["文テレビ档", "关カワイイ闭"]) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toMatchObject({
        text: decodeAsMain(bytes),
        encoding: "gb18030",
      });
    }
  });

  test("every GBK sentence of the interface reads right, and a file of them is sure", () => {
    expect(chinese.length).toBeGreaterThan(3000);
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
    for (const text of chinese) {
      const bytes = encode("gb18030", text);
      let validUtf8 = false;
      try {
        strictUtf8.decode(bytes);
        validUtf8 = true;
      } catch {
        // Normal GBK: not valid UTF-8.
      }
      if (validUtf8) {
        const read = readText(bytes);
        const expected = text.replace(/\r\n?/g, "\n");
        const hanCount = (text.match(/\p{Script=Han}/gu) ?? []).length;
        if (hanCount >= 2) {
          // Multi-character GBK that happens to be valid UTF-8 ("图片", "停止", "转写") reads right.
          expect(read?.text, text).toBe(expected);
        } else {
          // Single-character GBK colliding with one valid UTF-8 letter ("小" -> "С", "约" -> "Լ")
          // reads either as Chinese or as main's UTF-8 reading.
          expect([expected, decodeAsMain(bytes)], text).toContain(read?.text);
        }
      } else {
        expect(decodeText(bytes), text).toBe(decodeAsMain(bytes));
      }
    }
    for (let at = 0; at < chinese.length; at += 10) {
      const bytes = encode("gb18030", chinese.slice(at, at + 10).join("\n"));
      const read = readText(bytes);
      expect(read?.text).toBe(decodeAsMain(bytes));
      expect(read?.unsure, chinese.slice(at, at + 10).join("\n")).toBe(false);
    }
  });

  test("nearly-valid UTF-8 with one invalid byte reads as UTF-8 with replacement, flagged, as main did", () => {
    const raw = new TextEncoder().encode(
      "第一季度港口费用为一百二十万元。\nSpring tides happen.\n",
    );
    const broken = new Uint8Array(raw);
    const lead = broken.findIndex((byte) => byte >= 0xe0);
    broken[lead] = 0xff;
    expect(readText(broken)).toEqual({
      text: decodeAsMain(broken),
      unsure: true,
      encoding: "utf-8",
    });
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
    expect(readText(encode(encoding, text))).toEqual({ text, unsure: false, encoding });
  });

  test("short single-byte words never read wrong and sure", () => {
    for (const [encoding, text] of [
      ["windows-1252", "Åsa\n"],
      ["windows-1252", "caffè\n"],
      ["windows-1250", "Kraków\n"],
      ["windows-1250", "Dobrý den\n"],
      ["windows-1250", "dobrý\n"],
      ["windows-1250", "żółw\n"],
      ["windows-1251", "сумма сумма дела\n"],
      ["koi8-r", "встреча завтра\n"],
      ["koi8-r", "протокол дела\n"],
      ["koi8-r", "дела\n"],
    ] as const) {
      const read = readText(encode(encoding, text));
      expect(read, text).not.toBeNull();
      if (read && read.text !== text) expect(read.unsure, text).toBe(true);
    }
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
      expect(readText(utf16(text, "le", false))).toEqual({
        text,
        unsure: false,
        encoding: "utf-16le",
      });
      expect(readText(utf16(text, "be", false))).toEqual({
        text,
        unsure: false,
        encoding: "utf-16be",
      });
    }
  });

  test("a text Chinese and Japanese read alike keeps GB18030's reading, and says it isn't sure", () => {
    // Kanji alone, a name: as likely Chinese characters as Japanese ones.
    const bytes = encode("euc-jp", "山田太郎");
    expect(readText(bytes)).toEqual({
      text: decodeAsMain(bytes),
      unsure: true,
      encoding: "gb18030",
    });
  });

  test("a text in an encoding that can't be told is read, never called binary data", () => {
    for (const [encoding, text] of [
      ["windows-874", "การประชุมจะจัดขึ้นในวันจันทร์"],
      ["windows-1257", "Ūdens"],
    ] as const) {
      expect(readText(encode(encoding, text))).not.toBeNull();
    }
  });

  test("decodeDocumentText decodes with the recorded label, or as main did when null", () => {
    const big5Bytes = encode("big5", TAIWAN);
    expect(decodeDocumentText(big5Bytes, "big5")).toBe(TAIWAN);
    expect(decodeDocumentText(big5Bytes, null)).toBe(decodeAsMain(big5Bytes));
    expect(decodeDocumentText(big5Bytes, undefined)).toBe(TAIWAN);
  });
});

describe("Text with stray bytes, and binary data (#4032)", () => {
  test("a few stray zero bytes are left out, and the text is read sure", () => {
    const bytes = new TextEncoder().encode("Spring tides\u0000 happen at new moon.\n\u0000");
    expect(readText(bytes)).toEqual({
      text: "Spring tides happen at new moon.\n",
      unsure: false,
      encoding: "utf-8",
    });
  });

  test("a manual page's letters overstruck with a backspace read once, and sure", () => {
    const page =
      "N\bNA\bAM\bME\bE\n     ls - list directory contents\n     l\bls\bs [_\bO_\bP_\bT]\n";
    expect(readText(new TextEncoder().encode(page))).toEqual({
      text: "NAME\n     ls - list directory contents\n     ls [OPT]\n",
      unsure: false,
      encoding: "utf-8",
    });
  });

  test("a control code no text uses reads, and says some characters may be wrong", () => {
    const read = readText(new TextEncoder().encode(`${ENGLISH}\u0007${ENGLISH}`));
    expect(read?.unsure).toBe(true);
    expect(read?.text).toContain("Neap tides");
  });

  test("control-delimited text (^A) reads as text, flagged, never refused as binary", () => {
    for (const [encoding, text] of [
      ["windows-1252", "Größe\u0001Preis\u0001Menge\n"],
      ["windows-1252", "Name\u0001Größe\u0001Gewicht\u0001Jürgen\u0001182\n"],
      ["utf-8", "Name\u0001Größe\u0001Gewicht\u0001Jürgen\u0001182\n"],
    ] as const) {
      const bytes = encoding === "utf-8" ? new TextEncoder().encode(text) : encode(encoding, text);
      const read = readText(bytes);
      expect(read).toEqual({ text, unsure: true, encoding });
    }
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
