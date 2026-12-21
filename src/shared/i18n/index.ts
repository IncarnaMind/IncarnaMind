/**
 * The in-house typed dictionary. Every UI string goes through `translate`, in
 * the renderer and in the main process (e.g. error dialogs).
 */
import type { Language } from "../../core/language";
import { en } from "./en";
import { formatMessage, gap } from "./format";
import type { Dictionary, MessageKey, MessageParams } from "./types";
import { zhCN } from "./zh-CN";

export type { MessageKey, MessageParams } from "./types";
export { gap };

const dictionaries: { readonly [L in Language]: Dictionary } = {
  en,
  "zh-CN": zhCN,
};

/** Both dictionaries are already loaded in Node/main/tests; the renderer aliases this module. */
export const ensureLanguage = (_language: Language): Promise<void> => Promise.resolve();

export const isMessageKey = (value: unknown): value is MessageKey =>
  typeof value === "string" && Object.hasOwn(en, value);

export function translate(language: Language, key: MessageKey, params?: MessageParams): string {
  return formatMessage(language, dictionaries[language][key], params);
}

/** Names in a run, as a sentence lists them: "A and B", "A, B and C"; "A 和 B", "A、B 和 C". */
export function andList(language: Language, names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return translate(language, "list.and", {
    first: names.slice(0, -1).join(translate(language, "list.separator")),
    last: names.at(-1) ?? "",
  });
}
