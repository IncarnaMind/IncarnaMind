/** What of a checked file no check reads, as its verification record keeps it (./verification). */
import { count, isRecord, textsOf } from "./record";
import { isPrintedName } from "./units";
import { isUnreadKind, type UnreadPlaceKind } from "./unreadKinds";

/** A picture of a file large enough to hold a chart (#4992). */
export interface UnreadPicture {
  /** The page or the slide it is on; null in a Word file, which has none. */
  page: number | null;
  /** The words nearest it, to find it by; "" where its page is known. */
  words: string;
}

/** Places of one kind on one page, slide or sheet (null where the file shows none for them). */
export interface FilePlaces {
  kind: UnreadPlaceKind;
  page: number | null;
  count: number;
  /** The first row not read, of a sheet read up to it. */
  row?: number;
}

/** What of a file no check reads, as found when its check was made. */
export interface FileUnread {
  /** A PDF's pages with no text to read. */
  pages: readonly number[];
  /** The names the PDF gives those of them it doesn't name by their number, by page (#5040). */
  printed?: Readonly<Record<string, string>>;
  pictures: readonly UnreadPicture[];
  /** What else says something there (#5099); absent in a check made before it was looked for. */
  places?: readonly FilePlaces[];
  /** Whether the file couldn't be opened to look for them, so the next press looks again. */
  lookAgain?: true;
}

export function unreadFrom(value: unknown): FileUnread | null {
  if (!isRecord(value)) return null;
  const pages = Array.isArray(value.pages)
    ? value.pages.filter((each): each is number => count(each) > 0)
    : [];
  const pictures = Array.isArray(value.pictures)
    ? value.pictures.flatMap((each: unknown): UnreadPicture[] =>
        isRecord(each)
          ? [
              {
                page: count(each.page) || null,
                words: typeof each.words === "string" ? each.words : "",
              },
            ]
          : [],
      )
    : [];
  const places = Array.isArray(value.places)
    ? value.places.flatMap((each: unknown): FilePlaces[] =>
        isRecord(each) && isUnreadKind(each.kind) && count(each.count) > 0
          ? [
              {
                kind: each.kind,
                page: count(each.page) || null,
                count: count(each.count),
                ...(count(each.row) > 0 && { row: count(each.row) }),
              },
            ]
          : [],
      )
    : null;
  if (pages.length + pictures.length === 0 && places === null) return null;
  const printed = isRecord(value.printed)
    ? Object.fromEntries(
        Object.entries(textsOf(value.printed)).filter(([, name]) => isPrintedName(name)),
      )
    : {};
  return {
    pages,
    ...(Object.keys(printed).length > 0 && { printed }),
    pictures,
    ...(places && { places }),
    ...(value.lookAgain === true && { lookAgain: true }),
  };
}

export const copyOfUnread = ({
  pages,
  printed,
  pictures,
  places,
  lookAgain,
}: FileUnread): FileUnread => ({
  pages: [...pages],
  ...(printed && { printed: { ...printed } }),
  pictures: pictures.map((each) => ({ ...each })),
  ...(places && { places: places.map((each) => ({ ...each })) }),
  ...(lookAgain && { lookAgain }),
});
