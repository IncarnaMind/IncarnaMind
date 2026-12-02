import { describe, expect, test, vi } from "vitest";
import {
  decodeDefaultOrder,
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

describe("Strict UTF-8, GB18030 and marked UTF-16 read to the bit as before (#4032)", () => {
  test("UTF-8, with and without its mark, byte for byte and sure", () => {
    for (const text of [ENGLISH, MIXED, "", "\ufeff标题\n正文", ...chinese.slice(0, 200)]) {
      const bytes = new TextEncoder().encode(text);
      expect(readText(bytes)).toEqual({
        text: decodeDefaultOrder(bytes),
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
          text: decodeDefaultOrder(bytes),
          unsure: false,
          encoding: `utf-16${endian}`,
        });
      }
    }
  });

  test("every GBK sentence of the interface matches the previous default reading, and non-UTF-8 GBK is sure", () => {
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
      expect(readText(bytes), text).toEqual({
        text: decodeDefaultOrder(bytes),
        unsure: false,
        encoding: validUtf8 ? "utf-8" : "gb18030",
      });
    }
    for (let at = 0; at < chinese.length; at += 10) {
      const bytes = encode("gb18030", chinese.slice(at, at + 10).join("\n"));
      const read = readText(bytes);
      expect(read?.text).toBe(decodeDefaultOrder(bytes));
      expect(read?.unsure, chinese.slice(at, at + 10).join("\n")).toBe(false);
    }
  });

  test("strict UTF-8 units, maths, scripts, U+FFFD and control bytes stay byte-for-byte and sure", () => {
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
      "Note \ufffd\n",
      "Name\u0001Größe\u0001Gewicht\u0001Jürgen\u0001182\n",
      `${ENGLISH}\u001a`,
      `${ENGLISH}\u0007${ENGLISH}`,
      "Line 1\u0085Line 2",
    ]) {
      const bytes = new TextEncoder().encode(text);
      expect(readText(bytes), text).toEqual({
        text: decodeDefaultOrder(bytes),
        unsure: false,
        encoding: "utf-8",
      });
    }
  });
});

