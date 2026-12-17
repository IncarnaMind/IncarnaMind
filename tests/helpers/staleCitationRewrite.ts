import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { UpdateCitationTarget } from "../../src/core/agents/noteAskPurpose";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { CITATION_NODE, MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

/**
 * A sentence whose Citation's Document changed, rewritten by Update the sentence where the AI
 * reads Documents as files (#4392): its stale Citation is taken out with the rewrite.
 */
const schema = getSchema(noteExtensions());

const cite = (id: string, documentId: string, contentHash: string, quote: string) => ({
  type: CITATION_NODE,
  attrs: {
    id,
    passageId: `p-${id}`,
    documentId,
    documentName: documentId === "docA" ? "Contract.md" : "Schedule.md",
    contentHash,
    quote,
    pageFrom: 1,
    pageTo: 1,
    check: "found",
  },
});

const cited: JSONContent[] = [
  {
    type: "paragraph",
    attrs: { id: "p1" },
    content: [
      { type: "text", text: "Governing law is England and Wales " },
      cite("c-keep", "docB", "hash-docB-v1", "England and Wales"),
      { type: "text", text: ". Notice period is sixty days" },
      cite("c-stale", "docA", "hash-docA-v1", "Notice period is sixty days."),
      { type: "text", text: "." },
    ],
  },
];

const target: UpdateCitationTarget = {
  blockId: "p1",
  before: "Governing law is England and Wales . ",
  sentence: "Notice period is sixty days.",
  after: "",
  documentId: "docA",
  newContentHash: "hash-docA-v2",
  citationId: "c-stale",
};

export const ORIGINAL =
  "Governing law is England and Wales [c-keep]. Notice period is sixty days[c-stale].";
export const REWRITTEN =
  "Governing law is England and Wales [c-keep]. The notice period is forty-five days.";

/** The rewrite in two changed spans, with the stale Citation's handle kept or left out. */
export function proposedTwoSpans(handle: "kept" | "left out") {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  prosemirrorToYXmlFragment(schema.nodeFromJSON({ type: "doc", content: cited }), blocks);
  let seq = 0;
  const text = `Governing law is England and Wales [kept:1]. The notice period is forty-five days${handle === "kept" ? "[kept:2]" : ""}.`;
  doc.transact(() =>
    proposeNamed(
      blocks,
      namedNote(blocks, { citation: () => null, waiting: "", busy: "" }),
      [{ kind: "rewrite", at: 0, text }],
      {
        request: "req-update",
        made: {
          source: "outside-agent",
          agent: "Claude Code",
          pairingId: "pair-1",
          createdAt: "2026-12-09T00:00:00.000Z",
        },
        cited: () => null,
        notFound: "[not found]",
        newId: () => `id-${++seq}`,
        updateCitation: { kind: "update-citation", target },
        cannotCite: true,
      },
    ),
  );
  return { doc, blocks };
}

/** The Note's first paragraph as it reads, each inline node as its id in brackets. */
export function wordsOf(blocks: Y.XmlFragment): string {
  return (yXmlFragmentToProsemirrorJSON(blocks).content?.[0]?.content ?? [])
    .map((each: JSONContent) => (each.type === "text" ? each.text : `[${each.attrs?.id}]`))
    .join("");
}
