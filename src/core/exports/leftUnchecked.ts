import { translate } from "../../shared/i18n";
import { unreadInWord } from "../../shared/unreadWords";
import type { unreadOfChecked } from "../answers/checks/unreadPlaces";
import type { MindExportPreview } from "../api";
import type { Language } from "../language";
import type { ParsedExportOptions } from "./sentenceChecks";

interface WordCopy {
  mindId: string;
  options: Pick<ParsedExportOptions, "commentFailedChecks">;
  preview: Pick<MindExportPreview, "fromSomeoneElse">;
  unread: ReturnType<typeof unreadOfChecked>;
  language: Language;
}

/** The first comment of a Word copy: what the check of it didn't reach. Someone else's file also counts its sentences. */
export async function leftUncheckedComment(
  { mindId, options, preview, unread, language }: WordCopy,
  notChecked?: (mindId: string) => Promise<number>,
): Promise<string | null> {
  if (!options.commentFailedChecks) return null;
  const sentences = preview.fromSomeoneElse ? ((await notChecked?.(mindId)) ?? 0) : 0;
  return unreadInWord(
    { ...unread, sentences },
    (key, params) => translate(language, key, params),
    language,
  );
}
