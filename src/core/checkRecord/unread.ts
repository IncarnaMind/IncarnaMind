/** What a Note's checks didn't read: the files they couldn't, and the places of the Note itself. */
import type * as Y from "yjs";
import { checkUnreadOf, unreadRecordLines } from "../../shared/unreadFiles";
import type { UnreadPlace } from "../../shared/unreadPlaces";
import { unreadPictureParts, unreadPlaceWords } from "../../shared/unreadWords";
import { unreadOfChecked } from "../answers/checks/unreadPlaces";
import type { UnreadFile } from "../api";
import type { CheckRecord } from "./index";
import type { Translator } from "./labels";
import type { WallGate } from "./wallGate";

export function leftUnread(
  fragment: Y.XmlFragment,
  requests: Iterable<string>,
  gate: WallGate,
): {
  unread: UnreadFile[];
  unreadUnnamed: number;
  unreadPlaces: UnreadPlace[];
  unreadPictures: number;
} {
  const unread: UnreadFile[] = [];
  let unreadUnnamed = 0;
  for (const file of fragment.doc ? checkUnreadOf(fragment.doc, requests) : []) {
    const outcome = file.documentId ? gate.checkId(file.documentId) : null;
    const named = outcome
      ? outcome.walledFolder === null && !outcome.outsideReach && !outcome.goneUnderWall
      : !gate.hasWall;
    if (named) unread.push(file);
    else unreadUnnamed += 1;
  }
  const { places, pictures } = unreadOfChecked(fragment);
  return { unread, unreadUnnamed, unreadPlaces: places, unreadPictures: pictures };
}

/** The summary's rows of both, each only when there is something to say. */
export function unreadRows(
  { unread, unreadUnnamed = 0, unreadPlaces = [], unreadPictures = 0, language }: CheckRecord,
  t: Translator,
): [string, readonly string[]][] {
  const places = [
    ...(unreadPlaces.length > 0 ? [unreadPlaceWords(unreadPlaces, t, language)] : []),
    ...unreadPictureParts(unreadPictures, t, language),
  ];
  return [
    ...(unread.length + unreadUnnamed === 0
      ? []
      : [[t("unread.heading"), unreadRecordLines(unread, t, unreadUnnamed)] as [string, string[]]]),
    ...(places.length === 0
      ? []
      : [[t("unreadPlaces.heading"), places] as [string, readonly string[]]]),
  ];
}
