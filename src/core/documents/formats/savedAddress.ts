/**
 * The web address a page saved as a file names as its own (#5152): the one a browser or the
 * SingleFile extension wrote in it, else the page's canonical link, else its og:url. Read from the
 * file alone, and never fetched.
 */
import { linkedPage } from "../../../shared/linkedPages";
import { decodeHtmlEntities } from "./htmlEntities";

const WRITTEN_ON_SAVING = [
  /<!--\s*saved from url=(?:\(\d+\))?(\S+)/i,
  /<!--\s*Page saved with SingleFile\s+url:\s*(\S+)/i,
];
const NOT_TAGS = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
const ATTRIBUTE = /([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;

/** Of each `name` tag in `head`, its attributes. */
const tagsOf = (head: string, name: "link" | "meta") =>
  [...head.matchAll(new RegExp(`<${name}\\b[^<>]{0,4000}>`, "gi"))].map(
    ([tag]) =>
      new Map(
        [...tag.matchAll(ATTRIBUTE)].map(([, key = "", double, single, bare]) => [
          key.toLowerCase(),
          decodeHtmlEntities(double ?? single ?? bare ?? "", { attribute: true }).trim(),
        ]),
      ),
  );

export function savedAddress(source: string): string | null {
  const start = source.slice(0, 20_000);
  const tags = source.replace(NOT_TAGS, "");
  const head = /^[\s\S]*?(?=<body\b)/i.exec(tags)?.[0] ?? tags.slice(0, 20_000);
  const named = [
    ...WRITTEN_ON_SAVING.map((pattern) => pattern.exec(start)?.[1]),
    tagsOf(head, "link")
      .find((tag) => /(?:^|\s)canonical(?:\s|$)/i.test(tag.get("rel") ?? ""))
      ?.get("href"),
    tagsOf(head, "meta")
      .find((tag) => tag.get("property")?.toLowerCase() === "og:url")
      ?.get("content"),
  ];
  for (const each of named) {
    const page = each === undefined ? null : linkedPage(each);
    if (page !== null) return page;
  }
  return null;
}
