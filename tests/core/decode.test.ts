import { describe, expect, test, vi } from "vitest";
import {
  decodeAsMain,
  decodeDocumentText,
  decodeWithEncoding,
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
      "Chrome浏览器的设置\n",
      "Enter running交给fastest浏览\n",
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

  test("every GBK sentence of the interface matches main, and non-UTF-8 GBK is sure", () => {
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
        // Strict UTF-8 always stays UTF-8 and sure so valid UTF-8 is never rewritten.
        expect(readText(bytes), text).toEqual({
          text: decodeAsMain(bytes),
          unsure: false,
          encoding: "utf-8",
        });
      } else {
        expect(readText(bytes), text).toEqual({
          text: decodeAsMain(bytes),
          unsure: false,
          encoding: "gb18030",
        });
      }
    }
    for (let at = 0; at < chinese.length; at += 10) {
      const bytes = encode("gb18030", chinese.slice(at, at + 10).join("\n"));
      const read = readText(bytes);
      expect(read?.text).toBe(decodeAsMain(bytes));
      expect(read?.unsure, chinese.slice(at, at + 10).join("\n")).toBe(false);
    }
  });

  test("strict UTF-8 units, maths, scripts and everyday GBK phrases read byte-for-byte and sure", () => {
    for (const text of [
      "ϵ > 0 implies δ > 0\n",
      "Cell value: 73 μg\n",
      "Filter: 5 μm at 20.5 °C ± 0.2 °C\n",
      "Hawaiʻi, Oʻahu, Kauaʻi\n",
      "nǐ hǎo Běijīng Shànghǎi lǚyóu\n",
      "Квартира: площадь 48,5 м².\n",
      "Café ☕️ Über ❤️\n",
      "¿Éste es el borrador final?\n",
      "Pronunciation: [ˈhɑːbə] with ə\n",
      "שָׁלוֹם עוֹלָם\n",
      "1️⃣ First\n2️⃣ Second\n",
    ]) {
      const bytes = new TextEncoder().encode(text);
      expect(readText(bytes), text).toEqual({
        text: decodeAsMain(bytes),
        unsure: false,
        encoding: "utf-8",
      });
    }
    for (const text of ["篮球：￥4717.00\n", "网络覆盖\n", "海、滇池、泸沽\n", "俄语Прив\n"]) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toEqual({
        text: decodeAsMain(bytes),
        unsure: false,
        encoding: "gb18030",
      });
    }
    const big5WithAcronyms =
      "請確認PPT寄件內容與PDF檔案版本是否一致，系統整合團隊預計下週完成API介面測試。\n";
    expect(readText(encode("big5", big5WithAcronyms))).toEqual({
      text: big5WithAcronyms,
      unsure: false,
      encoding: "big5",
    });
  });

  test("everyday GBK/GB18030 edge cases match main in both text and sureness (exact bytes)", () => {
    const exactBytesCases: [label: string, bytes: Uint8Array, expected: string][] = [
      [
        "建筑面积：120㎡",
        new Uint8Array([
          0xbd, 0xa8, 0xd6, 0xfe, 0xc3, 0xe6, 0xbb, 0xfd, 0xa3, 0xba, 0x31, 0x32, 0x30, 0xa9, 0x4f,
        ]),
        "建筑面积：120㎡",
      ],
      ["GB18030 4-byte 𠀀", new Uint8Array([0x95, 0x32, 0x82, 0x36]), "𠀀"],
      ["壓嵗錢", new Uint8Array([0x89, 0xba, 0x8d, 0xc0, 0xe5, 0x58]), "壓嵗錢"],
      [
        "Apple暨Google",
        new Uint8Array([
          0x41, 0x70, 0x70, 0x6c, 0x65, 0xf4, 0xdf, 0x47, 0x6f, 0x6f, 0x67, 0x6c, 0x65,
        ]),
        "Apple暨Google",
      ],
      ["玥hello", new Uint8Array([0xab, 0x68, 0x68, 0x65, 0x6c, 0x6c, 0x6f]), "玥hello"],
      ["王玥hi", new Uint8Array([0xcd, 0xf5, 0xab, 0x68, 0x68, 0x69]), "王玥hi"],
    ];
    for (const [label, bytes, expected] of exactBytesCases) {
      expect(readText(bytes), label).toEqual({
        text: expected,
        unsure: false,
        encoding: "gb18030",
      });
      expect(decodeAsMain(bytes), label).toBe(expected);
    }

    const moreGbk = [
      "重量：50㎏ ㊣ ㈱ ﹏ ︰\n",
      "iOS暨macOS\n",
      "Tom偕Mary\n",
      "文檔https://example.com\n",
      "礼金登记\n杜杰 500元\n闫磊 200元\n王喆 500元\n李堃 200元\n张玥 300元\n陈昇 500元\n周祎 200元\n孙婕 300元\n郭璐 500元\n",
      "喆堃玥昇祎婕璐歆龚闫樊翟覃谌缪靳滕殷郝。\n",
      "喆堃玥昇祎婕璐歆龚闫樊翟覃谌缪靳滕殷郝邵。\n",
    ];
    for (const text of moreGbk) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toEqual({
        text: decodeAsMain(bytes),
        unsure: false,
        encoding: "gb18030",
      });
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

  test("short single-byte words never differ from main as wrong and sure", () => {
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
      const bytes = encode(encoding, text);
      const read = readText(bytes);
      expect(read, text).not.toBeNull();
      if (read && read.text !== text && read.text !== decodeAsMain(bytes)) {
        expect(read.unsure, text).toBe(true);
      }
    }
    const dobry = readText(encode("windows-1250", "Dobrý den\n"));
    expect(dobry?.text).not.toContain("Dobrı");
    expect(dobry?.unsure).toBe(true);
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

  test("kanji-only EUC-JP stays as main's GB18030 reading, while competing single-byte text is flagged", () => {
    // Kanji alone, a name: valid GB2312 stays as main without flagging everyday Chinese names.
    const bytes = encode("euc-jp", "山田太郎");
    expect(readText(bytes)).toEqual({
      text: decodeAsMain(bytes),
      unsure: false,
      encoding: "gb18030",
    });
    const prices = "# Tarifs\n\nCafé crème : 3,50 €\nThé glacé : 4,20 €\n";
    expect(readText(encode("windows-1252", prices))).toEqual({
      text: prices,
      unsure: true,
      encoding: "windows-1252",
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

  test("decodeWithEncoding logs with documentId before falling back on an unknown encoding label", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const big5Bytes = encode("big5", TAIWAN);
      expect(decodeWithEncoding(big5Bytes, "not-a-real-encoding", "doc-999")).toBe(TAIWAN);
      expect(warn).toHaveBeenCalledOnce();
      expect(String(warn.mock.calls[0]?.[0])).toContain("doc-999");
      expect(String(warn.mock.calls[0]?.[0])).toContain("not-a-real-encoding");
    } finally {
      warn.mockRestore();
    }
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

  test("strict UTF-8 holding U+FFFD, ^A, ^Z, BEL or NEL matches main in text and sureness", () => {
    const cases: [label: string, bytes: Uint8Array][] = [
      ["literal U+FFFD", new Uint8Array([0x4e, 0x6f, 0x74, 0x65, 0x20, 0xef, 0xbf, 0xbd, 0x0a])],
      [
        "Hive ^A export",
        new TextEncoder().encode("Name\u0001Größe\u0001Gewicht\u0001Jürgen\u0001182\n"),
      ],
      ["DOS ^Z EOF", new TextEncoder().encode(`${ENGLISH}\u001a`)],
      ["BEL", new TextEncoder().encode(`${ENGLISH}\u0007${ENGLISH}`)],
      [
        "NEL",
        new Uint8Array([
          0x4c, 0x69, 0x6e, 0x65, 0x20, 0x31, 0xc2, 0x85, 0x4c, 0x69, 0x6e, 0x65, 0x20, 0x32,
        ]),
      ],
    ];
    for (const [label, bytes] of cases) {
      expect(readText(bytes), label).toEqual({
        text: decodeAsMain(bytes),
        unsure: false,
        encoding: "utf-8",
      });
    }
  });

  test("control-delimited text (^A) reads as text, never refused as binary", () => {
    for (const [encoding, text] of [
      ["windows-1252", "Größe\u0001Preis\u0001Menge\n"],
      ["windows-1252", "Name\u0001Größe\u0001Gewicht\u0001Jürgen\u0001182\n"],
      ["utf-8", "Name\u0001Größe\u0001Gewicht\u0001Jürgen\u0001182\n"],
    ] as const) {
      const bytes = encoding === "utf-8" ? new TextEncoder().encode(text) : encode(encoding, text);
      expect(readText(bytes), `${encoding}: ${text}`).toEqual({ text, unsure: false, encoding });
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

describe("Every encoding-choice threshold is held by a boundary file (#4032)", () => {
  test("MIN_NON_ASCII_MULTIBYTE keeps 2-Han GBK from flipping to Shift-JIS", () => {
    const bytes = encode("gb18030", "僣僣h");
    expect(readText(bytes)).toEqual({ text: "僣僣h", unsure: false, encoding: "gb18030" });
  });

  test("UTF16_MIN_CJK keeps 3-Han GBK bytes from flipping to unmarked UTF-16", () => {
    const bytes = new Uint8Array([0x9f, 0x53, 0xad, 0x65, 0xbe, 0x75]);
    expect(readText(bytes)).toEqual({ text: "烻璭緐", unsure: false, encoding: "gb18030" });
  });

  test("REPLACE_MARGIN_BITS holds sub-5-bit multibyte leads to main", () => {
    const bytes = encode("big5", "測試專案");
    expect(readText(bytes)).toEqual({
      text: decodeAsMain(bytes),
      unsure: false,
      encoding: "gb18030",
    });
  });

  test("SURE_MARGIN_BITS flags multibyte leads between 5 and 10 bits", () => {
    const big5Close = encode("big5", "營營董公明試");
    const read = readText(big5Close);
    expect(read).not.toBeNull();
    if (read && read.text !== "營營董公明試") {
      expect(read.unsure).toBe(true);
    }
    const big5Right = encode("big5", "品質明細");
    expect(readText(big5Right)).toEqual({ text: "品質明細", unsure: true, encoding: "big5" });
  });

  test("SURE_SELF_BITS flags low-self-bit multibyte readings instead of reading wrong and sure", () => {
    const swedish = encode("windows-1252", "Åsa Åsa Åsa\n");
    const read = readText(swedish);
    expect(read).not.toBeNull();
    if (read && read.text !== "Åsa Åsa Åsa\n" && read.text !== decodeAsMain(swedish)) {
      expect(read.unsure).toBe(true);
    }
    const sjis = encode("shift_jis", "山田太郎\n");
    expect(readText(sjis)).toEqual({ text: "山田太郎\n", unsure: true, encoding: "shift_jis" });
  });

  test("MIN_NON_ASCII_SINGLE blocks 0- or 1-letter single-byte rivals from stealing GBK", () => {
    for (const text of ["玥hello", "奵hello"]) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toEqual({ text, unsure: false, encoding: "gb18030" });
    }
  });

  test("SINGLE_LONE_SURE_SCORE holds lone low-score single-byte rivals from stealing GBK or Shift-JIS", () => {
    const gbk = encode("gb18030", "hello哌world");
    expect(readText(gbk)).toEqual({ text: "hello哌world", unsure: false, encoding: "gb18030" });
    const halfKana = encode("shift_jis", "ｶﾀｶﾅ ﾆｭｳﾘｮｸ ｼｽﾃﾑ ｶﾀｶﾅ ﾆｭｳﾘｮｸ ｼｽﾃﾑ\n");
    const read = readText(halfKana);
    expect(read?.encoding).not.toBe("windows-874");
  });

  test("SINGLE_COMPETING_SURE_SCORE flags competing single-byte readings below 50", () => {
    const italian = encode("windows-1252", "caffè caffè città città project\n");
    const read = readText(italian);
    expect(read).not.toBeNull();
    if (
      read &&
      read.text !== "caffè caffè città città project\n" &&
      read.text !== decodeAsMain(italian)
    ) {
      expect(read.unsure).toBe(true);
    }
  });

  test("SINGLE_COMPETING_MARGIN flags competing single-byte readings with margin under 25", () => {
    const french = encode("windows-1252", "prénom café première prénom\n");
    const read = readText(french);
    expect(read).not.toBeNull();
    if (
      read &&
      read.text !== "prénom café première prénom\n" &&
      read.text !== decodeAsMain(french)
    ) {
      expect(read.unsure).toBe(true);
    }
  });

  test("SINGLE_COMPETING_MIN_LETTERS blocks short competing single-byte files from wrong and sure", () => {
    const russian = encode("windows-1251", "таблица сумма сумма\n");
    const read = readText(russian);
    expect(read).not.toBeNull();
    if (read && read.text !== "таблица сумма сумма\n" && read.text !== decodeAsMain(russian)) {
      expect(read.unsure).toBe(true);
    }
  });

  test("SINGLE_COMPETING_LATIN_MIN_BEYOND flags competing Latin files with fewer than 4 non-ASCII letters", () => {
    const czech = encode("windows-1250", "úpěl den čtvrtek meeting budget\n");
    const read = readText(czech);
    expect(read).not.toBeNull();
    if (
      read &&
      read.text !== "úpěl den čtvrtek meeting budget\n" &&
      read.text !== decodeAsMain(czech)
    ) {
      expect(read.unsure).toBe(true);
    }
  });

  test("windows-1258 combining marks attach only to vowels, never stealing UTF-16BE CJK", () => {
    const bytes = utf16("売上売上売", "be", false);
    const read = readText(bytes);
    expect(read).toEqual({ text: "売上売上売", unsure: false, encoding: "utf-16be" });
  });
});
