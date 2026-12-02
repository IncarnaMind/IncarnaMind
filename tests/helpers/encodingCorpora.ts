/**
 * Generated corpora of text files for the encoding table (#4032): files the app read right before
 * this change (GBK and UTF-8 built from the interface's own strings), and the shapes a reader
 * found read wrong and sure (a Han character between Latin letters, GBK with kana, single words
 * in the near Latin, Cyrillic and Greek code pages, kanji-only EUC-JP, two-character GBK that is
 * also valid UTF-8, UTF-8 with one bad byte, text with control-code delimiters, one-byte files).
 * Each file has the text it was written from, or the text the app showed before when that is
 * the right reading. Seeded, so the table is the same on every run.
 */

import { JOYO_BY_FREQUENCY } from "../../src/core/documents/commonCharacters";
import { decodeDefaultOrder } from "../../src/core/documents/decode";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";
import { encodable, encode } from "./encodings";

export interface CorpusFile {
  bytes: Uint8Array;
  /** The text a right reading gives. */
  text: string;
}

/** A small seeded generator (mulberry32), so each corpus is the same on every run. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const pickWith =
  (random: () => number) =>
  <T>(list: readonly T[]): T =>
    list[Math.floor(random() * list.length)] as T;

const utf8 = (text: string) => new TextEncoder().encode(text);
const gbk = (text: string) => encode("gb18030", text);

/** The interface's Chinese strings GBK writes, without placeholders. */
const chineseStrings = (): string[] =>
  Object.values(zhCN)
    .map((text) => text.replace(/\{[^}]*\}/g, "").trim())
    .filter((text) => /\p{Script=Han}/u.test(text) && !text.includes("\n"))
    .filter((text) => encodable("gb18030", text));

const englishStrings = (): string[] =>
  Object.values(en)
    .map((text) => text.replace(/\{[^}]*\}/g, "").trim())
    .filter((text) => text !== "" && !text.includes("\n") && /^[\x20-\x7e]+$/.test(text));

const englishWords = (): string[] => [
  ...new Set(englishStrings().flatMap((text) => text.match(/[A-Za-z]{2,}/g) ?? [])),
];

const hanRuns = (text: string): string[] => text.match(/\p{Script=Han}+/gu) ?? [];

/**
 * Files the app read right before this change: GBK and UTF-8 built from the interface's strings,
 * as a title line, a two-line note, the note with CRLF line ends, Markdown, a CSV, and half
 * English half Chinese. `count` of each encoding.
 */
export function readRightBefore(count: number): { gbk: CorpusFile[]; utf8: CorpusFile[] } {
  const random = seeded(4032);
  const pick = pickWith(random);
  const chinese = chineseStrings();
  const english = englishStrings();
  const shapes: (() => string)[] = [
    () => `${pick(chinese)}\n`,
    () => `${pick(chinese)}\n${pick(chinese)}\n`,
    () => `${pick(chinese)}\r\n${pick(chinese)}\r\n`,
    () => `# ${pick(chinese)}\n\n${pick(chinese)}${pick(chinese)}\n\n- ${pick(chinese)}\n`,
    () =>
      [
        "名称,说明,数量",
        ...Array.from(
          { length: 2 + Math.floor(random() * 8) },
          (_, row) =>
            `${pick(hanRuns(pick(chinese)))},${pick(chinese).replaceAll(",", "，")},${row * 7}`,
        ),
      ]
        .join("\n")
        .concat("\n"),
    () => `${pick(english)}\n${pick(chinese)}\n${pick(english)}\n${pick(chinese)}\n`,
  ];
  const texts = Array.from({ length: count }, (_, at) =>
    (shapes[at % shapes.length] as () => string)(),
  );
  return {
    gbk: texts.map((text) => ({ bytes: gbk(text), text })),
    utf8: texts.map((text) => ({ bytes: utf8(text), text })),
  };
}

/** GBK with a Han run between Latin letters and no spaces, as "VS Code或Cursor编辑器" and "A和B". */
export function hanBetweenLatin(count: number): CorpusFile[] {
  const random = seeded(1);
  const pick = pickWith(random);
  const runs = [...new Set(chineseStrings().flatMap(hanRuns))].filter(
    (run) => [...run].length <= 4,
  );
  const words = englishWords();
  const capital = () => String.fromCharCode(65 + Math.floor(random() * 26));
  const shapes: (() => string)[] = [
    () => `${pick(words)}${pick(runs)}${pick(words)}\n`,
    () => `${capital()}${pick(runs)}${capital()}\n`,
    () => `${capital()}${pick(runs)}${capital()}${pick(runs)}\n`,
    () => `${pick(words)} ${pick(words)}${pick(runs)}${pick(words)}${pick(runs)}\n`,
    () => `${pick(runs)}${pick(words)}${pick(runs)}\n`,
  ];
  return Array.from({ length: count }, (_, at) => {
    const text = (shapes[at % shapes.length] as () => string)();
    return { bytes: gbk(text), text };
  });
}

