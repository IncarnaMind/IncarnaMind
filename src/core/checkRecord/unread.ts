/** What a Note's checks didn't read: the files they couldn't, and the places of the Note itself. */
import type * as Y from "yjs";
import { checkUnreadOf, unreadRecordLines } from "../../shared/unreadFiles";
import type { UnreadPlace } from "../../shared/unreadPlaces";
import { unreadPlaceWords } from "../../shared/unreadWords";
import { unreadPlacesOfChecked } from "../answers/checks/unreadPlaces";
import type { UnreadFile } from "../api";
import type { CheckRecord } from "./index";
import type { Translator } from "./labels";
import type { WallGate } from "./wallGate";

export function leftUnread(
  fragment: Y.XmlFragment,
  requests: Iterable<string>,
  gate: WallGate,
): { unread: UnreadFile[]; unreadUnnamed: number; unreadPlaces: UnreadPlace[] } {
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
  return { unread, unreadUnnamed, unreadPlaces: unreadPlacesOfChecked(fragment) };
}

/** The summary's rows of both, each only when there is something to say. */
export function unreadRows(
  { unread, unreadUnnamed = 0, unreadPlaces = [], language }: CheckRecord,
  t: Translator,
): [string, readonly string[]][] {
  return [
    ...(unread.length + unreadUnnamed === 0
      ? []
      : [[t("unread.heading"), unreadRecordLines(unread, t, unreadUnnamed)] as [string, string[]]]),
    ...(unreadPlaces.length === 0
      ? []
      : [
          [t("unreadPlaces.heading"), [unreadPlaceWords(unreadPlaces, t, language)]] as [
            string,
            string[],
          ],
        ]),
  ];
}
