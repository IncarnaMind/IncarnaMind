/**
 * Oracle checks for the text decoder (#4032):
 *
 * The previous default decoder is copied here verbatim (not imported from `src`) so no edit inside
 * `src/core/documents/decode.ts` can hide a divergence. Whenever that oracle takes a strict branch
 * (BOM UTF-16, strict UTF-8, or strict GB18030 with no zero byte), `readText` must match its text
 * to the bit with `unsure: false`, with one named exception: strict GB18030 inputs whose bytes
 * meet both the Latin-word shape rule and the single-language word-evidence rule
 * (`chooseGb18030Override`), each of which is counted and asserted to equal the single-byte
 * reading.
 */
import { describe, expect, test } from "vitest";
import { decodeDocumentText, readText } from "../../src/core/documents/decode";
import { chooseGb18030Override } from "../../src/core/documents/encodingChoice";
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
  everydayEdgeCorpora,
  everydayGbkCorpora,
  everydayUtf8Corpora,
  everydayWin1252Corpora,
  HELDOUT_SEED,
  probeEncodingsCorpora,
} from "../helpers/encodingGateCorpora";
import { encodable, encode, utf16 } from "../helpers/encodings";

const RANDOM_COUNT = 200_000;
const RANDOM_SEED = 40322026;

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