describe("Literal cases and damaged-UTF-8, zero-byte and damaged-GBK handling (#4032)", () => {
  test.each([
    "推荐《となりのトトロ》。",
    "我们公司かわいい",
    "李測test",
    "詔鹡h",
    "谢伟の打印纸",
    "胶带面积：252の",
  ])("strict GB18030 literal %s reads sure with previous default text", (text) => {
    const bytes = encode("gb18030", text);
    expect(readText(bytes)).toEqual({
      text: decodeDefaultOrder(bytes),
      unsure: false,
      encoding: "gb18030",
    });
  });

  test("strict UTF-8 keeps backspaces in Status: ok\\b\\bOK done", () => {
    const text = "Status: ok\u0008\u0008OK done";
    const bytes = new TextEncoder().encode(text);
    expect(readText(bytes)).toEqual({
      text: decodeDefaultOrder(bytes),
      unsure: false,
      encoding: "utf-8",
    });
    expect(readText(bytes)?.text).toBe(text);
  });

  test("strict UTF-8 keeps backspaces in N\\bNAME", () => {
    const text = "N\u0008NAME";
    const bytes = new TextEncoder().encode(text);
    expect(readText(bytes)).toEqual({
      text: decodeDefaultOrder(bytes),
      unsure: false,
      encoding: "utf-8",
    });
    expect(readText(bytes)?.text).toBe(text);
  });

  test("Budget with UTF-8 € and Latin-1 caf<E9> stays lossy UTF-8, flagged, never 1252 or sure", () => {
    const bytes = new Uint8Array([
      ...new TextEncoder().encode("Budget: 1,200 € total.\nSee you at the caf"),
      0xe9,
      0x2e,
    ]);
    expect(readText(bytes)).toEqual({
      text: "Budget: 1,200 € total.\nSee you at the caf\ufffd.",
      unsure: true,
      encoding: "utf-8",
    });
  });

  test("Windows-1251 Ukrainian (дії/події) and Russian (Её) still read as windows-1251", () => {
    const ukrainian =
      "Усі важливі події цього тижня зафіксовано у звіті відділу планування. Наступні дії команди узгоджено на нараді у понеділок вранці. Фінансовий звіт за перший квартал передано керівництву для перевірки. Документи щодо постачання обладнання зберігаються у спільному архіві. Оновлений графік роботи підрозділу набуває чинності з наступного місяця.\n";
    expect(readText(encode("windows-1251", ukrainian))).toEqual({
      text: ukrainian,
      unsure: false,
      encoding: "windows-1251",
    });
    const russian =
      "Её доклад о результатах первого квартала представлен руководству компании. Отчёт о продажах за третий квартал согласован финансовым отделом. Встреча назначена на понедельник утром в главном переговорном зале. Документы по поставкам оборудования обновлены и проверены специалистами.\n";
    expect(readText(encode("windows-1251", russian))).toEqual({
      text: russian,
      unsure: false,
      encoding: "windows-1251",
    });
  });

  test("unmarked UTF-16LE 共25个字段。 decodes as that sentence, never GB18030", () => {
    const bytes = new Uint8Array([
      0x71, 0x51, 0x32, 0x00, 0x35, 0x00, 0x2a, 0x4e, 0x57, 0x5b, 0xb5, 0x6b, 0x02, 0x30,
    ]);
    const read = readText(bytes);
    expect(read?.encoding).not.toBe("gb18030");
    expect(read).toEqual({
      text: "共25个字段。",
      unsure: false,
      encoding: "utf-16le",
    });
  });

  test("stray zero bytes in UTF-8 are stripped; non-UTF-8 non-UTF-16 with a zero byte is refused", () => {
    const strayUtf8 = new TextEncoder().encode("Spring tides\u0000 happen at new moon.\n\u0000");
    expect(readText(strayUtf8)).toEqual({
      text: "Spring tides happen at new moon.\n",
      unsure: false,
      encoding: "utf-8",
    });
    const gbkWithZero = new Uint8Array([...encode("gb18030", "第一季度港口费用"), 0x00]);
    expect(readText(gbkWithZero)).toBeNull();
    const latinWithZero = new Uint8Array([...encode("windows-1252", "Le café "), 0x00]);
    expect(readText(latinWithZero)).toBeNull();
  });

  test("damaged GBK (cut last character or one bad byte) reads as GB18030 with U+FFFD, flagged, never single-byte", () => {
    const full = encode("gb18030", "第一季度港口费用为一百二十万元。\n明天下午三点开会。");
    const cut = full.subarray(0, full.length - 1);
    expect(readText(cut)).toEqual({
      text: "第一季度港口费用为一百二十万元。\n明天下午三点开会\ufffd",
      unsure: true,
      encoding: "gb18030",
    });
    for (const pos of [0, 4, 10, 20, full.length - 2, full.length - 1]) {
      const damaged = new Uint8Array(full);
      damaged[pos] = 0xff;
      const read = readText(damaged);
      expect(read, `bad byte at ${pos}`).toEqual({
        text: new TextDecoder("gb18030").decode(damaged),
        unsure: true,
        encoding: "gb18030",
      });
    }
  });
});

const FRENCH =
  "Le café de la gare ouvre à sept heures.\nRéunion prévue à l’hôtel de ville, côté rue.\n";
const PORTUGUESE = "Produto;Descrição;Preço\nCafé;Grão torrado;12,50\n";
const RUSSIAN = "Отчёт о продажах за третий квартал.\nВстреча назначена на понедельник.\n";

