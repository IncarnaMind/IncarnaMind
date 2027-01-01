/**
 * Calculated figure handles (`[figure:n shown]`) in named Note reads and writes (#3958):
 * validates the shown text and prevents dropping a figure's handle to write its number as words,
 * while withholding values of Documents kept inside a Folder outside the Note.
 */
import type * as Y from "yjs";

export type WithheldFigure = (node: Y.XmlElement) => string | null;

/** The figure a calculated figure shows, as the User reads it. */
export const figureShown = (node: Y.XmlElement): string => {
  const figure: unknown = node.getAttribute("figure");
  const shown =
    typeof figure === "object" && figure !== null && "shown" in figure ? figure.shown : null;
  return typeof shown === "string" ? shown.replace(/[\]\n]/g, " ").trim() : "";
};

export const figureWithheld = (node: Y.XmlElement, withheld?: WithheldFigure): string | null => {
  const label = withheld?.(node);
  return label == null
    ? null
    : label
        .replace(/[\]\n]/g, " ")
        .trim()
        .slice(0, 60)
        .trim();
};

const figureHandle = (n: number, shown: string) =>
  `[figure:${n}${shown === "" ? "" : ` ${shown}`}]`;

/**
 * Checks every `[figure:n shown]` handle in `written` against its figure node: returns the
 * refusal details when `shown` matches neither the real figure nor its withheld label.
 */
export function wrongFigureShown(
  figures: readonly Y.XmlElement[],
  written: string,
  handlePattern: RegExp,
  withheld?: WithheldFigure,
): { handle: string; kept: string } | null {
  for (const match of written.matchAll(handlePattern)) {
    if (match[1] !== "figure") continue;
    const n = Number(match[2]);
    const node = figures[n - 1];
    const sent = /^\[figure:\d+ ([^\]\n]*)\]$/.exec(match[0])?.[1]?.trim() ?? "";
    if (!node || sent === "") continue;
    const real = figureShown(node);
    const hidden = figureWithheld(node, withheld);
    if (sent === real || (hidden !== null && sent === hidden)) continue;
    return { handle: match[0], kept: figureHandle(n, hidden ?? real) };
  }
  return null;
}

/**
 * Checks whether `written` drops a calculated figure's handle and writes its number as plain
 * words; withheld figures are never checked or named in refusals.
 */
export function figureWrittenAsWords(
  figures: readonly Y.XmlElement[],
  kept: readonly string[],
  read: string,
  written: string,
  handlePattern: RegExp,
  withheld?: WithheldFigure,
): { figure: string; handle: string } | null {
  const count = (text: string, shown: string) => {
    const at = new RegExp(
      `(?<![\\p{L}\\p{N}])${shown.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`,
      "gu",
    );
    return (text.replace(handlePattern, " ").match(at) ?? []).length;
  };
  for (let at = 0; at < figures.length; at++) {
    if (kept.includes(`figure:${at + 1}`)) continue;
    const node = figures[at];
    if (!node || figureWithheld(node, withheld) !== null) continue;
    const shown = figureShown(node);
    if (!/\p{N}/u.test(shown)) continue;
    if (count(written, shown) > count(read, shown)) {
      return { figure: shown, handle: figureHandle(at + 1, shown) };
    }
  }
  return null;
}
