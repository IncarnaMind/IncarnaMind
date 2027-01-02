/**
 * A checked file's corrections as plain text (#4992), for whoever holds the file it was made from:
 * each line that needs a look, where it stands, and what to write instead or what is wrong with it.
 * It is written from the check record's reading, so a Document kept inside its Folder gives neither
 * its name, its words nor the change (#4050).
 */
import * as Y from "yjs";
import { isOffList, listAt } from "../../shared/cellLists";
import { changedSentence } from "../../shared/checkChange";
import { formulaResults } from "../../shared/formulaResults";
import { quotedName } from "../../shared/naming";
import { changedCells } from "../../shared/rowChange";
import { unreadPictureParts, unreadPlacesParts } from "../../shared/unreadWords";
import { verificationOf } from "../../shared/verification";
import { type FilePlace, filePlacesOf } from "../answers/checks/filePlaces";
import { workbookCellsOf } from "../answers/checks/standing";
import {
  createTableCache,
  judgedRow,
  tableClaim,
  workbookCellHeadings,
} from "../answers/checks/verifyTables";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimChange,
  type DocumentKind,
  type FileCorrections,
} from "../api";
import { changeText, oneLine } from "./changeWords";
import type { CheckRecord } from "./index";
import { resultText, type Translator, translatorFor } from "./labels";
import { linesNotChecked } from "./linesNotChecked";
import type { RecordDocument, SentenceItem } from "./read";
import { withheldDocumentLabel } from "./withheldLabel";

export interface CorrectionsDependencies {
  build(targetId: string): Promise<CheckRecord>;
  read<T>(targetId: string, look: (blocks: Y.XmlFragment) => T): T;
  kindOf(targetId: string): DocumentKind | undefined;
  /** The names a PDF prints for its pages, where they aren't their numbers. */
  printedPagesOf(targetId: string): ReadonlyMap<number, string>;
}

interface Entry {
  /** Which of the file's lines it is about, counted from its start. */
  at: number;
  place: FilePlace | null;
  lines: string[];
}

function placeText(place: FilePlace, printed: ReadonlyMap<number, string>, t: Translator): string {
  switch (place.kind) {
    case "page":
      return t("corrections.place.page", { page: printed.get(place.page) ?? place.page });
    case "slide":
      return t(place.notes ? "corrections.place.slideNotes" : "corrections.place.slide", {
        slide: place.slide,
      });
    case "heading":
      return t("corrections.place.heading", { heading: place.heading });
    case "footnote":
    case "endnote":
      return place.heading === null
        ? t(`corrections.place.${place.kind}`)
        : t(`corrections.place.${place.kind}.under`, { heading: place.heading });
    case "cell":
      return place.cell === null
        ? t("corrections.place.sheet", { sheet: place.sheet })
        : t("corrections.place.cell", { sheet: place.sheet, cell: place.cell });
  }
}

function wrongText(
  result: string,
  { says, evidence }: Pick<SentenceItem, "says" | "evidence">,
  t: Translator,
): string {
  const why = says ?? (evidence?.quote ? quotedName(evidence.quote) : null);
  return why === null ? result : t("corrections.says", { result, says: oneLine(why) });
}

function wrongLines(item: SentenceItem, t: Translator): string[] {
  const wrong = item.parts?.filter((part) => !part.supported) ?? [];
  if (wrong.length === 0) {
    const notFound = item.result === "notFound" && !item.verdictWord;
    return [wrongText(notFound ? t("corrections.notFound") : resultText(item, t), item, t)];
  }
  return wrong.map((part) =>
    wrongText(
      t("corrections.part", { result: t(part.resultKey), part: oneLine(part.text) }),
      part,
      t,
    ),
  );
}

/** What a line's result rests on: its own, and its wrong parts'. */
const judgedIn = (item: SentenceItem) => [
  item,
  ...(item.parts?.filter((part) => !part.supported) ?? []),
];

const documentsRead = (item: SentenceItem): RecordDocument[] =>
  judgedIn(item).flatMap(({ evidence, moreEvidence = [] }) =>
    evidence ? [evidence, ...moreEvidence] : moreEvidence,
  );

/** The same line with nothing of the User's Documents in it, and without the AI's reason. */
const withoutSources = (item: SentenceItem): SentenceItem => {
  const bare = { says: null, evidence: null, moreEvidence: [] };
  return {
    ...item,
    ...bare,
    ...(item.parts && { parts: item.parts.map((part) => ({ ...part, ...bare })) }),
  };
};

function sourceLines(item: SentenceItem, t: Translator): string[] {
  const named = documentsRead(item).map(({ name, location }) =>
    [name, location].filter(Boolean).join(t("export.citation.separator")),
  );
  return [...new Set(named)].map((source) => t("corrections.source", { source }));
}

