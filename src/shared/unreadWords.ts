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

/** "1 text box and 2 footnotes". */
export function unreadPlaceWords(
  places: readonly Pick<UnreadPlace, "kind">[],
  t: (key: MessageKey, params?: MessageParams) => string,
  language: Language,
): string {
  const named = UNREAD_KINDS.flatMap((kind) => {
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