function westernProseInputs(): { bytes: Uint8Array; expected: string }[] {
  const bank: [encoding: string, sentences: readonly string[]][] = [
    [
      "windows-1252",
      [
        "Die Prüfung der Bücher für März ist abgeschlossen.",
        "Übermorgen früh beginnt die jährliche Prüfung im Werk.",
        "Bitte bringen Sie Ihren Ausweis und die Unterlagen für Köln mit.",
        "Die Rechnung wurde gestern für Herrn Müller verschickt.",
        "Wir erwarten Ihre Rückmeldung bis nächsten Freitag, danke für die Mühe.",
        "Die Buchhaltung hat sämtliche Belege vollständig geprüft.",
        "Der neue Zeitplan gilt bereits ab nächstem Montag, für alle Büros.",
        "Die Ergebnisse zeigen eine deutliche Steigerung beim Umsatz im März.",
        "Wir müssen den vollständigen Bericht für die Geschäftsführung erstellen.",
        "Alle Änderungen sind in der aktuellen Fassung übersichtlich enthalten.",
      ],
    ],
    [
      "windows-1252",
      [
        "Le café de la gare ouvre à sept heures du matin.",
        "La réunion est prévue à l’hôtel de ville, côté rue.",
        "Les élèves présenteront leurs travaux de l’année.",
        "Le rapport trimestriel a été envoyé hier soir.",
        "Merci de prévenir l’équipe avant jeudi après-midi.",
        "Le service financier a vérifié toutes les pièces.",
        "Le nouvel horaire s’applique dès la semaine prochaine.",
        "Les résultats montrent une hausse régulière des ventes.",
        "Nous devons préparer le résumé pour la direction.",
        "Toutes les révisions figurent dans la dernière version.",
      ],
    ],
    [
      "windows-1252",
      [
        "A reunião de amanhã começa às três horas da tarde.",
        "Vamos discutir a situação das vendas e as informações.",
        "Não se esqueça de trazer a descrição dos produtos.",
        "A fatura foi enviada ao cliente ontem à tarde.",
        "Aguardamos a confirmação até o final desta semana.",
        "O departamento financeiro verificou todos os documentos.",
        "O novo cronograma entra em vigor na próxima segunda.",
        "Os resultados mostram um crescimento constante na região.",
        "Precisamos preparar o relatório completo para a direção.",
        "Todas as alterações constam na versão mais recente.",
      ],
    ],
    [
      "windows-1252",
      [
        "Mötet i morgon börjar klockan tre på eftermiddagen.",
        "Vi går igenom försäljningen och årsrapporten i år.",
        "Ta gärna med beskrivningen och de nya priserna.",
        "Fakturan skickades till kunden redan i går kväll.",
        "Vi väntar på bekräftelse före slutet av veckan.",
        "Ekonomiavdelningen har granskat samtliga underlag noggrant.",
        "Det nya schemat gäller från och med nästa måndag.",
        "Resultaten visar en stadig ökning under hela kvartalet.",
        "Vi behöver förbereda sammanfattningen för ledningen.",
        "Alla ändringar finns med i den senaste versionen.",
      ],
    ],
    [
      "windows-1252",
      [
        "La reunión de mañana empezará a las tres en punto.",
        "Hablaremos de la situación de ventas y del plan anual.",
        "Por favor, traed la descripción y los precios nuevos.",
        "La factura se envió ayer por la tarde al cliente.",
        "Esperamos vuestra confirmación antes del próximo viernes.",
        "El departamento revisó toda la documentación técnica.",
        "El nuevo horario entrará en vigor el próximo lunes.",
        "Los resultados muestran una evolución muy favorable.",
        "Debemos preparar el informe final para la dirección.",
        "Todas las modificaciones aparecen en la última versión.",
      ],
    ],
    [
      "windows-1250",
      [
        "A holnapi értekezlet három órakor kezdődik a teremben.",
        "Megbeszéljük az őszi értékesítést és az új terveket.",
        "Kérjük hozzák el a termékek leírását és az árakat.",
        "A számlát tegnap délután elküldtük az ügyfélnek.",
        "Várjuk a visszaigazolást még a hét vége előtt.",
        "A pénzügyi osztály ellenőrizte az összes dokumentumot.",
        "Az új ütemterv jövő hétfőtől lép hatályba.",
        "Az eredmények folyamatos növekedést mutatnak idén.",
        "El kell készíteni a részletes összefoglalót a vezetésnek.",
        "Minden módosítás szerepel a legfrissebb változatban.",
      ],
    ],
    [
      "windows-1250",
      [
        "Jutrzejsze spotkanie zaczyna się o trzeciej po południu.",
        "Omówimy sprzedaż w tym kwartale oraz plan roczny.",
        "Proszę przynieść opis produktów i aktualne ceny.",
        "Faktura została wysłana do klienta wczoraj wieczorem.",
        "Czekamy na potwierdzenie przed końcem tego tygodnia.",
        "Dział finansowy sprawdził wszystkie niezbędne dokumenty.",
        "Nowy harmonogram obowiązuje od przyszłego poniedziałku.",
        "Wyniki pokazują stały wzrost sprzedaży w całym kraju.",
        "Musimy przygotować szczegółowy raport dla zarządu.",
        "Wszystkie zmiany uwzględniono w najnowszej wersji.",
      ],
    ],
    [
      "windows-1252",
      [
        "Huominen kokous alkaa kello kolme iltapäivällä salissa.",
        "Käsittelemme tämän neljänneksen myyntiä ja uutta suunnitelmaa.",
        "Tuokaa mukananne tuotekuvaus ja päivitetyt hinnat kokoukseen.",
        "Lasku lähetettiin asiakkaalle eilen illalla sähköpostitse.",
        "Odotamme vahvistustanne ennen tämän viikon loppua.",
        "Talousosasto on tarkistanut kaikki tarvittavat asiakirjat.",
        "Uusi aikataulu tulee voimaan ensi maanantaina kaikissa toimistoissa.",
        "Kaikki muutokset on sisällytetty viimeisimpään versioon.",
      ],
    ],
    [
      "windows-1252",
      [
        "We bespreken morgen nieuwe ideeën voor het komende kwartaal.",
        "Het financiële overzicht van maart is gisteren goedgekeurd door het team.",
        "Alle deelnemers ontvangen de definitieve agenda vóór vrijdagmiddag.",
        "De afdeling heeft één duidelijk voorstel opgesteld voor de directie.",
        "Onze cliënten waarderen de snelle en zorgvuldige afhandeling van aanvragen.",
        "Het nieuwe rooster gaat volgende week maandag in op alle locaties.",
        "De resultaten tonen een gestage groei over het hele eerste kwartaal.",
        "Alle wijzigingen zijn verwerkt in de meest recente versie van het verslag.",
      ],
    ],
    [
      "windows-1257",
      [
        "Homne koosolek algab kell kolm pärastlõunal saalis.",
        "Arutame selle kvartali müüki ja järgmise aasta plaani.",
        "Palun võtke kaasa toodete kirjeldus ja uued hinnad.",
        "Arve saadeti kliendile eile õhtul tähtajaks.",
        "Ootame teie kinnitust enne selle nädala lõppu.",
        "Finantsosakond kontrollis kõik vajalikud dokumendid üle.",
        "Uus ajakava hakkab kehtima alates järgmisest esmaspäevast.",
        "Kõik muudatused on lisatud kõige uuemasse versiooni.",
      ],
    ],
  ];
  const out: { bytes: Uint8Array; expected: string }[] = [];
  for (const [encoding, sentences] of bank) {
    for (const target of [40, 200]) {
      for (let offset = 0; offset < sentences.length; offset++) {
        let text = "";
        let i = offset;
        while (text.replace(/[^\p{L}]/gu, "").length < target) {
          text += `${text ? " " : ""}${sentences[i % sentences.length]}`;
          i++;
        }
        text += "\n";
        out.push({ bytes: encode(encoding, text), expected: text });
      }
    }
  }
  return out;
}

interface OracleEntry {
  bytes: Uint8Array;
  expected?: string;
}

const normalize = (text: string) => text.replace(/\r\n?/g, "\n");
const fromCorpus = (file: { bytes: Uint8Array; text: string }): OracleEntry => ({
  bytes: file.bytes,
  expected: normalize(file.text),
});

