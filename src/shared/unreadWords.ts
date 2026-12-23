import type { Language } from "../core/language";
import type { MessageKey, MessageParams } from "./i18n";
import { listOf } from "./i18n/join";
import type { NoteHealth } from "./noteHealth";
import { UNREAD_KINDS } from "./unreadKinds";
import type { UnreadPlace } from "./unreadPlaces";

export type { UnreadPlace };

/** The unread places a state names: none before the first check, all of them once an edit asks for another. */
export const namedUnreadPlaces = ({
  checkedAt,
  lastCheckedAt,
  unreadPlaces,
}: NoteHealth): { unreadPlaces?: readonly UnreadPlace[] } =>
  (checkedAt ?? lastCheckedAt) && unreadPlaces?.length ? { unreadPlaces } : {};

/** This many pages are named one by one; more are counted. */
const PAGES_NAMED = 5;

/** "page 3", "pages iii and 7", "12 pages": each as the PDF names it, as a Citation does. */
function pageWords(
  pages: readonly Pick<UnreadPlace, "page" | "printed">[],
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string {
  const named = pages.map(
    ({ page = 0, printed }) => printed ?? new Intl.NumberFormat(language).format(page),
  );
  if (named.length === 1) return t("unreadPlaces.page.one", { page: named[0] ?? "" });
  return named.length <= PAGES_NAMED
    ? t("unreadPlaces.page.some", { pages: listOf(named, language) })
    : t("unreadPlaces.page", { count: new Intl.NumberFormat(language).format(named.length) });
}

/** "page 3, 1 text box and 2 footnotes". */
export function unreadPlaceWords(
  places: readonly Pick<UnreadPlace, "kind" | "page" | "printed">[],
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string {
  const named = UNREAD_KINDS.flatMap((kind) => {
    if (kind === "page") {
      const pages = places.filter(({ page }) => page !== undefined);
      return pages.length > 0 ? [pageWords(pages, t, language)] : [];
    }
    const count = places.filter((place) => place.kind === kind).length;
    if (count === 0) return [];
    return [
      t(count === 1 ? `unreadPlaces.${kind}.one` : `unreadPlaces.${kind}`, {
        count: new Intl.NumberFormat(language).format(count),
      }),
    ];
  });
  return listOf(named, language);
}

/** "Not read: 1 text box and 2 footnotes", as one of a state's parts; nothing for no place. */
export const unreadPlacesParts = (
  { unreadPlaces }: { unreadPlaces?: readonly UnreadPlace[] | undefined },
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string[] =>
  unreadPlaces?.length
    ? [t("unreadPlaces.notRead", { places: unreadPlaceWords(unreadPlaces, t, language) })]
    : [];

/** "2 pictures not looked at": told apart from what is not read, since a picture may say nothing. */
export const unreadPictureParts = (
  pictures: number,
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string[] =>
  pictures > 0
    ? [
        t(pictures === 1 ? "unreadPlaces.pictures.one" : "unreadPlaces.pictures", {
          count: new Intl.NumberFormat(language).format(pictures),
        }),
      ]
    : [];

/** The comment a checked file's Word copy begins with; null when its check read and settled everything. */
export function unreadInWord(
  {
    places,
    pictures,
    sentences,
  }: { places: readonly UnreadPlace[]; pictures: number; sentences: number },
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string | null {
  const said = [
    ...(sentences > 0
      ? [
          t(sentences === 1 ? "unreadPlaces.word.sentences.one" : "unreadPlaces.word.sentences", {
            count: new Intl.NumberFormat(language).format(sentences),
          }),
        ]
      : []),
    ...(places.length > 0
      ? [t("unreadPlaces.word", { places: unreadPlaceWords(places, t, language) })]
      : []),
    ...(pictures > 0
      ? [
          t(pictures === 1 ? "unreadPlaces.word.pictures.one" : "unreadPlaces.word.pictures", {
            count: new Intl.NumberFormat(language).format(pictures),
          }),
        ]
      : []),
  ];
  return said.length > 0 ? said.join(language === "zh-CN" ? "" : " ") : null;
}