const KATAKANA_WORDS = [
  "テレビ",
  "カワイイ",
  "アニメ",
  "ソニー",
  "ラーメン",
  "パソコン",
  "メール",
  "ゲーム",
  "データ",
  "サーバー",
  "クラウド",
  "コーヒー",
  "ホテル",
  "タクシー",
  "カメラ",
];

/** GBK of Han characters with a katakana word among them, as "文テレビ档". */
export function gbkWithKana(count: number): CorpusFile[] {
  const random = seeded(2);
  const pick = pickWith(random);
  const runs = [...new Set(chineseStrings().flatMap(hanRuns))];
  const one = () => {
    const run = pick(runs);
    return [...run].slice(0, 1 + Math.floor(random() * 3)).join("");
  };
  return Array.from({ length: count }, () => {
    const text = `${one()}${pick(KATAKANA_WORDS)}${one()}${random() < 0.5 ? "\n" : ""}`;
    return { bytes: gbk(text), text };
  });
}

/** Words of each language its single-byte code pages write, most with letters beyond ASCII. */
export const SINGLE_BYTE_WORDS: Readonly<Record<string, { encoding: string; words: string }>> = {
  French: {
    encoding: "windows-1252",
    words:
      "café élève hôtel forêt déjà où naïve garçon français théâtre réunion été année première équipe système numéro société crédit dépôt Noël Hélène château côté fenêtre tête âge reçu leçon façade bientôt général même très après voilà père mère frère Zoé Chloé Jérôme Agnès François Besançon Orléans Nîmes Évreux prénom",
  },
  German: {
    encoding: "windows-1252",
    words:
      "Größe Straße Mädchen Übung schön für über Bäcker Kühlschrank Fußball Prüfung Gebühr Grüße Äpfel Öl müde fünf Tür Bürger Schlüssel Brötchen Köln München Düsseldorf Jürgen Sören Zürich Österreich Gemüse Käse heißen weiß groß Gewicht Menge",
  },
  Spanish: {
    encoding: "windows-1252",
    words:
      "año señor niño mañana información canción también así está corazón jamón café España México Muñoz Peña Núñez Ibáñez León Cádiz Málaga pequeño compañía dirección teléfono número árbol lápiz fácil difícil",
  },
  Portuguese: {
    encoding: "windows-1252",
    words:
      "ação coração informação São João Conceição não pão mãe irmã avô avó você três português órgão lição maçã Brasília Goiânia descrição preço",
  },
  Swedish: {
    encoding: "windows-1252",
    words:
      "försäljning år öppen stängd Göteborg Malmö Västerås färg mörk blå grön hösten väder smörgås fröken Åsa Åke Örebro Linköping Jönköping räka storlek",
  },
  Italian: {
    encoding: "windows-1252",
    words: "città perché più però così università caffè lunedì martedì virtù Niccolò qualità",
  },
  Polish: {
    encoding: "windows-1250",
    words:
      "Kraków Łódź Gdańsk Poznań Wrocław żółw źle zażółć gęślą jaźń Łukasz Michał Wiśniewski Wójcik Zieliński dziękuję proszę część środa piątek miłość pieniądze książka mężczyzna imię nazwisko miasto",
  },
  Czech: {
    encoding: "windows-1250",
    words:
      "Dobrý den děkuji prosím Plzeň Brno Ostrava Jiří Kateřina Dvořák Černý příliš žluťoučký kůň úpěl ďábelské ódy čtvrtek středa léčba město řeka jméno příjmení",
  },
  Hungarian: {
    encoding: "windows-1250",
    words: "köszönöm Győr Pécs Szeged őszi gyümölcs tűz szőlő kenyér",
  },
  Russian: {
    encoding: "windows-1251",
    words:
      "встреча завтра сумма дела отчёт продажи протокол собрание спасибо помощь счёт подтвердить Иван Мария Пётр Ольга финансы кадры Москва привет документ таблица неделя имя отдел",
  },
  "Russian, lower case": {
    encoding: "koi8-r",
    words:
      "встреча завтра сумма дела отчёт продажи протокол собрание спасибо помощь счёт подтвердить иван мария пётр ольга финансы кадры москва привет документ таблица неделя имя отдел",
  },
  Greek: {
    encoding: "windows-1253",
    words:
      "Αθήνα συνάντηση πωλήσεις τιμολόγιο ευχαριστώ λογιστήριο Γιώργος Μαρία Νίκος Ελένη καλημέρα Θεσσαλονίκη πρόγραμμα έγγραφο όνομα τμήμα ποσό",
  },
  Turkish: {
    encoding: "windows-1254",
    words:
      "teşekkürler İstanbul Ankara İzmir Muğla Çorum şirket çalışan toplantı yıllık satış Ayşe Mehmet Gülşen İbrahim güzel öğrenci ışık şehir tutar",
  },
};

