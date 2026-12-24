import type * as Y from "yjs";
import type { UnitText } from "../../../shared/units";
import { type UnreadPicture, verificationOf } from "../../../shared/verification";
import type { AgentCheckFrame } from "../../agents/access";
import { replyTurnIdOf } from "../../agents/askedChecks";
import { selectSearchedCheckPassages, takeTurns } from "../../agents/diversePassages";
import { searchTextForSentence } from "../../agents/preloadCheckPassages";
import type { ClaimCheckAttributes, Document, PictureNotRead } from "../../api";
import type { WindowedPassage } from "../../documents/search";
import { InvalidInputError, isRecord } from "../../errors";
import type { SinceCheck } from "./documentsSince";
import type { CheckContent } from "./fileChecks";
import type { FileShapes } from "./fileShapes";
import { leftUnreadOf } from "./leftUnread";
import { contextReader } from "./lineContext";
import { markedSentences } from "./sentences";
import type { MindCheckScope } from "./verify";
import { createTableCache } from "./verifyTables";

export interface PictureNotReadOptions
  extends Pick<
    FileShapes,
    "readDrawnPages" | "readSheetsLeftOut" | "readSlides" | "readWordBlocks"
  > {
  content: Pick<CheckContent, "read">;
  titleOf(targetId: string): string;
  scopeOf(targetId: string, allDocuments: boolean): MindCheckScope;
  documentsSince(targetId: string): ReadonlyMap<string, SinceCheck>;
  searched(documentIds: readonly string[] | null): readonly string[];
  passagesByWords(
    query: string,
    limit: number,
    documentIds: readonly string[],
  ): readonly WindowedPassage[];
  document(documentId: string): Document;
  units(documentId: string): readonly UnitText[];
}

const CANDIDATES = 30;

interface Asked {
  check: ClaimCheckAttributes;
  /** Its own words' search, and the one with its Note's opening lines, as the check searched. */
  queries: { own: string; framed: string };
}

function askedOf(blocks: Y.XmlFragment, checkId: string, title: string): Asked | null {
  const marked = markedSentences(blocks).find(({ check }) => check.id === checkId);
  if (!marked) return null;
  const verification = blocks.doc ? verificationOf(blocks.doc) : null;
  const { frame, row, column } = contextReader(
    verification,
    createTableCache(),
    title,
  )({ ...marked, text: marked.check.text });
  const frames = new Map<number, AgentCheckFrame>(frame ? [[1, { id: 1, ...frame }]] : []);
  const sentence = {
    n: 1,
    text: marked.check.text,
    ...(frame && { frame: 1 }),
    ...(row !== undefined && { row }),
    ...(column !== undefined && { column }),
  };
  return {
    check: marked.check,
    queries: {
      own: searchTextForSentence(sentence, frames, { opening: false }),
      framed: searchTextForSentence(sentence, frames),
    },
  };
}

const onPages = (pages: readonly number[]): UnreadPicture[] =>
  pages.map((page) => ({ page, words: "" }));

/** The pictures of a Unit that words were read from, as its file names them (`UnitFigure.source`). */
const readOn = ({ label, anchors }: UnitText): string[] =>
  (label?.figures ?? []).flatMap(({ number, source }) =>
    source !== undefined && anchors?.some(({ target }) => target === `figure${number}`)
      ? [source]
      : [],
  );

const plain = (text: string) => text.replace(/\s+/gu, " ").trim();

/** Whether a picture stands where a check was reading: on a Passage's page or the one beside it. */
function standsBy(picture: UnreadPicture, passages: readonly WindowedPassage[]): boolean {
  const { page, words } = picture;
  if (page === null)
    return words !== "" && passages.some(({ text }) => plain(text).includes(plain(words)));
  return passages.some(
    ({ pageFrom, pageTo }) =>
      pageFrom !== null && page >= pageFrom - 1 && page <= (pageTo ?? pageFrom) + 1,
  );
}

/**
 * For a check that found nothing, the first large picture its reading passed over (#5038): in one
 * of the Documents a check is given for the sentence, by the Passages a search for its words finds.
 * Searched for again when the card asks, by words alone: nothing is kept with the check or sent.
 */
export function createPictureNotRead(options: PictureNotReadOptions) {
  const known = new Map<string, Promise<readonly UnreadPicture[]>>();

  async function read(documentId: string): Promise<readonly UnreadPicture[]> {
    const [slides, word] = await Promise.all([
      options.readSlides(documentId),
      options.readWordBlocks(documentId),
    ]);
    const units = options.units(documentId);
    const read = units.flatMap(readOn);
    const { pages, pictures } = await leftUnreadOf(options, options.document(documentId), {
      slides: slides?.map((slide) => ({
        ...slide,
        images: slide.images.filter(({ part }) => !read.includes(part)),
      })),
      word: word && { ...word, pictures: word.pictures.filter(({ rel }) => !read.includes(rel)) },
      units,
    });
    if (slides || word) return [...onPages(pages), ...pictures];
    const allRead = units.filter((unit) => readOn(unit).length === unit.label?.figures?.length);
    const pagesRead = new Set(allRead.map(({ page }) => page));
    return [...onPages(pages), ...pictures.filter(({ page }) => !pagesRead.has(page))];
  }

  // Its pictures are read some time after its text, which moves `updatedAt` on.
  function picturesOf({ id: documentId, contentHash, updatedAt }: Document) {
    const key = `${documentId}:${contentHash}:${updatedAt}`;
    const asked = known.get(key) ?? read(documentId);
    known.set(key, asked);
    asked.catch(() => known.delete(key));
    return asked;
  }

  return async function pictureNotRead(given: unknown): Promise<PictureNotRead | null> {
    if (
      !isRecord(given) ||
      typeof given.targetId !== "string" ||
      typeof given.checkId !== "string"
    ) {
      throw new InvalidInputError({ key: "error.check.item" });
    }
    const { targetId, checkId } = given;
    if (replyTurnIdOf(targetId) !== null) return null;
    const asked = options.content.read(targetId, (blocks) =>
      askedOf(blocks, checkId, options.titleOf(targetId)),
    );
    if (!asked) return null;
    const { check, queries } = asked;
    const { scope } = options.scopeOf(targetId, check.scope.widened).check;
    const since = options.documentsSince(targetId).get(checkId);
    const later = new Set([...(since?.added ?? []), ...(since?.changed ?? [])]);
    const within = check.scope.searched && new Set(check.scope.searched.documentIds);
    const reach = options
      .searched(scope.documentIds)
      .filter((id) => !later.has(id) && (!within || within.has(id)));
    const search = (query: string) =>
      options
        .passagesByWords(query, CANDIDATES, reach)
        .map((passage, rank) => ({ ...passage, rank }));
    const { own, framed } = queries;
    const found = own === framed ? search(own) : takeTurns(search(own), search(framed));
    const passages = selectSearchedCheckPassages(found, new Set(reach));
    for (const documentId of new Set(passages.map((each) => each.documentId))) {
      const document = options.document(documentId);
      const { name, kind, contentHash } = document;
      if (kind !== "pdf" && kind !== "pptx" && kind !== "docx") continue;
      const of = passages.filter((each) => each.documentId === documentId);
      const pictures = await picturesOf(document);
      const picture = pictures.find((each) => standsBy(each, of));
      if (picture) return { documentId, contentHash, name, kind, ...picture };
    }
    return null;
  };
}