describe("Strict default oracle invariant and rival sure inventory (#4032)", () => {
  test("every strict oracle input matches to the bit except named GB18030 Latin-word overrides, and viewer matches Passages everywhere", () => {
    const before = readRightBefore(2000);
    const western = westernProseInputs();
    const chineseInputs: OracleEntry[] = [
      ...everydayGbkCorpora(HELDOUT_SEED).flatMap((c) => c.files.map(fromCorpus)),
      ...before.gbk.map(fromCorpus),
      ...hanBetweenLatin(1000).map(fromCorpus),
      ...gbkWithKana(1000).map(fromCorpus),
      ...namedReviewBytes().map((bytes) => ({ bytes })),
    ];
    const otherCorpora: OracleEntry[] = [
      ...everydayUtf8Corpora(HELDOUT_SEED).flatMap((c) => c.files.map(fromCorpus)),
      ...everydayWin1252Corpora(HELDOUT_SEED).flatMap((c) => c.files.map(fromCorpus)),
      ...everydayEdgeCorpora(HELDOUT_SEED).flatMap((c) => c.files.map(fromCorpus)),
      ...before.utf8.map(fromCorpus),
      ...utf8WithOneBadByte(400).map(fromCorpus),
      ...probeEncodingsCorpora(HELDOUT_SEED).flatMap((c) => c.files.map(fromCorpus)),
      ...Object.keys(SINGLE_BYTE_WORDS).flatMap((lang) =>
        singleByteWords(lang, 500).map(fromCorpus),
      ),
      ...kanjiOnly(3, 200).map(fromCorpus),
      ...kanjiOnly(4, 200).map(fromCorpus),
      ...kanjiOnly(8, 200).map(fromCorpus),
      ...kanjiOnly(15, 200).map(fromCorpus),
      ...twoCharacterGbkValidUtf8().map(fromCorpus),
      ...controlDelimited().map(fromCorpus),
      ...oneByteFiles().map(fromCorpus),
    ];
    const randomInputs: OracleEntry[] = randomAndMixedInputs(RANDOM_COUNT, RANDOM_SEED).map(
      (bytes) => ({ bytes }),
    );
    const corpusInputs: OracleEntry[] = [
      ...chineseInputs,
      ...otherCorpora,
      ...western,
      ...randomInputs,
    ];

    const chineseEnd = chineseInputs.length;
    const corpusCount = corpusInputs.length - RANDOM_COUNT;
    let strictChecked = 0;
    let strictDiffs = 0;
    let gbOverrideExceptions = 0;
    let gbOverrideMismatches = 0;
    let chineseOverrides = 0;
    let randomOverrides = 0;
    const nonStrictSureTotal = new Map<string, number>();
    const nonStrictSureCorpora = new Map<string, number>();
    const nonStrictSureRandom = new Map<string, number>();
    const unexpectedSure: string[] = [];
    let viewerMismatches = 0;

    for (let idx = 0; idx < corpusInputs.length; idx++) {
      const entry = corpusInputs[idx] as OracleEntry;
      const bytes = entry.bytes;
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
        const override = oracle.encoding === "gb18030" ? chooseGb18030Override(bytes) : null;
        if (override !== null) {
          gbOverrideExceptions++;
          if (idx < chineseEnd) chineseOverrides++;
          if (idx >= corpusCount) randomOverrides++;
          const singleText = decodeDocumentText(bytes, override.encoding);
          if (
            read === null ||
            read.unsure !== !override.sure ||
            read.encoding !== override.encoding ||
            read.text !== singleText ||
            entry.expected === undefined ||
            read.text !== entry.expected
          ) {
            gbOverrideMismatches++;
          }
        } else if (
          read === null ||
          read.text !== oracle.text ||
          read.unsure !== false ||
          read.encoding !== oracle.encoding
        ) {
          strictDiffs++;
        }
      } else if (read !== null && !read.unsure) {
        nonStrictSureTotal.set(read.encoding, (nonStrictSureTotal.get(read.encoding) ?? 0) + 1);
        const bucket = idx < corpusCount ? nonStrictSureCorpora : nonStrictSureRandom;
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
      `Oracle total=${corpusInputs.length} (corpora=${corpusCount}, random=${RANDOM_COUNT}, seed=${RANDOM_SEED}), strictChecked=${strictChecked}, gbOverrideExceptions=${gbOverrideExceptions}, gbOverrideMismatches=${gbOverrideMismatches}, chineseOverrides=${chineseOverrides}, randomOverrides=${randomOverrides}, strictDiffs=${strictDiffs}, viewerMismatches=${viewerMismatches}`,
    );
    console.log(`Non-strict sure total=${fmt(nonStrictSureTotal)}`);
    console.log(
      `Non-strict sure corpora=${fmt(nonStrictSureCorpora)} random=${fmt(nonStrictSureRandom)}`,
    );
    expect(strictChecked).toBeGreaterThan(100_000);
    expect(gbOverrideExceptions).toBe(100);
    expect(gbOverrideMismatches).toBe(0);
    expect(chineseOverrides).toBe(0);
    expect(randomOverrides).toBe(0);
    expect(strictDiffs).toBe(0);
    expect(viewerMismatches).toBe(0);
    expect(unexpectedSure).toEqual([]);
  });
});
