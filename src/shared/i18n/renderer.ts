/**
 * Renderer dictionary loader: loads only the active interface language at startup and fetches the
 * other language's chunk on demand when the User switches (#2006). Aliased in place of `./index`
 * for the renderer build only (electron.vite.config.ts).
 */
import type { Language } from "../../core/language";
import { formatMessage, gap } from "./format";
import type { Dictionary, MessageKey, MessageParams } from "./types";

export type { MessageKey, MessageParams } from "./types";
export { gap };

const loaders: { readonly [L in Language]: () => Promise<Dictionary> } = {
  en: () => import("./en").then((module) => module.en),
  "zh-CN": () => import("./zh-CN").then((module) => module.zhCN),
};

const loaded: Partial<Record<Language, Dictionary>> = {};
const inflight: Partial<Record<Language, Promise<void>>> = {};

export function hasLanguage(language: Language): boolean {
  return loaded[language] !== undefined;
}

export function ensureLanguage(language: Language): Promise<void> {
  if (loaded[language]) return Promise.resolve();
  inflight[language] ??= loaders[language]()
    .then((dictionary) => {
      loaded[language] = dictionary;
    })
    .finally(() => {
      delete inflight[language];
    });
  return inflight[language];
}

export const isMessageKey = (value: unknown): value is MessageKey => {
  if (typeof value !== "string") return false;
  const dictionary = loaded.en ?? loaded["zh-CN"];
  return dictionary !== undefined && Object.hasOwn(dictionary, value);
};

export function translate(language: Language, key: MessageKey, params?: MessageParams): string {
  const dictionary = loaded[language] ?? loaded.en ?? loaded["zh-CN"];
  if (!dictionary) return key;
  return formatMessage(language, dictionary[key], params);
}

/** Names in a run, as a sentence lists them: "A and B", "A, B and C"; "A 和 B", "A、B 和 C". */
export function andList(language: Language, names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return translate(language, "list.and", {
    first: names.slice(0, -1).join(translate(language, "list.separator")),
    last: names.at(-1) ?? "",
  });
}
