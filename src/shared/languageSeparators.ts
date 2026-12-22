import type { Separators } from "./figures";

/** Each language's separators: a formatter is slow to make, and every figure's reading asks for them. */
const separatorsByLanguage = new Map<string, Separators | null>();

export function languageSeparators(language: string): Separators | null {
  let known = separatorsByLanguage.get(language);
  if (known === undefined) {
    known = readLanguageSeparators(language);
    separatorsByLanguage.set(language, known);
  }
  return known;
}

/** A language's separators, as Intl formats 1,234,567.5 in it; null for a language it doesn't know. */
function readLanguageSeparators(language: string): Separators | null {
  let format: Intl.NumberFormat;
  try {
    format = new Intl.NumberFormat(language);
  } catch {
    // Not a language tag at all ("English"): the language says nothing.
    return null;
  }
  // An unknown language falls back to the computer's own, which says nothing about the Document.
  const asked = language.split(/[-_]/)[0]?.toLowerCase();
  if (format.resolvedOptions().locale.split("-")[0]?.toLowerCase() !== asked) return null;
  const parts = format.formatToParts(1234567.5);
  const decimal = parts.find((part) => part.type === "decimal")?.value;
  const group = parts.find((part) => part.type === "group")?.value ?? "";
  if (decimal !== "." && decimal !== ",") return null;
  if (group === "," || group === ".") return { decimal, group };
  if (/^[\s\u00a0\u202f]$/.test(group)) return { decimal, group: " " };
  if (group === "'" || group === "’") return { decimal, group: "'" };
  return null;
}
