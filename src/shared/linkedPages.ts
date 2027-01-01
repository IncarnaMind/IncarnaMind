/**
 * The web pages a text links to, told from the text alone (#5152): nothing is looked up or fetched
 * to tell them, and a text from somebody else can name any address.
 */
import { shortenMiddle } from "./naming";
import { arxivOf, doiOf } from "./referenceList";
import { normaliseAddress } from "./webAddresses";

const ADDRESS =
  /(?:https?:\/\/|(?<![\w@.-])www\.)[^\s<>"“”‘’「」『』《》【】（），。；：、！？\u3000]+/giu;
const LOCAL_HOST =
  /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa)$/;
const IP_HOST = /^(?:\[.*\]|[\d.]+)$/;
const BRACKETS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

const count = (text: string, character: string) => text.split(character).length - 1;

/** `written` without the full stop, comma or bracket of the sentence it stands in. */
function withoutSentenceEnd(written: string): string {
  let address = written;
  for (;;) {
    const last = address.at(-1) ?? "";
    const opening = BRACKETS[last];
    const closes = opening !== undefined && count(address, last) > count(address, opening);
    if (!closes && !/[.,;:!?'*_]/.test(last)) return address;
    address = address.slice(0, -1);
  }
}

/** The web addresses written in `text`, as they stand there. */
export const addressesIn = (text: string): string[] =>
  [...text.matchAll(ADDRESS)].map(([written]) => withoutSentenceEnd(written));

/**
 * The address of a page the User can add, for a link a text holds. Null for anything but http and
 * https, for an address on this computer or a local network, and for a paper's, which the reference
 * check and Find sources look after.
 */
export function linkedPage(href: string): string | null {
  const address = /^(?:https?:\/\/|www\.)/i.test(href.trim()) ? normaliseAddress(href) : null;
  if (address === null || doiOf(address) !== null || arxivOf(address) !== null) return null;
  const host = new URL(address).hostname.replace(/\.$/, "");
  return host.includes(".") && !LOCAL_HOST.test(host) && !IP_HOST.test(host) ? address : null;
}

/** What two addresses of one page have in common: "http://www.a.org/b/" and "https://a.org/b". */
export function pageKey(address: string): string {
  const url = URL.parse(address);
  if (!url) return address;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.host.replace(/^www\./, "")}${path}${url.search}`;
}

const SHOWN_LENGTH = 48;

/** A page as a line names it: its site and path, without its query. */
export function shownPage(address: string): string {
  const url = URL.parse(address);
  if (!url) return address;
  let path = url.pathname.replace(/\/+$/, "");
  try {
    path = decodeURI(path);
  } catch {
    // Written with a broken escape: shown as it is.
  }
  return shortenMiddle(`${url.host.replace(/^www\./, "")}${path}`, SHOWN_LENGTH);
}