describe("Non-UTF-8 files broken under the previous default read right (#4032)", () => {
  test.each([
    ["Windows-1252 (French)", "windows-1252", FRENCH],
    ["Windows-1252 (Portuguese)", "windows-1252", PORTUGUESE],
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

  test("unmarked UTF-16LE and UTF-16BE (sure only when holding ASCII/space/digit/line-end zero bytes)", () => {
    for (const text of [
      ENGLISH.replace(/\r\n/g, "\n"),
      MIXED,
      "会议纪要第三季度销售报告\n",
      "本季度公司整体销售额同比增长百分之十二，其中华东地区贡献最大。\n",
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
    // Without ASCII/space/digit/line-end zero bytes, unmarked UTF-16 is never sure.
    for (const text of [
      "会议纪要第三季度销售报告",
      "本季度公司整体销售额同比增长百分之十二，其中华东地区贡献最大。",
    ]) {
      expect(readText(utf16(text, "le", false))).toEqual({
        text,
        unsure: true,
        encoding: "utf-16le",
      });
      expect(readText(utf16(text, "be", false))).toEqual({
        text,
        unsure: true,
        encoding: "utf-16be",
      });
    }
  });

  test("short single-byte words never differ from the previous default as wrong and sure", () => {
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
      if (read && read.text !== text && read.text !== decodeDefaultOrder(bytes)) {
        expect(read.unsure, text).toBe(true);
      }
    }
  });

  test("competing single-byte text is read and flagged", () => {
    const prices = "# Tarifs\n\nCafé crème : 3,50 €\nThé glacé : 4,20 €\n";
    expect(readText(encode("windows-1252", prices))).toEqual({
      text: prices,
      unsure: true,
      encoding: "windows-1252",
    });
  });

  test("decodeDocumentText decodes with the recorded label, or as the previous default when null", () => {
    const frenchBytes = encode("windows-1252", FRENCH);
    expect(decodeDocumentText(frenchBytes, "windows-1252")).toBe(FRENCH);
    expect(decodeDocumentText(frenchBytes, null)).toBe(decodeDefaultOrder(frenchBytes));
    expect(decodeDocumentText(frenchBytes, undefined)).toBe(FRENCH);
  });

  test("decodeWithEncoding logs with documentId before falling back on an unknown encoding label", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const frenchBytes = encode("windows-1252", FRENCH);
      expect(decodeWithEncoding(frenchBytes, "not-a-real-encoding", "doc-999")).toBe(FRENCH);
      expect(warn).toHaveBeenCalledOnce();
      expect(String(warn.mock.calls[0]?.[0])).toContain("doc-999");
      expect(String(warn.mock.calls[0]?.[0])).toContain("not-a-real-encoding");
    } finally {
      warn.mockRestore();
    }
  });

  test("control-delimited text (^A) reads as text, never refused as binary", () => {
    for (const [encoding, text] of [
      ["windows-1252", "Café\u0001Réunion prévue à sept heures\u0001Entrée côté rue\u0001Zoé\n"],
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

describe("T4: every remaining threshold constant is pinned by a boundary test (#4032)", () => {
  test("UTF8_DAMAGED_TEXT_SHARE (0.5): 50% valid UTF-8 high bytes keeps lossy UTF-8; 33% lets 1252 decode flagged", () => {
    const at50 = new Uint8Array([
      ...new TextEncoder().encode("à "),
      ...encode("windows-1252", "café thé "),
    ]);
    expect(readText(at50)).toEqual({
      text: decodeDefaultOrder(at50),
      unsure: true,
      encoding: "utf-8",
    });
    const below50 = new Uint8Array([
      ...new TextEncoder().encode("à "),
      ...encode("windows-1252", "café thé été "),
    ]);
    expect(readText(below50)).toMatchObject({ encoding: "windows-1252", unsure: true });
  });

  test("UTF8_SINGLE_SURE_MAX_SHARE (0.05): accidental UTF-8 pair >= 5% flags 1251; < 5% stays sure", () => {
    const atOrAbove = encode("windows-1251", "Её встреча назначена на понедельник.\n");
    expect(readText(atOrAbove)).toEqual({
      text: "Её встреча назначена на понедельник.\n",
      unsure: true,
      encoding: "windows-1251",
    });
    const below = encode(
      "windows-1251",
      "Её встреча назначена на понедельник утром в главном переговорном зале компании.\n",
    );
    expect(readText(below)).toEqual({
      text: "Её встреча назначена на понедельник утром в главном переговорном зале компании.\n",
      unsure: false,
      encoding: "windows-1251",
    });
  });

  test("DAMAGED_GB_MIN_HAN (3): 2 common Han + bad byte stays UTF-8; 3 common Han + bad byte reads as GB18030", () => {
    const twoHan = new Uint8Array([...encode("gb18030", "的的"), 0xff]);
    expect(readText(twoHan)).toMatchObject({ encoding: "utf-8", unsure: true });
    const threeHan = new Uint8Array([...encode("gb18030", "的的一"), 0xff]);
    expect(readText(threeHan)).toMatchObject({ encoding: "gb18030", unsure: true });
  });

  test("DAMAGED_GB_MIN_BITS (8): 3 middling Han + bad byte below 8 bits stays UTF-8; >= 8 bits reads as GB18030", () => {
    const below = new Uint8Array([...encode("gb18030", "第一表"), 0xff]);
    expect(readText(below)).toMatchObject({ encoding: "utf-8", unsure: true });
    const above = new Uint8Array([...encode("gb18030", "的一表"), 0xff]);
    expect(readText(above)).toMatchObject({ encoding: "gb18030", unsure: true });
  });

  test("UTF16_MIN_CJK (4): 3 CJK UTF-16LE chars with zero bytes are refused; 4 CJK chars decode", () => {
    expect(readText(utf16("共25个段", "le", false))).toBeNull();
    expect(readText(utf16("共25个字段。", "le", false))).toEqual({
      text: "共25个字段。",
      unsure: false,
      encoding: "utf-16le",
    });
  });

  test("REPLACE_MARGIN_BITS (5): unmarked UTF-16LE below 5 bits is refused; >= 5 bits decodes", () => {
    expect(readText(utf16("烻段段段0", "le", false))).toBeNull();
    expect(readText(utf16("汐汐汐汐0", "le", false))).toEqual({
      text: "汐汐汐汐0",
      unsure: true,
      encoding: "utf-16le",
    });
  });

  test("SURE_MARGIN_BITS (10): unmarked UTF-16LE lead between 5 and 10 bits is flagged; >= 10 bits is sure", () => {
    expect(readText(utf16("汐汐汐汐0", "le", false))).toEqual({
      text: "汐汐汐汐0",
      unsure: true,
      encoding: "utf-16le",
    });
    expect(readText(utf16("潮汐表港0", "le", false))).toEqual({
      text: "潮汐表港0",
      unsure: false,
      encoding: "utf-16le",
    });
  });

  test("MIN_NON_ASCII_SINGLE (1): symbol-only non-ASCII byte with low score stays unsure; English curly quotes/dash/ellipsis is sure", () => {
    const symbolOnly = new Uint8Array([0xa9, 0x20, 0x41, 0x0a]);
    expect(readText(symbolOnly)).toEqual({
      text: "© A\n",
      unsure: true,
      encoding: "windows-1252",
    });
    const englishQuotes = "“Hello,” she said — ‘not yet…’\n";
    expect(readText(encode("windows-1252", englishQuotes))).toEqual({
      text: englishQuotes,
      unsure: false,
      encoding: "windows-1252",
    });
  });

  test("SINGLE_NON_LATIN_MIN_WORDS (3): 2 Cyrillic words stay unsure; 3 Cyrillic words of 3+ letters can be sure", () => {
    expect(readText(encode("windows-1251", "Встреча завтра\n"))?.unsure).toBe(true);
    expect(readText(encode("windows-1251", "Встреча назначена на понедельник утром.\n"))).toEqual({
      text: "Встреча назначена на понедельник утром.\n",
      unsure: false,
      encoding: "windows-1251",
    });
  });

  test("SINGLE_LONE_SURE_SCORE (25): lone single-byte reading below 25 is flagged; >= 25 is sure", () => {
    expect(readText(encode("windows-1252", "café \n"))).toEqual({
      text: "café \n",
      unsure: true,
      encoding: "windows-1252",
    });
    expect(readText(encode("windows-1252", "café thé \n"))).toEqual({
      text: "café thé \n",
      unsure: false,
      encoding: "windows-1252",
    });
  });

  test("SINGLE_COMPETING_SURE_SCORE (50): competing single-byte reading below 50 is flagged", () => {
    const read = readText(encode("windows-1252", "caffè caffè città città project\n"));
    expect(read?.unsure).toBe(true);
  });

  test("SINGLE_COMPETING_MARGIN (25): competing single-byte reading with margin under 25 is flagged", () => {
    const read = readText(encode("windows-1252", "prénom café première prénom\n"));
    expect(read?.unsure).toBe(true);
  });

  test("SINGLE_COMPETING_MIN_LETTERS (24): competing single-byte reading with fewer than 24 letters is flagged", () => {
    const read = readText(encode("windows-1251", "сумма дела дата\n"));
    expect(read?.unsure).toBe(true);
  });

  test("SINGLE_COMPETING_LATIN_MIN_BEYOND (4): competing Latin reading with fewer than 4 non-ASCII chars is flagged", () => {
    const read = readText(
      encode("windows-1252", "La riunione della banca si tiene lunedi mattina in città, caffè.\n"),
    );
    expect(read).toEqual({
      text: "La riunione della banca si tiene lunedi mattina in città, caffè.\n",
      unsure: true,
      encoding: "windows-1252",
    });
  });
});

describe("Review regression literals: F1, F3, F4, F5c (#4032)", () => {
  test("F1: non-zero-byte files with multiple control codes are never refused as binary", () => {
    const hiveRow = new Uint8Array([
      0x31, 0x01, 0x4a, 0x6f, 0x73, 0xe9, 0x02, 0x41, 0x6e, 0x61, 0x01, 0x4d, 0x61, 0x64, 0x72,
      0x69, 0x64, 0x0a, 0x32, 0x01, 0x4c, 0x75, 0x69, 0x73, 0x02, 0x45, 0x76, 0x61, 0x01, 0x53,
      0x65, 0x76, 0x69, 0x6c, 0x6c, 0x61, 0x0a,
    ]);
    const hive30 = new Uint8Array(hiveRow.length * 15);
    for (let i = 0; i < 15; i++) hive30.set(hiveRow, i * hiveRow.length);
    const termBody =
      Array.from({ length: 40 }, (_, i) => `\x1b[32m[ok]\x1b[0m step ${i + 1} done\r\n`).join("") +
      "\x08".repeat(16);
    const termLog = new Uint8Array([...new TextEncoder().encode(termBody), 0xff, 0x0a]);

    for (const bytes of [hiveRow, hive30, termLog]) {
      const read = readText(bytes);
      expect(read).not.toBeNull();
      expect(read?.unsure).toBe(true);
      expect(read?.text).toBe(decodeDefaultOrder(bytes));
      expect(decodeDocumentText(bytes, read?.encoding)).toBe(read?.text);
    }
  });

  test("F3(iii): named damaged-ASCII, short high-byte and non-zero UTF-16 junk inputs are never sure", () => {
    const mustNotBeSure: [string, Uint8Array][] = [
      ["Fridaž (1252)", encode("windows-1252", "Meeting on Fridaž afternoon.\n")],
      ["Fridaž bare (1252)", encode("windows-1252", "Fridaž")],
      ["duÿ (1252)", encode("windows-1252", "Payment duÿ on Monday.\n")],
      ["duÿ bare (1252)", encode("windows-1252", "duÿ")],
      ["Tßtal … ¸ (1252)", encode("windows-1252", "Tßtal … ¸\n")],
      ["c8 ff 92 eb ec", new Uint8Array([0xc8, 0xff, 0x92, 0xeb, 0xec])],
      ["e0 ec c3 e6 d6", new Uint8Array([0xe0, 0xec, 0xc3, 0xe6, 0xd6])],
      ["ec e5 e0 cd ef", new Uint8Array([0xec, 0xe5, 0xe0, 0xcd, 0xef])],
      [
        "ac 25 54 68 45 5c d8 71 66 5a 64 57",
        new Uint8Array([0xac, 0x25, 0x54, 0x68, 0x45, 0x5c, 0xd8, 0x71, 0x66, 0x5a, 0x64, 0x57]),
      ],
      ["non-zero UTF-16 CJK", utf16("第一季度港口费用", "le", false)],
      ["non-zero UTF-16 CJK BE", utf16("第一季度港口费用", "be", false)],
      ["lone closing quote in ASCII", encode("windows-1252", "Please review th” report.\n")],
      ["lone trailing em-dash in ASCII", encode("windows-1252", "Check the amount— today.\n")],
      ["lone guillemet in ASCII", encode("windows-1252", "Pleas» confirm receipt.\n")],
    ];
    for (const [label, bytes] of mustNotBeSure) {
      const read = readText(bytes);
      expect(read, label).not.toBeNull();
      expect(read?.unsure, label).toBe(true);
    }
  });

  test("F4: stray zero byte inside a UTF-8 character gives identical text in readText and viewer", () => {
    const bytes = new Uint8Array([
      0x63, 0x61, 0x66, 0xc3, 0x00, 0xa9, 0x20, 0x61, 0x75, 0x20, 0x6c, 0x61, 0x69, 0x74, 0x0a,
    ]);
    const read = readText(bytes);
    expect(read).toEqual({
      text: "café au lait\n",
      unsure: false,
      encoding: "utf-8",
    });
    expect(decodeDocumentText(bytes, read?.encoding)).toBe("café au lait\n");
    expect(decodeWithEncoding(bytes, "utf-8")).toBe("café au lait\n");
  });

  test("F5(c): tied single-byte readings pick windows-1252 first (unsure), never lossy UTF-8", () => {
    const tied = encode("windows-1252", "koñ\n");
    const read = readText(tied);
    expect(read).toEqual({
      text: "koñ\n",
      unsure: true,
      encoding: "windows-1252",
    });
    // French 40-letter text with à/é/ô reads cleanly as windows-1252 (never U+FFFD).
    const french = "Le café est fermé le dimanche.\nMerci, à bientôt.\n";
    const readFrench = readText(encode("windows-1252", french));
    expect(readFrench?.text).toBe(french);
    expect(readFrench?.encoding).toBe("windows-1252");
  });
});
