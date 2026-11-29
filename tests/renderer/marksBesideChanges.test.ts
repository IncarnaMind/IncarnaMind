import { getSchema } from "@tiptap/core";
import { DOMSerializer, Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { markSentence } from "../../src/core/answers/checks/sentences";
import type { ClaimCheckAttributes } from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { writeSentenceCheck } from "../../src/renderer/src/editor/figurePlaces";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { markKeyOf } from "../../src/shared/markKeys";

const schema = getSchema(noteExtensions());
const CHANGES = ["proposalDelete", "proposalInsert"];
const CODE_ALLOWED = [...CHANGES, "generated", "claimCheck"];
const others = Object.keys(schema.marks).filter((name) => !CHANGES.includes(name));
const othersForCheck = Object.keys(schema.marks).filter((name) => name !== "claimCheck");
const codeExcluded = Object.keys(schema.marks).filter((name) => !CODE_ALLOWED.includes(name));

const CHECK_ATTRS: ClaimCheckAttributes = {
  id: "chk-1",
  request: "req-1",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: null,
  modelId: "Claude Code",
  text: "npm test",
  evidence: null,
  says: "Confirmed.",
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-11-29T00:00:00.000Z",
};

const attrsFor = (name: string) =>
  name === "claimCheck" ? { ...CHECK_ATTRS } : { id: "p1", request: "r1" };

const paragraphOf = (...marks: string[]) =>
  schema.node("doc", null, [
    schema.node("paragraph", null, [
      schema.text(
        "npm test",
        marks.map((name) => schema.mark(name, attrsFor(name))),
      ),
    ]),
  ]);

describe("Marks beside a change (#2362)", () => {
  // protects=words with any mark the Note has, inline code included, can be struck or added by a Proposal and the Note still reads; fails_when=a mark, old or new, excludes proposalDelete or proposalInsert, so a rewrite of those words breaks the Note; no_claim=how each mark is drawn.
  test.each(others)("%s beside a change", (name) => {
    for (const change of CHANGES) {
      const doc = paragraphOf(name, change);
      expect(() => doc.check()).not.toThrow();
      expect(doc.firstChild?.firstChild?.marks.map((mark) => mark.type.name).sort()).toEqual(
        [name, change].sort(),
      );
    }
  });

  // protects=every mark in the Note schema coexists with claimCheck so checking a sentence never produces an invalid ProseMirror mark collection (#3961); fails_when=any mark in noteExtensions excludes claimCheck or breaks Yjs round-trip
  test.each(othersForCheck)("%s beside claimCheck", (name) => {
    const doc = paragraphOf(name, "claimCheck");
    expect(() => doc.check()).not.toThrow();
    expect(doc.firstChild?.firstChild?.marks.map((mark) => mark.type.name).sort()).toEqual(
      [name, "claimCheck"].sort(),
    );

    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment("content");
    prosemirrorToYXmlFragment(paragraphOf(name), fragment);
    const paragraph = fragment.get(0);
    expect(paragraph).toBeInstanceOf(Y.XmlElement);
    markSentence(paragraph as Y.XmlElement, 0, "npm test".length, CHECK_ATTRS);
    const roundTripped = yXmlFragmentToProseMirrorRootNode(fragment, schema);
    expect(() => roundTripped.check()).not.toThrow();
    expect(claimSpans(roundTripped)).toHaveLength(1);
  });

  // protects=inline code still holds no other look or comment, while taking AI text (generated), a change's marks and a sentence check (#2362, #3839, #3961); fails_when=code can be bold or a link, or excludes generated, claimCheck or a change's mark
  test("inline code holds only AI text, check and a change's marks", () => {
    const code = schema.marks.code;
    expect(codeExcluded.filter((name) => !code?.excludes(schema.marks[name] ?? code))).toEqual([]);
    expect(CODE_ALLOWED.filter((name) => code?.excludes(schema.marks[name] ?? code))).toEqual([]);
    for (const change of CHANGES) {
      const doc = paragraphOf("code", "generated", "claimCheck", change);
      expect(() => doc.check()).not.toThrow();
      expect(doc.firstChild?.firstChild?.marks.map((mark) => mark.type.name).sort()).toEqual(
        ["claimCheck", "code", "generated", change].sort(),
      );
    }
  });

  // protects=a checked sentence with inline code at its start, middle, end, or spanning the whole sentence gets its check mark cleanly while keeping code's <code> look (#3961); fails_when=doc.check throws, the sentence loses its check span, or code drops its mark/tag
  test.each([
    {
      label: "start",
      parts: [
        { text: "KPI-03", code: true },
        { text: " reports Q3 revenue.", code: false },
      ],
    },
    {
      label: "middle",
      parts: [
        { text: "Cell ", code: false },
        { text: "Summary!E4", code: true },
        { text: " holds Q3 revenue.", code: false },
      ],
    },
    {
      label: "end",
      parts: [
        { text: "Q3 revenue sits in ", code: false },
        { text: "Summary!E4", code: true },
      ],
    },
    {
      label: "all code",
      parts: [{ text: "KPI-03 = $10,044,861", code: true }],
    },
  ])("checked sentence with inline code at $label keeps code look and check mark", ({ parts }) => {
    const fullText = parts.map((p) => p.text).join("");
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment("content");
    const doc = schema.node("doc", null, [
      schema.node(
        "paragraph",
        null,
        parts.map((part) =>
          schema.text(
            part.text,
            part.code
              ? [schema.mark("generated"), schema.mark("code")]
              : [schema.mark("generated")],
          ),
        ),
      ),
    ]);
    prosemirrorToYXmlFragment(doc, fragment);
    const paragraph = fragment.get(0) as Y.XmlElement;
    markSentence(paragraph, 0, fullText.length, { ...CHECK_ATTRS, text: fullText });

    const checkedDoc = yXmlFragmentToProseMirrorRootNode(fragment, schema);
    expect(() => checkedDoc.check()).not.toThrow();
    const spans = claimSpans(checkedDoc);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.sentence.text).toBe(fullText);

    // Every inline code text run keeps its code mark alongside claimCheck.
    const codeTexts: string[] = [];
    checkedDoc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type.name === "code")) {
        codeTexts.push(node.text ?? "");
        expect(node.marks.some((m) => m.type.name === "claimCheck")).toBe(true);
      }
      return true;
    });
    expect(codeTexts).toEqual(parts.filter((p) => p.code).map((p) => p.text));

    // DOM serialisation keeps the <code> element around code text.
    const spec = DOMSerializer.fromSchema(schema);
    expect(spec.marks.code?.(schema.mark("code"), true)).toEqual(["code", {}, 0]);
  });

  // protects=writeSentenceCheck skips any text node whose existing mark excludes claimCheck in a schema that forbids them together (#3961); fails_when=writeSentenceCheck produces an invalid mark collection
  test("writeSentenceCheck respects marks that exclude claimCheck", () => {
    const strict = new Schema({
      nodes: {
        doc: { content: "paragraph+" },
        paragraph: { content: "text*" },
        text: {},
      },
      marks: {
        claimCheck: {
          attrs: { id: { default: "chk-1" } },
          toDOM: () => ["span", 0],
        },
        locked: {
          excludes: "claimCheck",
          toDOM: () => ["kbd", 0],
        },
      },
    });
    const doc = strict.node("doc", null, [
      strict.node("paragraph", null, [
        strict.text("Check "),
        strict.text("locked", [strict.mark("locked")]),
        strict.text(" end."),
      ]),
    ]);
    const state = EditorState.create({ doc });
    const tr = state.tr;
    writeSentenceCheck(tr, { from: 1, to: doc.content.size - 1 }, CHECK_ATTRS);
    expect(() => tr.doc.check()).not.toThrow();
    const marked: string[] = [];
    tr.doc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type.name === "claimCheck")) {
        marked.push(node.text ?? "");
      }
      return true;
    });
    expect(marked).toEqual(["Check ", " end."]);
  });

  // protects=code is stored in the Mind's Yjs document under its own name, as before, so Notes written before keep their code; fails_when=code is stored as an overlapping mark with a suffix; no_claim=none beyond protects.
  test("code is stored under its own name", () => {
    const fragment = new Y.Doc().getXmlFragment("content");
    prosemirrorToYXmlFragment(paragraphOf("code", "proposalDelete"), fragment);
    // The change beside it is under a key of its own (#2996).
    expect(fragment.toString()).toMatch(
      new RegExp(`^<paragraph><code><${markKeyOf("proposalDelete", "p1")} [^>]*>npm test<`),
    );
  });
});
