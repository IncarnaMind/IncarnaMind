/**
 * A reply of the User's own AI in a Note's conversation as Blocks (#3765): the Markdown it wrote
 * made into the node types of Notes, and each Citation IncarnaMind gave its connection the Citation
 * a Note holds, so its card and its Document's place are the Note's own. Any other `[cite:…]` is
 * left out in prose, while code spans and fenced code blocks keep literal `[cite:…]` text intact.
 */

import { markdownToBlocks } from "../core/answers/markdown";
import type { NoteCitation } from "../core/api";
import {
  citationNode,
  type NodeJSON,
  replaceMarkers,
  withoutSpaceBeforeRemoved,
} from "./blockJson";
import { placeCitationsInBlocks } from "./citationStop";

const TOKEN = /[ \t]?\[cite:([a-z0-9]{1,32})\]/g;

export function applyReplyCitations(
  blocks: readonly NodeJSON[],
  citations: readonly NoteCitation[] | ReadonlyMap<string, NoteCitation>,
): NodeJSON[] {
  const byToken: ReadonlyMap<string, NoteCitation> =
    "get" in citations ? citations : new Map(citations.map((each) => [each.token, each] as const));
  const cited = replaceMarkers(blocks, TOKEN, (match, before, after) => {
    const token = match[1] ?? "";
    const found = byToken.get(token);
    if (found) return { before, put: citationNode(found.citation) };
    return { before: withoutSpaceBeforeRemoved(before, after), put: null };
  });
  return placeCitationsInBlocks(cited).blocks;
}

export function replyBlocks(
  text: string,
  citations: readonly NoteCitation[],
  options?: { streaming?: boolean },
): NodeJSON[] {
  const parsed = markdownToBlocks(text, options?.streaming ? { streaming: true } : undefined);
  return applyReplyCitations(parsed, citations);
}
