import { decodeHtmlEntities } from "./htmlEntities";

/** A page's title as its `head` says, or null. */
export function htmlTitle(source: string): string | null {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  if (!title) return null;
  const text = decodeHtmlEntities((title[1] ?? "").replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
  return text === "" ? null : text;
}
