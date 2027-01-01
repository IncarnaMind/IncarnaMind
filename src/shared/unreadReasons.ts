import type { UnreadFile, UnreadReason } from "../core/api";
import type { MessageKey, MessageParams } from "./i18n";

type Translate = (key: MessageKey, params?: MessageParams) => string;

export const UNREAD_REASON_KEYS: Record<UnreadReason, MessageKey> = {
  format: "unread.reason.format",
  scan: "unread.reason.scan",
  picture: "unread.reason.picture",
  password: "unread.reason.password",
  damaged: "unread.reason.damaged",
  "not-saved": "unread.reason.notSaved",
  "too-large": "unread.reason.too-large",
  pages: "unread.reason.pages",
  parts: "unread.reason.parts",
  binary: "unread.reason.binary",
  misnamed: "unread.reason.misnamed",
  "older-office": "unread.reason.olderOffice",
  empty: "unread.reason.empty",
  "empty-pictures": "unread.reason.emptyPictures",
  "empty-sheets": "unread.reason.emptySheets",
  "changed-held": "unread.reason.changedHeld",
  "changed-online": "unread.reason.changedOnline",
  changed: "unread.reason.changed",
};

const MAIL_EXTENSIONS: ReadonlySet<string | null> = new Set([".eml", ".msg"]);

/** Why a file couldn't be read, and what to do about it. */
export const unreadReasonText = (
  { reason, extension }: Pick<UnreadFile, "reason" | "extension">,
  t: Translate,
): string =>
  t(
    reason === "format" && MAIL_EXTENSIONS.has(extension)
      ? "unread.reason.mail"
      : UNREAD_REASON_KEYS[reason],
    { extension: extension ?? "" },
  );
