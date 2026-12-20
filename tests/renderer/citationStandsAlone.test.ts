/**
 * The card's "stands alone" line (#4637) is said only of a Citation in a paragraph whose text holds
 * no sentence around it: never in a footnote, whose own editor has no paragraph to read.
 */
import { getSchema } from "@tiptap/core";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { CITATION_NODE } from "../../src/core/api";
import { standsAloneInParagraph } from "../../src/renderer/src/editor/citationSentence";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

type FootnoteExtensions = typeof import("../../src/renderer/src/editor/FootnoteText");
let footnoteTextExtensions: FootnoteExtensions["footnoteTextExtensions"];

// The footnote's editor reaches the window's store, which reads the bridge the preload exposes.
beforeAll(async () => {
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) =>
        name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
    },
  );
  vi.stubGlobal("window", { incarnamind: bridge, incarnamindFiles: bridge });
  ({ footnoteTextExtensions } = await import("../../src/renderer/src/editor/FootnoteText"));
});

const CITATION = {
  type: CITATION_NODE,
  attrs: { id: "c1", documentId: "terms", contentHash: "v1", quote: "The fee is 5 per cent." },
};

function citationPos(doc: ProseMirrorNode): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === CITATION_NODE) found = pos;
  });
  return found;
}

const inNote = (content: object[]) =>
  ProseMirrorNode.fromJSON(getSchema(noteExtensions()), {
    type: "doc",
    content: [{ type: "paragraph", content }],
  });

const inFootnote = (content: object[]) =>
  ProseMirrorNode.fromJSON(
    getSchema(
      footnoteTextExtensions(
        null,
        { onLeave: () => undefined, mind: null },
        { mind: null, footnoteId: "f1", mindId: "m1" },
      ),
    ),
    { type: "doc", content },
  );

describe("a Citation that stands alone (#4637)", () => {
  // protects=the line shows for a Citation alone in its paragraph and not for one after a sentence; fails_when=a Citation alone gets no line, or one in a sentence gets it
  test("in a Note: alone in its paragraph, yes; after a sentence, no", () => {
    const alone = inNote([CITATION]);
    expect(standsAloneInParagraph(alone, citationPos(alone))).toBe(true);
    const inSentence = inNote([{ type: "text", text: "The fee is 5 per cent." }, CITATION]);
    expect(standsAloneInParagraph(inSentence, citationPos(inSentence))).toBe(false);
  });

  // protects=a footnote's Citation never gets the line, as its editor has no paragraph to read; fails_when=a footnote reading "See the schedule: the fee is 5 per cent[c]." says the Citation stands alone
  test("in a footnote: never", () => {
    const footnote = inFootnote([
      { type: "text", text: "See the schedule: the fee is 5 per cent" },
      CITATION,
      { type: "text", text: "." },
    ]);
    expect(standsAloneInParagraph(footnote, citationPos(footnote))).toBe(false);
    const aloneFootnote = inFootnote([CITATION]);
    expect(standsAloneInParagraph(aloneFootnote, citationPos(aloneFootnote))).toBe(false);
  });
});