/** Phrases of one to three words and CSV headers, in `language`'s code page. */
export function singleByteWords(language: string, count: number): CorpusFile[] {
  const entry = SINGLE_BYTE_WORDS[language];
  if (!entry) throw new Error(`No words for ${language}.`);
  const random = seeded(language.length * 101 + count);
  const pick = pickWith(random);
  const words = entry.words.split(" ");
  return Array.from({ length: count }, (_, at) => {
    const many = 1 + Math.floor(random() * 3);
    const chosen = Array.from({ length: many }, () => pick(words));
    const text =
      at % 3 === 2 ? `${chosen.join(random() < 0.5 ? ";" : ",")}\n` : `${chosen.join(" ")}\n`;
    return { bytes: encode(entry.encoding, text), text };
  });
}

/** Kanji-only EUC-JP of `length` common kanji, as a name or a heading is. */
export function kanjiOnly(length: number, count: number): CorpusFile[] {
  const random = seeded(length * 7);
  const common = [...JOYO_BY_FREQUENCY]
    .slice(0, 1500)
    .filter((kanji) => encodable("euc-jp", kanji));
  const pick = pickWith(random);
  return Array.from({ length: count }, () => {
    const text = `${Array.from({ length }, () => pick(common)).join("")}\n`;
    return { bytes: encode("euc-jp", text), text };
  });
}

/** Every two Han characters side by side in the interface's strings whose GBK is valid UTF-8, alone in a file. */
export function twoCharacterGbkValidUtf8(): CorpusFile[] {
  const pairs = new Set<string>();
  for (const run of chineseStrings().flatMap(hanRuns)) {
    const chars = [...run];
    for (let at = 0; at + 1 < chars.length; at++) pairs.add(`${chars[at]}${chars[at + 1]}`);
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return [...pairs].flatMap((text) => {
    const bytes = gbk(text);
    try {
      decoder.decode(bytes);
      return [{ bytes, text }];
    } catch {
      return [];
    }
  });
}

/**
 * UTF-8 Chinese and English with one byte of a Chinese character made invalid: the right reading
 * is UTF-8's, that one character replaced, as the app showed it before.
 */
export function utf8WithOneBadByte(count: number): CorpusFile[] {
  const random = seeded(5);
  const pick = pickWith(random);
  const chinese = chineseStrings().filter((text) => hanRuns(text).join("").length >= 6);
  const english = englishStrings();
  return Array.from({ length: count }, (_, at) => {
    const text =
      at % 2 === 0
        ? `${pick(chinese)}\n${pick(english)}\n`
        : `${pick(english)}\n${pick(chinese)}\n`;
    const bytes = utf8(text);
    const leads = [...bytes.keys()].filter((index) => (bytes[index] ?? 0) >= 0xe0);
    const broken = pick(leads);
    bytes[broken] = 0xff;
    return { bytes, text: new TextDecoder("utf-8").decode(bytes) };
  });
}

/** Records with fields between control codes (^A), as some exports write, in 1252 and UTF-8. */
export function controlDelimited(): CorpusFile[] {
  const rows = [
    "Größe\u0001Preis\u0001Menge\n",
    "Café\u00012,50\u00013\u0001Zoé\n",
    "Name\u0001Größe\u0001Gewicht\u0001Jürgen\u0001182\n",
    "id\u0001name\u0001city\u0001note\nA1\u0001Müller\u0001Köln\u0001ok\n",
  ];
  return rows.flatMap((text) => [
    { bytes: encode("windows-1252", text), text },
    { bytes: utf8(text), text },
  ]);
}

/** Each byte beyond ASCII alone in a file: as main showed it (strict UTF-8, strict GB18030, lossy UTF-8). */
export function oneByteFiles(): CorpusFile[] {
  return Array.from({ length: 128 }, (_, at) => {
    const bytes = new Uint8Array([0x80 + at]);
    return { bytes, text: decodeDefaultOrder(bytes) ?? "" };
  });
}
