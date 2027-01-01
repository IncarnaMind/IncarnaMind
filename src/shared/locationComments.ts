import type { MessageKey, MessageParams } from "./i18n";
import { anchorsOf, type UnitText } from "./units";

type Translate = (key: MessageKey, params?: MessageParams) => string;

export interface LocationComment {
  author: string | null;
  cell?: string;
}

export function parseLocationComment(v: unknown): { comment?: LocationComment } {
  if (typeof v !== "object" || v === null || (v as Record<string, unknown>).author === undefined)
    return {};
  const { author, cell } = v as Record<string, unknown>;
  return {
    comment: {
      author: typeof author === "string" && author ? author : null,
      ...(typeof cell === "string" && cell && { cell }),
    },
  };
}

export function formatLocationComment(
  base: string | null,
  comment: LocationComment | undefined,
  t: Translate,
): string {
  if (!comment) return base ?? "";
  const prefix = base === null ? "location.comment" : "location.section.comment";
  const key =
    `${prefix}${comment.cell ? ".cell" : ""}${comment.author ? "" : ".anonymous"}` as MessageKey;
  return t(key, {
    ...(base !== null && { section: base }),
    ...(comment.author && { author: comment.author }),
    ...(comment.cell && { cell: comment.cell }),
  });
}

export function commentAt(unit: UnitText, offset: number): LocationComment | null {
  for (const anchor of anchorsOf(unit)) {
    if (anchor.start > offset || offset >= anchor.end || !anchor.target.startsWith("comment")) {
      continue;
    }
    const comment = unit.label?.comments?.find((each) => each.target === anchor.target);
    return { author: comment?.author ?? null, ...(comment?.cell && { cell: comment.cell }) };
  }
  return null;
}
