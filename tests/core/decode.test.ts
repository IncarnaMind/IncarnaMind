import { describe, expect, test, vi } from "vitest";
import {
  decodeDefaultOrder,
  decodeDocumentText,
  decodeWithEncoding,
  readText,
} from "../../src/core/documents/decode";
import { hasLatinWordGbShape } from "../../src/core/documents/encodingChoice";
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

describe("Every encoding threshold constant is pinned by a boundary test (#4032)", () => {
  test("UTF8_DAMAGED_TEXT_SHARE (0.5): 50% valid UTF-8 high bytes keeps lossy UTF-8; 33% lets 1252 decode flagged", () => {
    const at50 = new Uint8Array([
      ...new TextEncoder().encode("Nà "),
      ...encode("windows-1252", "café thé "),
    ]);
    expect(readText(at50)).toEqual({
      text: decodeDefaultOrder(at50),
      unsure: true,
      encoding: "utf-8",
    });
    const below50 = new Uint8Array([
      ...new TextEncoder().encode("Nà "),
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
    const read = readText(encode("windows-1252", "caffè città item data note text\n"));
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

  test("SINGLE_THAI_MIN_LETTERS (12), hasThaiVowel and Thai score (50): short, vowelless or low-score Thai stays flagged", () => {
    expect(readText(encode("windows-874", "การประชุม\n"))).toEqual({
      text: "การประชุม\n",
      unsure: true,
      encoding: "windows-874",
    });
    // Consonant-only Thai with >= 12 letters and score >= 50 stays flagged without a vowel mark.
    expect(readText(encode("windows-874", "กรงคนทรมนกรงคนทรมนกรงคนทรมน\n"))).toEqual({
      text: "กรงคนทรมนกรงคนทรมนกรงคนทรมน\n",
      unsure: true,
      encoding: "windows-874",
    });
    // Lone Thai with a vowel and >= 12 letters but score < 50 (42) stays flagged.
    expect(readText(encode("windows-874", "การประชุมกขคฆงจฉชซฌญฎฏฐฑฒณด\n"))).toEqual({
      text: "การประชุมกขคฆงจฉชซฌญฎฏฐฑฒณด\n",
      unsure: true,
      encoding: "windows-874",
    });
    const noSpaceThai = "การประชุมพรุ่งนี้เริ่มเวลาบ่ายสามโมงตรงที่ห้องใหญ่มาก\n";
    expect(readText(encode("windows-874", noSpaceThai))).toEqual({
      text: noSpaceThai,
      unsure: false,
      encoding: "windows-874",
    });
  });

  test("single-accent Western prose (German, Italian curly quotes, Dutch) and lower-trigram languages (Finnish, Hungarian, Estonian) override GB18030", () => {
    const sureCases: [string, string][] = [
      ["windows-1252", "Die Ergebnisse zeigen eine deutliche Steigerung beim Umsatz im März.\n"],
      [
        "windows-1252",
        "Dell’Orto e l’hotel della stazione aprono domani mattina per la riunione del gruppo locale.\n",
      ],
      [
        "windows-1252",
        "We bespreken morgen nieuwe ideeën en één duidelijk voorstel voor het komende kwartaal.\n",
      ],
      [
        "windows-1252",
        "Huominen kokous alkaa kello kolme iltapäivän istunnossa salissa. Käsittelemme tämän neljänneksen myyntiluvut ja uudet suunnitelmat. Tuokaa mukananne tuotekuvaus ja päivitetyt hinnat kokoukseen. Lasku lähetettiin asiakkaalle eilen illalla sähköpostitse.\n",
      ],
      [
        "windows-1250",
        "A holnapi értekezlet három órakor kezdődik a teremben. Megbeszéljük az őszi értékesítést és az új terveket. Kérjük hozzák el a termékek leírását és az árakat. A számlát tegnap délután elküldtük az ügyfélnek.\n",
      ],
      [
        "windows-1257",
        "Homne koosolek algab kell kolm pärastlõunal saalis. Arutame selle kvartali müügiprognoosi ja järgmise aasta plaani. Palun võtke kaasa toodete kirjeldus ja uued hinnad. Arve saadeti kliendile eile õhtul tähtajaks.\n",
      ],
    ];
    for (const [encoding, text] of sureCases) {
      const bytes = encode(encoding, text);
      expect(() => new TextDecoder("gb18030", { fatal: true }).decode(bytes)).not.toThrow();
      expect(readText(bytes), text).toEqual({ text, unsure: false, encoding });
    }
    // Single accented letter where another fitting page reads it differently (0xEB = ë in 1252,
    // ė in 1257) reads right text with the unsure note rather than silent certainty.
    const nlOneAccent = "We bespreken morgen nieuwe ideeën voor het komende kwartaal.\n";
    const nlBytes = encode("windows-1252", nlOneAccent);
    expect(() => new TextDecoder("gb18030", { fatal: true }).decode(nlBytes)).not.toThrow();
    expect(readText(nlBytes)).toEqual({
      text: nlOneAccent,
      unsure: true,
      encoding: "windows-1252",
    });
  });

  test("GB_COLLISION_MIN_WORDS (4): two- or three-word colliding Latin stays gb18030; 4+ words override sure", () => {
    for (const shortLatin of ["Prüfung März\n", "Übermorgen Prüfungsberichte durchführen\n"]) {
      const bytes = encode("windows-1252", shortLatin);
      expect(readText(bytes), shortLatin).toEqual({
        text: decodeDefaultOrder(bytes),
        unsure: false,
        encoding: "gb18030",
      });
    }
    const germanSentence = "Die Prüfung der Bücher für März ist abgeschlossen.\n";
    expect(readText(encode("windows-1252", germanSentence))).toEqual({
      text: germanSentence,
      unsure: false,
      encoding: "windows-1252",
    });
  });

  test("every remaining GB18030 override check has a concrete Chinese witness that stays gb18030", () => {
    const witnesses: [string, string][] = [
      // 1. isGbCjkPunctPair: GB18030 full-width '？' (0xA3 0xBF) reads as Polish "Łż" in 1250.
      ["isGbCjkPunctPair", "Wszystkie zmiany ？opisano bardzo dobrze w nowym raporcie firmy.\n"],
      // 2. touchesLetter: single Han char after digit/space does not touch an ASCII letter.
      ["touchesLetter (digit)", "2与 note over table before order order.\n"],
      ["touchesLetter (code)", "B2项 order after list document note.\n"],
      ["touchesLetter (space)", "schedule amount 里 review with value document team.\n"],
      // 3. symbolsInPlace: GB18030 '块' (0xBF 0xE9) reads as Spanish "¿é" without closing '?'.
      [
        "symbolsInPlace",
        "El proyecto 块ahora tiene cuatro nuevas etapas en la lista del equipo.\n",
      ],
      // 4. longWords >= 4: short mixed Latin + single Han has fewer than 4 long words.
      ["longWords >= 4", "A轮\n"],
      // 5. score - scoreEnglishTrigrams >= 15: English prose with glued GBK Han or kana.
      [
        "leadOverEn (Han)",
        "Total and 控after Deploy Build under Node with Final 控before Report.\n",
      ],
      ["leadOverEn (kana)", "report after before and the スdocument schedule size with\n"],
    ];
    for (const [label, text] of witnesses) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), label).toEqual({
        text: decodeDefaultOrder(bytes),
        unsure: false,
        encoding: "gb18030",
      });
      expect(readText(bytes)?.text, label).toBe(text);
    }
  });

  test("GB18030 override stays unsure whenever another fitting Latin page reads the same bytes differently without >= 2 accented letters and a 25-point lead", () => {
    const unsureCases: [string, Uint8Array][] = [
      // Exact 1252 "Søren sekali banyak zaijian\n" (read as 1250 "Sřren...").
      [
        "soren-indonesian",
        new Uint8Array([
          0x53, 0xf8, 0x72, 0x65, 0x6e, 0x20, 0x73, 0x65, 0x6b, 0x61, 0x6c, 0x69, 0x20, 0x62, 0x61,
          0x6e, 0x79, 0x61, 0x6b, 0x20, 0x7a, 0x61, 0x69, 0x6a, 0x69, 0x61, 0x6e, 0x0a,
        ]),
      ],
      // Exact 1252 "François kasih xiexie monday\n" (read as 1257 "Franēois...").
      ["francois-indonesian", encode("windows-1252", "François kasih xiexie monday\n")],
      // CSV "María" row (1250 vs 1257).
      ["csv-maria", encode("windows-1250", "1,María,Brno,kasih,aktivni\n")],
      // Code comment "Brňo" (1250 read as 1252 "Bròo").
      ["code-comment-brno", encode("windows-1250", "// Brňo: route para cliente de zona\n")],
      // Swahili prose with "Søren" (1252 read as 1257 "Sųren").
      [
        "swahili-soren",
        encode(
          "windows-1252",
          "Habari za asubuhi ndugu yangu Søren tunakutana kesho ofisini kujadili mpango mpya wa kazi na bajeti ya mwaka huu katika mji wetu mkubwa sana.\n",
        ),
      ],
      // Witness for GB_COLLISION_COMPETING_MIN_BEYOND_LETTERS (2): 1257 leads 1252 by 44 points
      // (55 vs 11) on only 1 accented letter (ç -> ē).
      ["witness-min-2-accents", encode("windows-1252", "100,François,Brno,kasih,Anna\n")],
      // Witness for SINGLE_COMPETING_MARGIN (25) in override: 2 accented letters, 1257 leads 1252
      // by only 15 points (30 vs 15).
      ["witness-margin-25", encode("windows-1252", "François François kasih xiexie monday\n")],
    ];
    for (const [label, bytes] of unsureCases) {
      expect(() => new TextDecoder("gb18030", { fatal: true }).decode(bytes), label).not.toThrow();
      const read = readText(bytes);
      expect(read?.unsure, label).toBe(true);
    }
  });

  test("whole-file shape scan keeps a Chinese line past 64 KB intact even after German 1252 prose", () => {
    const germanLine = encode(
      "windows-1252",
      "Die Prüfung der Bücher für März ist abgeschlossen. Alle Änderungen sind in der aktuellen Fassung übersichtlich enthalten.\n",
    );
    const chineseLineText = "备注：第三季度结算完成，财务部已复核全部数据。\n";
    const chineseLine = encode("gb18030", chineseLineText);
    const reps = Math.ceil(70_000 / germanLine.length);
    const combined = new Uint8Array(reps * germanLine.length + chineseLine.length);
    for (let i = 0; i < reps; i++) combined.set(germanLine, i * germanLine.length);
    combined.set(chineseLine, reps * germanLine.length);

    expect(hasLatinWordGbShape(combined)).toBe(false);
    const read = readText(combined);
    expect(read?.encoding).toBe("gb18030");
    expect(read?.unsure).toBe(false);
    expect(read?.text.endsWith(chineseLineText)).toBe(true);
  });
});

describe("Strict GB18030 Chinese zero-diff bar and Western Latin collision override (#4032)", () => {
  test("named GB18030/GBK Chinese byte literals match the previous default reading to the byte", () => {
    const literals: [string, readonly number[]][] = [
      [
        "使用Station数据",
        [0xca, 0xb9, 0xd3, 0xc3, 0x53, 0x74, 0x61, 0x74, 0x69, 0x6f, 0x6e, 0xca, 0xfd, 0xbe, 0xdd],
      ],
      [
        "使用 Station 数据",
        [
          0xca, 0xb9, 0xd3, 0xc3, 0x20, 0x53, 0x74, 0x61, 0x74, 0x69, 0x6f, 0x6e, 0x20, 0xca, 0xfd,
          0xbe, 0xdd,
        ],
      ],
      ["男,女,男", [0xc4, 0xd0, 0x2c, 0xc5, 0xae, 0x2c, 0xc4, 0xd0]],
      ["甲A乙B丙C", [0xbc, 0xd7, 0x41, 0xd2, 0xd2, 0x42, 0xb1, 0xfb, 0x43]],
      ["第A章", [0xb5, 0xda, 0x41, 0xd5, 0xc2]],
      ["你A我B", [0xc4, 0xe3, 0x41, 0xce, 0xd2, 0x42]],
      ["朱镕基", [0xd6, 0xec, 0xe9, 0x46, 0xbb, 0xf9]],
      ["镕", [0xe9, 0x46]],
      [
        "王喆 李玥 张祎",
        [0xcd, 0xf5, 0x86, 0xb4, 0x20, 0xc0, 0xee, 0xab, 0x68, 0x20, 0xd5, 0xc5, 0xb5, 0x74],
      ],
      [
        "龍門石窟與雲岡",
        [0xfd, 0x88, 0xe9, 0x54, 0xca, 0xaf, 0xbf, 0xdf, 0xc5, 0x63, 0xeb, 0x85, 0x8c, 0xf9],
      ],
    ];
    for (const [text, expectedBytes] of literals) {
      const bytes = new Uint8Array(expectedBytes);
      expect([...encode("gb18030", text)], text).toEqual(expectedBytes);
      expect(readText(bytes), text).toEqual({
        text: decodeDefaultOrder(bytes),
        unsure: false,
        encoding: "gb18030",
      });
      expect(readText(bytes)?.text, text).toBe(text);
    }
    const mixedLatinAndHan = [
      "T恤",
      "U盘",
      "X光",
      "A股",
      "Q版",
      "B站UP主",
      "e人i人",
      "AA制",
      "N次",
      "IT部",
      "OK吧",
      "PK赛",
      "QQ号",
      "Apple暨Google",
      "Tom和Jerry",
      "A或B",
      "答B",
      "iOS版",
      "Mac版",
      "K歌",
      "A轮",
      "D盘",
      "app里",
      "PPT里",
      "GitHub上",
      "Zoom会",
      "word版",
      "pdf版",
      "Yes是",
      "No否",
      "Plus或Pro",
      "按DOI",
      "玥hello",
      "王Sir",
      "李Lily",
      "张Tom",
      "Jack马",
      "product,qty\nT恤,2\nU盘,1\n",
      "Meeting w/ Lily李 and Tom张\n",
      "Word（.docx）",
      "Markdown（.md）",
    ];
    for (const text of mixedLatinAndHan) {
      const bytes = encode("gb18030", text);
      expect(readText(bytes), text).toEqual({
        text: decodeDefaultOrder(bytes),
        unsure: false,
        encoding: "gb18030",
      });
      expect(readText(bytes)?.text, text).toBe(text);
    }
    // Full-width CJK punctuation fails the Latin-word shape check immediately.
    for (const text of ["Word（.docx）", "Markdown（.md）"]) {
      const bytes = encode("gb18030", text);
      expect(hasLatinWordGbShape(bytes), text).toBe(false);
    }
  });

  test("GB18030 pinyin tone letters, GBK kana/Greek/Cyrillic next to Latin, and single Han after codes/digits have 0 diffs from main", () => {
    let state = 40379911;
    const rng = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)] as T;
    const pinyinSyllables = [
      "zhōng",
      "guó",
      "běi",
      "jīng",
      "shàng",
      "hǎi",
      "nǚ",
      "lǜ",
      "xué",
      "shēng",
      "gōng",
      "zuò",
      "bào",
      "gào",
      "míng",
      "tiān",
      "xià",
      "wǔ",
      "dà",
      "jiā",
      "hǎo",
      "xiè",
      "xie",
      "qǐng",
      "wèn",
      "duō",
      "shǎo",
      "qián",
    ];
    const gbkKana = [
      ..."あいうえおかきくけこさしすせそたちつてとなにぬねのアイウエオカキクケコサシスセソタチツテト",
    ];
    const gbkGreek = [..."αβγδεζηθικλμνξοπρστυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ"];
    const gbkCyrillic = [..."абвгдеёжзийклмнопрстуфхцчшщъыьэюяАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"];
    const singleHan = [
      ..."项类版第个条行列表值号级层组段章页份件次轮股盘光会人部赛制和或与里上中下前后左右",
    ];
    const asciiWords = [
      "report",
      "schedule",
      "document",
      "table",
      "order",
      "note",
      "team",
      "value",
      "review",
      "status",
      "budget",
      "client",
      "update",
      "project",
      "summary",
      "before",
      "after",
      "with",
      "from",
      "over",
      "under",
      "list",
      "item",
      "size",
      "amount",
    ];
    const codes = ["A1", "B2", "C3", "D4", "V1", "V2", "V3", "Q1", "Q2", "1", "2", "3", "10", "25"];
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
    let checked = 0;
    let diffs = 0;
    for (let i = 0; i < 4_000; i++) {
      const kind = i % 4;
      let text = "";
      if (kind === 0) {
        // Pinyin with GBK tone letters inside Latin words.
        const n = 4 + Math.floor(rng() * 10);
        text = Array.from({ length: n }, () =>
          rng() < 0.65 ? pick(pinyinSyllables) : pick(asciiWords),
        ).join(" ");
      } else if (kind === 1) {
        // GBK kana, Greek, or Cyrillic glued to Latin words.
        const pool = i % 12 === 1 ? gbkKana : i % 12 === 5 ? gbkGreek : gbkCyrillic;
        const words = Array.from({ length: 6 + Math.floor(rng() * 8) }, () => pick(asciiWords));
        const count = 1 + Math.floor(rng() * 3);
        for (let k = 0; k < count; k++) {
          const idx = Math.floor(rng() * words.length);
          const ch = pick(pool);
          words[idx] = rng() < 0.5 ? `${ch}${words[idx]}` : `${words[idx]}${ch}`;
        }
        text = words.join(" ");
      } else if (kind === 2) {
        // Single Han after Latin codes or digits in lists.
        const n = 4 + Math.floor(rng() * 8);
        text = Array.from({ length: n }, (_, k) =>
          k % 2 === 0 ? `${pick(codes)}${pick(singleHan)}` : pick(asciiWords),
        ).join(" ");
      } else {
        // Space-separated single Han mixed with ASCII words.
        const words = Array.from({ length: 6 + Math.floor(rng() * 8) }, () => pick(asciiWords));
        words[Math.floor(rng() * words.length)] = pick(singleHan);
        text = words.join(" ");
      }
      const bytes = encode("gb18030", `${text}\n`);
      let validUtf8 = false;
      try {
        strictUtf8.decode(bytes);
        validUtf8 = true;
      } catch {
        // Expected for GB18030.
      }
      checked++;
      const read = readText(bytes);
      const expected = decodeDefaultOrder(bytes);
      if (
        read === null ||
        read.text !== expected ||
        read.unsure !== false ||
        read.encoding !== (validUtf8 ? "utf-8" : "gb18030")
      ) {
        diffs++;
      }
    }
    expect(checked).toBe(4_000);
    expect(diffs).toBe(0);
  });

  test("10,000 generated Chinese GB18030/GBK files across Simplified, Traditional, mixed English, 1-char cells and rare names have 0 diffs from main", () => {
    let state = 40372026;
    const rng = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)] as T;
    const simp = [
      ..."的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指",
    ];
    const trad = [
      ..."龍門石窟與雲岡臺灣經濟發展報告會議紀錄員工手冊專案計畫書銷售金額日期陳志明林美玲黃建國張淑芬李家豪業務部會計部技術部營業收入較去年同期增加海外市場加強通路控制營運成本",
    ];
    const rare = [..."镕喆玥祎堃昇昊婕璐歆琪睿涵熙煜宸梓轩茗瑜瑾晟曜"];
    const asciiWords = [
      "Station",
      "Report",
      "Data",
      "Model",
      "API",
      "SQL",
      "CSV",
      "React",
      "Node",
      "Server",
      "Client",
      "Status",
      "Total",
      "Price",
      "Date",
      "Name",
      "Value",
      "Team",
      "Review",
      "Draft",
      "Final",
      "the",
      "and",
      "for",
      "with",
      "from",
      "under",
      "after",
      "before",
    ];
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
    let checked = 0;
    let diffs = 0;
    for (let i = 0; i < 10_000; i++) {
      const mode = i % 8;
      let text = "";
      if (mode === 0) {
        const len = 1 + Math.floor(rng() * 80);
        text = Array.from({ length: len }, () => pick(simp)).join("");
      } else if (mode === 1) {
        const len = 1 + Math.floor(rng() * 80);
        text = Array.from({ length: len }, () => pick(trad)).join("");
      } else if (mode === 2) {
        const len = 2 + Math.floor(rng() * 20);
        text = Array.from({ length: len }, () =>
          rng() < 0.5 ? pick(simp) + pick(simp) : pick(asciiWords),
        ).join(rng() < 0.5 ? " " : "");
      } else if (mode === 3) {
        const len = 2 + Math.floor(rng() * 16);
        const sep = pick([",", ";", "\t", " "]);
        text = Array.from({ length: len }, () =>
          rng() < 0.7 ? pick(simp) : String.fromCharCode(65 + Math.floor(rng() * 26)),
        ).join(sep);
      } else if (mode === 4) {
        const len = 1 + Math.floor(rng() * 8);
        text = Array.from({ length: len }, () => pick(simp) + pick(rare)).join(" ");
      } else if (mode === 5) {
        const len = 6 + Math.floor(rng() * 14);
        const words = Array.from({ length: len }, () => pick(asciiWords));
        const count = 1 + Math.floor(rng() * 4);
        for (let k = 0; k < count; k++) {
          const idx = Math.floor(rng() * words.length);
          const han = rng() < 0.3 ? pick(rare) : rng() < 0.6 ? pick(trad) : pick(simp);
          words[idx] = rng() < 0.5 ? `${han}${words[idx]}` : `${words[idx]}${han}`;
        }
        text = words.join(" ");
      } else if (mode === 6) {
        // 1..3 characters alone (including rare and Traditional).
        const len = 1 + Math.floor(rng() * 3);
        text = Array.from({ length: len }, () =>
          rng() < 0.4 ? pick(rare) : rng() < 0.7 ? pick(trad) : pick(simp),
        ).join("");
      } else {
        // Long Simplified + Traditional + English mixed paragraph (300..1000 chars).
        const len = 120 + Math.floor(rng() * 250);
        text = Array.from({ length: len }, () =>
          rng() < 0.15 ? ` ${pick(asciiWords)} ` : rng() < 0.5 ? pick(simp) : pick(trad),
        ).join("");
      }
      const bytes = encode("gb18030", `${text}\n`);
      let validUtf8 = false;
      try {
        strictUtf8.decode(bytes);
        validUtf8 = true;
      } catch {
        // Expected for GB18030 Chinese.
      }
      checked++;
      const read = readText(bytes);
      const expected = decodeDefaultOrder(bytes);
      if (
        read === null ||
        read.text !== expected ||
        read.unsure !== false ||
        read.encoding !== (validUtf8 ? "utf-8" : "gb18030")
      ) {
        diffs++;
      }
    }
    expect(checked).toBe(10_000);
    expect(diffs).toBe(0);
  });

  test("Western single-byte sentences colliding with GB18030 read sure in their true encoding", () => {
    const cases: [string, string][] = [
      ["windows-1252", "Die Prüfung der Bücher für März ist abgeschlossen.\n"],
      ["windows-1252", "Les élèves présenteront leurs travaux de l’année.\n"],
      ["windows-1252", "Vamos discutir a situação das vendas e as informações.\n"],
      ["windows-1252", "Vi går igenom försäljningen och årsrapporten i år.\n"],
      [
        "windows-1250",
        "A holnapi értekezlet három órakor kezdődik a teremben. Megbeszéljük az őszi értékesítést és az új terveket.\n",
      ],
      ["windows-1250", "Nowy harmonogram obowiązuje od przyszłego poniedziałku.\n"],
      ["windows-1250", "Vom discuta vânzările din acest trimestru şi planul.\n"],
    ];
    for (const [encoding, text] of cases) {
      const bytes = encode(encoding, text);
      // Confirm each case actually collides with strict GB18030 before testing override.
      expect(() => new TextDecoder("gb18030", { fatal: true }).decode(bytes)).not.toThrow();
      expect(readText(bytes), text).toEqual({ text, unsure: false, encoding });
      expect(decodeDocumentText(bytes, encoding)).toBe(text);
    }
  });
});

