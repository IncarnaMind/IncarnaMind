import type { Language } from "../core/language";
import { type MessageKey, type MessageParams, translate } from "./i18n";
import type { Translate } from "./locations";

const UNNAMED: ReadonlySet<MessageKey> = new Set([
  "transcript.speaker.them",
  "transcript.speaker.unknown",
  "transcript.speaker.numbered",
]);

/**
 * The interface's words, for a file or copied text somebody else reads: "Me" is the User's name,
 * and a Speaker without one is left out, as "Them" names the reader to themselves. A Transcript's
 * place is then its time alone.
 */
export function sentWords(language: Language, userName: string | null): Translate {
  return (key: MessageKey, params?: MessageParams) => {
    if (key === "transcript.speaker.me") return userName ?? "";
    if (UNNAMED.has(key)) return "";
    if (key === "location.time.speaker" && params?.speaker === "") return String(params.time);
    return translate(language, key, params);
  };
}
