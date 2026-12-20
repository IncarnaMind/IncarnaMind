import type { EditorState } from "@tiptap/pm/state";
import { LANGUAGE_SAMPLE, writtenInChinese } from "../../core/documents/textLanguage";
import type { Language } from "../../core/language";

const cache = new WeakMap<EditorState["doc"], Language>();

/** The language the Mind's text is in, from its start, cached per immutable ProseMirror document. */
export function mindTextLanguageOf({ doc }: EditorState): Language {
  const cached = cache.get(doc);
  if (cached) return cached;
  // Positions count each Block's edges too: twice the sample holds at least as many characters.
  const end = Math.min(doc.content.size, LANGUAGE_SAMPLE * 2);
  const language: Language = writtenInChinese(doc.textBetween(0, end, "\n")) ? "zh-CN" : "en";
  cache.set(doc, language);
  return language;
}
