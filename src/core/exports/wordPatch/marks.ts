import type { MarkJSON } from "../../../shared/blockJson";
import { readTextColor, readTextFont, readTextSize } from "../../../shared/paragraphFormat";
import {
  COMMENT_MARK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
} from "../../api";

/** The formatting of text the export writes: the editor's marks, and its link. */
export interface TextMarks {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  highlight: boolean;
  code: boolean;
  link: string | null;
  color: string | null;
  font: string | null;
  size: number | null;
  vertical: "superscript" | "subscript" | null;
  /** The comments the text is on (#328), by the records' ids; not a format, so a change to them rewrites no run. */
  comments: readonly string[];
}

export const NO_MARKS: TextMarks = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  highlight: false,
  code: false,
  link: null,
  color: null,
  font: null,
  size: null,
  vertical: null,
  comments: [],
};

export function marksOf(marks: readonly MarkJSON[] | undefined): TextMarks {
  const has = (type: string) => marks?.some((mark) => mark.type === type) ?? false;
  const attribute = (type: string, name: string) =>
    marks?.find((mark) => mark.type === type)?.attrs?.[name];
  const link = attribute("link", "href");
  return {
    bold: has("bold"),
    italic: has("italic"),
    underline: has("underline"),
    strike: has("strike"),
    highlight: has("highlight"),
    code: has("code"),
    link: typeof link === "string" && link !== "" ? link : null,
    color: readTextColor(attribute(TEXT_COLOR_MARK, "color")),
    font: readTextFont(attribute(TEXT_FONT_MARK, "family")),
    size: readTextSize(attribute(TEXT_SIZE_MARK, "size")),
    vertical: has(SUPERSCRIPT_MARK) ? "superscript" : has(SUBSCRIPT_MARK) ? "subscript" : null,
    comments: (marks ?? []).flatMap((mark) => {
      const id = mark.type === COMMENT_MARK ? mark.attrs?.id : null;
      return typeof id === "string" && id !== "" ? [id] : [];
    }),
  };
}

export const sameMarks = (a: TextMarks, b: TextMarks): boolean =>
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.underline === b.underline &&
  a.strike === b.strike &&
  a.highlight === b.highlight &&
  a.code === b.code &&
  a.link === b.link &&
  a.color === b.color &&
  a.font === b.font &&
  a.size === b.size &&
  a.vertical === b.vertical;

/** Text's marks with the file's colour, font, size and raise where they have none. */
export const withFileFormat = (marks: TextMarks, file: TextMarks): TextMarks => ({
  ...marks,
  color: marks.color ?? file.color,
  font: marks.font ?? file.font,
  size: marks.size ?? file.size,
  vertical: marks.vertical ?? file.vertical,
});