describe("Control-delimited files, mixed-script boundaries, damaged ASCII and language families (#4032)", () => {
  test("non-zero-byte files with multiple control codes are never refused as binary", () => {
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

  test("single non-Latin word in an English line is never misread as sure Latin prose", () => {
    // Exact Windows-1255 bytes for "Please send the invoice to ראיץי.\n" — must never decode sure as Czech "řáéňé".
    const hebrewInEnglish = new Uint8Array([
      0x50, 0x6c, 0x65, 0x61, 0x73, 0x65, 0x20, 0x73, 0x65, 0x6e, 0x64, 0x20, 0x74, 0x68, 0x65,
      0x20, 0x69, 0x6e, 0x76, 0x6f, 0x69, 0x63, 0x65, 0x20, 0x74, 0x6f, 0x20, 0xf8, 0xe1, 0xe9,
      0xf2, 0xe9, 0x2e, 0x0a,
    ]);
    const hebrewRead = readText(hebrewInEnglish);
    expect(hebrewRead).not.toBeNull();
    expect(hebrewRead?.unsure).toBe(true);
    expect(hebrewRead?.text === "Please send the invoice to řáéňé.\n" && !hebrewRead.unsure).toBe(
      false,
    );

    const singleForeignWords: [string, Uint8Array][] = [
      ["Greek in English", encode("windows-1253", "Please send the invoice to Αθήνα.\n")],
      ["Cyrillic 1251 in English", encode("windows-1251", "Please send the invoice to встреча.\n")],
      ["Cyrillic KOI8-R in English", encode("koi8-r", "Please send the invoice to встреча.\n")],
      ["Arabic in English", encode("windows-1256", "Please send the invoice to تقرير.\n")],
      ["Thai in English", encode("windows-874", "Please send the invoice to กรุงเทพ.\n")],
    ];
    for (const [label, bytes] of singleForeignWords) {
      const read = readText(bytes);
      expect(read, label).not.toBeNull();
      expect(read?.unsure, label).toBe(true);
    }
  });

  test("damaged-ASCII symbols, stray high bytes, short high-byte junk and non-zero UTF-16 stay unsure", () => {
    const ascii = (s: string) => new TextEncoder().encode(s);
    const mustNotBeSure: [string, Uint8Array][] = [
      [
        "1,‰50.00",
        new Uint8Array([
          0x54, 0x6f, 0x74, 0x61, 0x6c, 0x20, 0x61, 0x6d, 0x6f, 0x75, 0x6e, 0x74, 0x20, 0x64, 0x75,
          0x65, 0x3a, 0x20, 0x31, 0x2c, 0x89, 0x35, 0x30, 0x2e, 0x30, 0x30, 0x0a,
        ]),
      ],
      ["1,2™0.00", new Uint8Array([...ascii("Total amount due: 1,2"), 0x99, ...ascii("0.00\n")])],
      [
        "updat².",
        new Uint8Array([...ascii("The service restarted after the updat"), 0xb2, 0x2e, 0x0a]),
      ],
      ["Fridaž.", new Uint8Array([...ascii("Please send the invoice by Frida"), 0x9e, 0x2e, 0x0a])],
      ["Fridaž exact", new Uint8Array([0x46, 0x72, 0x69, 0x64, 0x61, 0x9e])],
      ["duÿ exact", new Uint8Array([0x64, 0x75, 0xff])],
      ["Tßtal … ¸ exact", new Uint8Array([0x54, 0xdf, 0x74, 0x61, 0x6c, 0x20, 0x85, 0x20, 0xb8])],
      ["envoyeœ exact", new Uint8Array([0x65, 0x6e, 0x76, 0x6f, 0x79, 0x65, 0x9c])],
      ["74 68 85 20", new Uint8Array([0x74, 0x68, 0x85, 0x20])],
      ["6c 92 20", new Uint8Array([0x6c, 0x92, 0x20])],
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

    // Exact-byte short literals pinned to their current readings without special-case rules.
    expect(readText(new Uint8Array([0x74, 0x68, 0x85, 0x20]))).toEqual({
      text: "th… ",
      unsure: true,
      encoding: "windows-1252",
    });
    expect(readText(new Uint8Array([0x6c, 0x92, 0x20]))).toEqual({
      text: "l’ ",
      unsure: true,
      encoding: "windows-1252",
    });
    expect(
      readText(new Uint8Array([0x20, 0x73, 0x6f, 0xed, 0x0a, 0x2a, 0x38, 0x0a, 0xe1, 0xed, 0x79])),
    ).toEqual({
      text: " soí\n*8\náíy",
      unsure: false,
      encoding: "windows-1252",
    });

    // Legitimate everyday symbols in place still read sure in English Windows-1252 prose.
    for (const text of [
      "The warehouse floor area is 18 m² after the extension.\n",
      "Store the samples at 20 °C ± 0.5 °C until the audit finishes.\n",
      "Total invoice due before Friday: €1,250.00 — €250.00 deposit — “paid in full.”\n",
    ]) {
      expect(readText(encode("windows-1252", text)), text).toEqual({
        text,
        unsure: false,
        encoding: "windows-1252",
      });
    }
  });

  test("threshold witnesses pin non-Latin word minimum, UTF-8 run purity and all-beyond-ASCII Latin reject", () => {
    // SINGLE_NON_LATIN_MIN_WORDS (3): 1 and 2 Greek words stay unsure; 3 Greek words become sure.
    expect(readText(encode("windows-1253", "See: συνάντηση.\n"))?.unsure).toBe(true);
    expect(readText(encode("windows-1253", "See: συνάντηση αρχίζει.\n"))?.unsure).toBe(true);
    expect(readText(encode("windows-1253", "See: συνάντηση αρχίζει τρεις.\n"))).toEqual({
      text: "See: συνάντηση αρχίζει τρεις.\n",
      unsure: false,
      encoding: "windows-1253",
    });

    // utf8HighByteShare run-purity rule keeps single-byte Thai (accidental 3-byte triples) and
    // KOI8-R (accidental 2-byte pairs) sure rather than misclassifying them as damaged UTF-8.
    const thaiWithAccidentalTriples =
      "ตารางงานใหม่จะเริ่มใช้ตั้งแต่วันจันทร์หน้าเป็นต้นไป ผลประกอบการแสดงการเติบโตอย่างต่อเนื่องในไตรมาสนี้ เราต้องจัดทำบทสรุปฉบับสมบูรณ์เสนอต่อผู้บริหาร การเปลี่ยนแปลงทั้งหมดอยู่ในเอกสารฉบับล่าสุดแล้ว การประชุมพรุ่งนี้เริ่มเวลาบ่ายสามโมงตรง\n";
    expect(readText(encode("windows-874", thaiWithAccidentalTriples))).toEqual({
      text: thaiWithAccidentalTriples,
      unsure: false,
      encoding: "windows-874",
    });
    const koi8WithAccidentalPairs = "Нужно подготовить отчёт для руководства.\n";
    expect(readText(encode("koi8-r", koi8WithAccidentalPairs))).toEqual({
      text: koi8WithAccidentalPairs,
      unsure: false,
      encoding: "koi8-r",
    });

    // Latin all-beyond-ASCII reject: 3-letter Hebrew word "שלם\n" must not decode as Windows-1252 "ùìí\n".
    const hebrewWord = new Uint8Array([0xf9, 0xec, 0xed, 0x0a]);
    const hebrewRead = readText(hebrewWord);
    expect(hebrewRead).not.toBeNull();
    expect(hebrewRead?.encoding).not.toBe("windows-1252");
    expect(hebrewRead?.text).not.toBe("ùìí\n");
  });

  test("Baltic (1257), South Slavic (1250) and short Italian (1252) read cleanly", () => {
    const families: [string, string, string][] = [
      [
        "Lithuanian (windows-1257)",
        "windows-1257",
        "Rytojaus susitikimas prasidės trečią valandą po pietų. Aptarsime šio ketvirčio pardavimus ir metinį planą. Prašome atsinešti produktų aprašymą ir naujas kainas. Sąskaita klientui buvo išsiųsta vakar vakare. Laukiame jūsų patvirtinimo iki šios savaitės pabaigos.\n",
      ],
      [
        "Latvian (windows-1257)",
        "windows-1257",
        "Rītdienas sanāksme sāksies pulksten trijos pēcpusdienā. Pārrunāsim šī ceturkšņa pārdošanu un gada plānu. Lūdzu, paņemiet līdzi produktu aprakstu un jaunās cenas. Rēķins klientam tika nosūtīts vakar vakarā. Gaidām jūsu apstiprinājumu līdz šīs nedēļas beigām.\n",
      ],
      [
        "Estonian (windows-1257)",
        "windows-1257",
        "Homne koosolek algab kell kolm pärastlõunal saalis. Arutame selle kvartali müüki ja järgmise aasta plaani. Palun võtke kaasa toodete kirjeldus ja uued hinnad. Arve saadeti kliendile eile õhtul tähtajaks. Ootame teie kinnitust enne selle nädala lõppu.\n",
      ],
      [
        "Slovenian (windows-1250)",
        "windows-1250",
        "Jutrišnji sestanek se začne ob treh popoldne v dvorani. Obravnavali bomo prodajo v tem četrtletju in letni načrt. Prosimo, prinesite opis izdelkov in nove cene. Račun je bil stranki poslan včeraj zvečer. Čakamo na vašo potrditev pred koncem tega tedna.\n",
      ],
      [
        "Croatian (windows-1250)",
        "windows-1250",
        "Sutrašnji sastanak počinje u tri sata poslijepodne. Raspravit ćemo o prodaji u ovom tromjesečju i planu. Molimo donesite opis proizvoda i ažurirane cijene. Račun je poslan klijentu jučer poslijepodne. Čekamo vašu potvrdu prije kraja ovoga tjedna.\n",
      ],
      [
        "Bulgarian with word-initial ъ (windows-1251)",
        "windows-1251",
        "Новият ъгъл на сградата е завършен и проверен от екипа. Ъгловата маса в залата е подготвена за утрешната среща. Инженерът измери всеки ъгъл с новия ъгломер преди проверката. Всички промени са включени в последната версия на доклада.\n",
      ],
    ];
    for (const [label, encoding, text] of families) {
      expect(readText(encode(encoding, text)), label).toEqual({
        text,
        unsure: false,
        encoding,
      });
    }
    // Russian (KOI8-R) still rejects word-initial hard sign ъ while Bulgarian windows-1251 accepts it.
    const koi8BadStart = encode("koi8-r", "Новый ъгъл плана проверен.\n");
    expect(readText(koi8BadStart)?.encoding).not.toBe("koi8-r");

    // Short Italian must never be misread as Windows-1250/1257 ("caffč č").
    const shortItalian = [
      "Il caffè è pronto.\n",
      "La riunione di domani inizia alle tre del pomeriggio.\n",
      "Discuteremo le vendite e la qualità dei nuovi servizi.\n",
      "Per favore portate la descrizione e le novità sui prezzi.\n",
      "La fattura è stata inviata ieri sera al cliente.\n",
      "Attendiamo la vostra conferma entro venerdì prossimo.\n",
      "Il reparto finanziario ha verificato tutti i documenti.\n",
      "Il nuovo orario entrerà in vigore lunedì mattina.\n",
      "I risultati mostrano una crescita costante nell'attività.\n",
      "Dobbiamo preparare la relazione per la direzione già oggi.\n",
      "Tutte le modifiche sono incluse nell'ultima novità.\n",
    ];
    for (const text of shortItalian) {
      const bytes = encode("windows-1252", text);
      const read = readText(bytes);
      expect(read, text).not.toBeNull();
      expect(read?.text, text).toBe(text);
      const hasNonAscii = bytes.some((b) => b >= 0x80);
      expect(read?.encoding, text).toBe(hasNonAscii ? "windows-1252" : "utf-8");
    }
  });

  test("stray zero byte inside a UTF-8 character gives identical text in readText and viewer", () => {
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

  test("tied single-byte readings pick windows-1252 first (unsure), never lossy UTF-8", () => {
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

  test("long file whose 64 KiB sample matches multiple single-byte pages stays unsure when bytes past the sample diverge", () => {
    // First >64 KiB uses only bytes decoded identically and accepted by both windows-1252 (French)
    // and windows-1254 (Turkish): ç and ü plus ASCII. Byte 0xDD after 64 KiB is İ in windows-1254
    // vs Ý in windows-1252, so the reading must stay unsure rather than silently claiming sure.
    const turkishHeadLine = "Bu konuda üçüncü gün küçük grup için güçlü sunum sundu.\n";
    const head = turkishHeadLine.repeat(Math.ceil((66 * 1024) / turkishHeadLine.length));
    const turkishDoc = `${head}İstanbul toplantısı yarın saat üçte.\n`;
    const turkishRead = readText(encode("windows-1254", turkishDoc));
    expect(turkishRead).not.toBeNull();
    expect(turkishRead?.unsure).toBe(true);
    expect(turkishRead?.encoding).toBe("windows-1254");
    expect(turkishRead?.text).toContain("İstanbul");

    // Same 64 KiB ambiguity when windows-1252 scores higher on the sample (French prose with ç/ü
    // or English prose with en-dash 0x96) and 0xDD appears only past the 64 KiB window.
    const frenchSharedLine = "Un reçu sur un mur brun du sud, puis un fur et un jus pur.\n";
    const frenchSharedHead = frenchSharedLine.repeat(
      Math.ceil((66 * 1024) / frenchSharedLine.length),
    );
    const frenchTailBytes = encode("windows-1254", `${frenchSharedHead}İstanbul\n`);
    const frenchTailRead = readText(frenchTailBytes);
    expect(frenchTailRead).not.toBeNull();
    expect(frenchTailRead?.unsure).toBe(true);

    const englishDashLine = "Quarterly revenue rose – costs stayed steady across the board.\n";
    const englishHead = englishDashLine.repeat(Math.ceil((66 * 1024) / englishDashLine.length));
    const mixedBytes = encode("windows-1254", `${englishHead}İstanbul\n`);
    const mixedRead = readText(mixedBytes);
    expect(mixedRead).not.toBeNull();
    expect(mixedRead?.unsure).toBe(true);

    // Control: a >64 KiB French windows-1252 document whose sample contains é (not in Turkish)
    // and whose tail agrees with windows-1252 remains sure.
    const frenchLine = "Le café est fermé le dimanche après la réunion générale.\n";
    const frenchLong = frenchLine.repeat(Math.ceil((66 * 1024) / frenchLine.length));
    const frenchLongRead = readText(encode("windows-1252", frenchLong));
    expect(frenchLongRead).toEqual({
      text: frenchLong,
      unsure: false,
      encoding: "windows-1252",
    });
  });
});
