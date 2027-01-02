import { type Extensions, getSchema } from "@tiptap/core";
import Code from "@tiptap/extension-code";
import Collaboration from "@tiptap/extension-collaboration";
import { DOMSerializer, Schema } from "@tiptap/pm/model";
import { EditorState, type PluginView, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  prosemirrorToYXmlFragment,
  ySyncPluginKey,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import { describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import { markSentence } from "../../src/core/answers/checks/sentences";
import {
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  COMMENT_MARK,
  MIND_CONTENT_FIELD,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { writeSentenceCheck } from "../../src/renderer/src/editor/figurePlaces";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { INLINE_CODE_MARK } from "../../src/shared/aiText";
import { markKeyOf } from "../../src/shared/markKeys";
import { boundEditorTo, headlessEditor } from "../helpers/editor";

const schema = getSchema(noteExtensions());
const CHANGES = ["proposalDelete", "proposalInsert"];
const CODE_ALLOWED = [...CHANGES, "generated", "keptUser", "claimCheck"];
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
    expect(claimSpans(roundTripped, null)).toHaveLength(1);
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
    const spans = claimSpans(checkedDoc, null);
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

  // protects=#3961 schema compatibility: a Note saved before the change opens unchanged in the new build, and a Note with checked inline code saved after the change opens in the previous build's stricter InlineCode schema without losing text or marks
  test("notes saved before and after the change open across builds without losing text or marks", () => {
    const PreviousInlineCode = Code.extend({
      excludes: [
        INLINE_CODE_MARK,
        CLAIM_CHECK_MARK,
        COMMENT_MARK,
        "link",
        "bold",
        "italic",
        "strike",
        "underline",
        "highlight",
        WORD_RUN_MARK,
        WORD_TAB_MARK,
        TEXT_COLOR_MARK,
        TEXT_FONT_MARK,
        TEXT_SIZE_MARK,
        SUPERSCRIPT_MARK,
        SUBSCRIPT_MARK,
      ].join(" "),
    });
    const previousExtensions = () =>
      noteExtensions().map((ext) => (ext.name === INLINE_CODE_MARK ? PreviousInlineCode : ext));

    const bind = (ydoc: Y.Doc, extensions: Extensions) => {
      const editor = headlessEditor([
        ...extensions,
        Collaboration.configure({ document: ydoc, field: MIND_CONTENT_FIELD }),
      ]);
      const sync = editor.state.plugins.find((plugin) => plugin.spec.key === ySyncPluginKey);
      const view = {
        get state() {
          return editor.state;
        },
        dispatch: (transaction: Transaction) => editor.view.dispatch(transaction),
        hasFocus: () => false,
      } as unknown as EditorView;
      let binding: PluginView | undefined;
      editor.on("transaction", () => binding?.update?.(view, editor.state));
      binding = sync?.spec.view?.(view);
      if (!binding) throw new Error("The editor has no Yjs binding.");
      onTestFinished(() => binding?.destroy?.());
      return editor;
    };

    // 1. Saved before the change: inline code without claimCheck beside checked plain text.
    const beforeDoc = new Y.Doc();
    const beforeFrag = beforeDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const beforeP = new Y.XmlElement("paragraph");
    beforeP.setAttribute("id", "b-before");
    const beforeText = new Y.XmlText();
    beforeText.insert(0, "KPI-03", { code: {} });
    beforeText.insert(6, " is $10M.", { [markKeyOf("claimCheck", CHECK_ATTRS.id)]: CHECK_ATTRS });
    beforeP.insert(0, [beforeText]);
    beforeFrag.insert(0, [beforeP]);
    const beforeSaved = beforeFrag.toString();

    const openedNew = boundEditorTo(beforeDoc);
    expect(() => openedNew.state.doc.check()).not.toThrow();
    expect(openedNew.state.doc.textContent).toBe("KPI-03 is $10M.");
    expect(claimSpans(openedNew.state.doc, null)).toHaveLength(1);
    const newCodeRuns: string[] = [];
    openedNew.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type.name === INLINE_CODE_MARK)) {
        newCodeRuns.push(node.text ?? "");
      }
      return true;
    });
    expect(newCodeRuns).toEqual(["KPI-03"]);
    expect(beforeFrag.toString()).toBe(beforeSaved);

    // 2. Saved after the change: checked inline code (including an all-code sentence).
    const afterDoc = new Y.Doc();
    const afterFrag = afterDoc.getXmlFragment(MIND_CONTENT_FIELD);
    const p1 = new Y.XmlElement("paragraph");
    p1.setAttribute("id", "b-mixed");
    const t1 = new Y.XmlText();
    t1.insert(0, "KPI-03", { code: {}, generated: {} });
    t1.insert(6, " is $10M.", { generated: {} });
    p1.insert(0, [t1]);
    const p2 = new Y.XmlElement("paragraph");
    p2.setAttribute("id", "b-all");
    const t2 = new Y.XmlText();
    t2.insert(0, "KPI-03 = $10M", { code: {}, generated: {} });
    p2.insert(0, [t2]);
    afterFrag.insert(0, [p1, p2]);
    markSentence(p1, 0, "KPI-03 is $10M.".length, CHECK_ATTRS);
    markSentence(p2, 0, "KPI-03 = $10M".length, {
      ...CHECK_ATTRS,
      id: "chk-2",
      text: "KPI-03 = $10M",
    });
    const savedBeforeOpen = afterFrag.toString();

    const openedInPrevious = bind(afterDoc, previousExtensions());
    expect(openedInPrevious.state.doc.textContent).toBe("KPI-03 is $10M.KPI-03 = $10M");
    expect(claimSpans(openedInPrevious.state.doc, null)).toHaveLength(2);
    const prevCodeRuns: string[] = [];
    openedInPrevious.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type.name === INLINE_CODE_MARK)) {
        prevCodeRuns.push(node.text ?? "");
      }
      return true;
    });
    expect(prevCodeRuns).toEqual(["KPI-03", "KPI-03 = $10M"]);
    expect(afterFrag.toString()).toBe(savedBeforeOpen);
  });
});
