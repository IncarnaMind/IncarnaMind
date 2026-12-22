import type * as Y from "yjs";
import { type UnreadPlace, unreadPlacesIn } from "../../../shared/unreadPlaces";
import { checkedSentences } from "./sentences";

/** What a check of the document left unread (#4978); none before its first check. */
export const unreadPlacesOfChecked = (blocks: Y.XmlFragment): UnreadPlace[] =>
  checkedSentences(blocks).length > 0 ? unreadPlacesIn(blocks) : [];
