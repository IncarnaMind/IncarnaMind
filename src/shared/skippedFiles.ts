/**
 * A file an add skipped, and what the User can do about it (#762). Every kind
 * says a plain next step and offers Show in Finder; one of the old Office or
 * WPS kinds can also be converted, where a LibreOffice is installed, by its
 * own format's kind. Pure: the renderer shows it, and the tests check both
 * languages.
 */
import type { SkipReason } from "../core/api";
import type { MessageKey, MessageParams } from "./i18n";

/** Which old Office or WPS file becomes which kind, and how to say what to do with it. */
export interface Step {
  /** The format LibreOffice converts it to, where it can. */
  convert: "docx" | "xlsx" | "pptx" | null;
  /** What to do next: save it with another app, or export it as a PDF. */
  message: MessageKey;
  params?: MessageParams;
}

const STEPS: Readonly<Record<string, Step>> = {
  ".doc": { convert: "docx", message: "skipped.next.docx" },
  ".dot": { convert: "docx", message: "skipped.next.docx" },
  ".docm": { convert: "docx", message: "skipped.next.docx" },
  ".wps": { convert: "docx", message: "skipped.next.wps.docx" },
  ".odt": { convert: "docx", message: "skipped.next.docx" },
  ".wpd": { convert: "docx", message: "skipped.next.docx" },
  ".xls": { convert: "xlsx", message: "skipped.next.xlsx" },
  ".xlt": { convert: "xlsx", message: "skipped.next.xlsx" },
  ".xlsm": { convert: "xlsx", message: "skipped.next.xlsx" },
  ".xlsb": { convert: "xlsx", message: "skipped.next.xlsx" },
  ".et": { convert: "xlsx", message: "skipped.next.wps.xlsx" },
  ".ods": { convert: "xlsx", message: "skipped.next.xlsx" },
  ".ppt": { convert: "pptx", message: "skipped.next.pptx" },
  ".pot": { convert: "pptx", message: "skipped.next.pptx" },
  ".pps": { convert: "pptx", message: "skipped.next.pptx" },
  ".pptm": { convert: "pptx", message: "skipped.next.pptx" },
  ".dps": { convert: "pptx", message: "skipped.next.wps.pptx" },
  ".odp": { convert: "pptx", message: "skipped.next.pptx" },
  ".pages": { convert: null, message: "skipped.next.pages" },
  ".numbers": { convert: null, message: "skipped.next.numbers" },
  ".key": { convert: null, message: "skipped.next.keynote" },
  ".caj": { convert: null, message: "skipped.next.caj" },
  ".eml": { convert: null, message: "skipped.next.mail" },
  ".msg": { convert: null, message: "skipped.next.mail" },
  ".mhtml": { convert: null, message: "skipped.next.savedPage" },
  ".mht": { convert: null, message: "skipped.next.savedPage" },
  ".webarchive": { convert: null, message: "skipped.next.savedPage" },
};

const RECORDINGS: ReadonlySet<string> = new Set(
  ".aac .aiff .amr .avi .flac .m4a .m4v .mka .mkv .mov .mp3 .mp4 .mpeg .mpg .oga .ogg .opus .wav .weba .webm .wma .wmv".split(
    " ",
  ),
);

/** The extension of a file's name, lower case with its dot; "" when it has none. */
export function extensionOf(name: string): string {
  const at = name.lastIndexOf(".");
  return at <= 0 ? "" : name.slice(at).toLowerCase();
}

/** What a skip that isn't about the file's kind says (#4032), by why it was skipped. */
const REASON_STEPS: Readonly<Partial<Record<SkipReason, MessageKey>>> = {
  "broken-link": "skipped.next.brokenLink",
  "no-extension": "skipped.next.noExtension",
  "extension-spaces": "skipped.next.extensionSpaces",
  unreadable: "skipped.next.unreadable",
  "in-use": "skipped.next.inUse",
};

/**
 * What the User can do with a file an add skipped: its plain next step, and
 * the kind LibreOffice turns it into where it can. The step follows why it was
 * skipped (#4032): a broken link, a name with no extension or spaces after it,
 * and a file that couldn't be opened each say so. A file of a kind IncarnaMind
 * doesn't name says which files it reads; one skipped for no known reason (a
 * drag that gave no path) goes by its extension.
 */
export function skippedStep(name: string, reason?: SkipReason): Step {
  const message = reason && REASON_STEPS[reason];
  if (message) {
    return { convert: null, message, params: { ext: extensionOf(name.trimEnd()) } };
  }
  const extension = extensionOf(name);
  if (RECORDINGS.has(extension)) return { convert: null, message: "skipped.next.recording" };
  return STEPS[extension] ?? { convert: null, message: "skipped.next.other" };
}

/** The step for a Word, Excel or PowerPoint 97–2003 file, whatever its name (#4032). */
export const olderOfficeStep = (kind: "doc" | "xls" | "ppt"): Step =>
  STEPS[`.${kind}`] ?? { convert: null, message: "skipped.next.other" };