export async function fileCorrections(
  { build, read, kindOf, printedPagesOf }: CorrectionsDependencies,
  targetId: string,
  bare = false,
): Promise<FileCorrections> {
  const record = await build(targetId);
  const { language } = record;
  const t = translatorFor(language);
  const looked = record.sentences.filter(({ row }) => row === "look");
  const wrong = bare ? looked.map(withoutSources) : looked;
  const sourced = wrong.filter(({ verdictWord }) => verdictWord !== "doesnt-add-up");
  const told = sourced.some((item) =>
    judgedIn(item).some(({ says, evidence }) => says !== null || evidence?.quote),
  );
  const names = [
    ...new Set(
      sourced
        .flatMap(documentsRead)
        .map(({ name }) => name)
        .filter((name) => name !== withheldDocumentLabel(t)),
    ),
  ];
  const printed = printedPagesOf(targetId);
  const entries = read(targetId, (blocks): Entry[] => {
    const verification = blocks.doc ? verificationOf(blocks.doc) : null;
    const workbook = workbookCellsOf(verification);
    const tables = createTableCache();
    const placeOf = filePlacesOf(blocks, kindOf(targetId), verification);
    const lines = new Map<string, { element: Y.XmlElement; at: number }>();
    for (const element of blocks.createTreeWalker(() => true)) {
      if (!(element instanceof Y.XmlElement)) continue;
      const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (typeof id === "string") lines.set(id, { element, at: lines.size });
    }
    const entryOf = (blockId: string | null | undefined, said: string[]): Entry => ({
      at: lines.get(blockId ?? "")?.at ?? lines.size,
      place: blockId ? placeOf(blockId) : null,
      lines: said,
    });
    const sentenceOf = ({ blockId, text }: SentenceItem): string => {
      const element = lines.get(blockId ?? "")?.element;
      const row = element && tableClaim({ element, text }, workbook, tables);
      return oneLine(row && row !== "not-a-claim" ? row.claim : text);
    };
    /** A row or a cell with the change made in the cell it is of, its question or label as it was. */
    const correctedRow = ({ blockId, text }: SentenceItem, change: ClaimChange): string | null => {
      const element = lines.get(blockId ?? "")?.element;
      if (!element) return null;
      const row = judgedRow({ element, text }, workbook, tables);
      if (row) {
        const cells = changedCells(row.cells, change);
        return cells && row.said(cells);
      }
      const cell = tableClaim({ element, text }, workbook, tables);
      const changed = changedSentence(text, change);
      return cell && cell !== "not-a-claim" && changed !== null && cell.claim.endsWith(text)
        ? cell.claim.slice(0, -text.length) + changed
        : null;
    };
    const changeLine = (item: SentenceItem, sentence: string, change: ClaimChange): string => {
      const row = correctedRow(item, change);
      return row === null
        ? changeText(sentence, change, t)
        : t("corrections.write", { sentence: oneLine(row) });
    };
    const offList = ({ blockId, text }: SentenceItem, change: ClaimChange): boolean => {
      const { lists, cells } = verification?.workbook ?? {};
      return isOffList(listAt(lists, cells?.[blockId ?? ""]), text, change);
    };
    const formulaCells = [
      ...(verification?.workbook?.differs ?? []),
      ...(verification?.workbook?.leftOut ?? []),
    ];
    const cellNames = Object.fromEntries(
      formulaCells.flatMap(({ blockId }) => {
        const element = lines.get(blockId)?.element;
        const { row, column } = element ? workbookCellHeadings(element, workbook, tables) : {};
        const name = [row, column].filter(Boolean).join(" · ");
        return name === "" ? [] : [[blockId, name]];
      }),
    );
    return [
      ...wrong.map((item) => {
        const sentence = sentenceOf(item);
        return entryOf(item.blockId, [
          t("corrections.now", { sentence }),
          ...(item.gap ? [oneLine(item.gap)] : []),
          ...(item.verdictWord === "doesnt-add-up"
            ? []
            : [
                ...(item.change ? [changeLine(item, sentence, item.change)] : wrongLines(item, t)),
                ...(item.change && offList(item, item.change) ? [t("claim.change.offList")] : []),
                ...sourceLines(item, t),
              ]),
        ]);
      }),
      ...formulaResults({ cellNames, verification }, t, language).map((result) =>
        entryOf(result.blockId, [oneLine(result.text)]),
      ),
    ].sort((a, b) => a.at - b.at);
  });
  const notFoundCount = record.sentences.filter(({ row }) => row === "notFound").length;
  const text = [
    t("corrections.title", { name: record.mind }),
    ...entries.map(({ place, lines }, index) => {
      const [first = "", ...rest] = place ? [placeText(place, printed, t), ...lines] : lines;
      return [`${index + 1}. ${first}`, ...rest].join("\n");
    }),
    ...uncheckedLine(record, t),
    ...(notFoundCount > 0
      ? [
          t(notFoundCount === 1 ? "corrections.cellsNotFound.one" : "corrections.cellsNotFound", {
            count: new Intl.NumberFormat(language).format(notFoundCount),
          }),
        ]
      : []),
  ].join("\n\n");
  return { text, ...((told || names.length > 0) && { tells: { names } }) };
}

/** What the check didn't look at, as its card names it. */
function uncheckedLine(record: CheckRecord, t: Translator): string[] {
  const { language, unreadPlaces, unreadPictures = 0 } = record;
  const waiting = linesNotChecked(record);
  const said = [
    ...unreadPlacesParts({ ...(unreadPlaces && { unreadPlaces }) }, t, language),
    ...unreadPictureParts(unreadPictures, t, language),
    ...(waiting > 0
      ? [
          t(waiting === 1 ? "checks.row.notChecked.one" : "checks.row.notChecked", {
            count: new Intl.NumberFormat(language).format(waiting),
          }),
        ]
      : []),
  ];
  return said.length > 0 ? [said.join(" · ")] : [];
}
