/**
 * Unit tests for schema-driven `blockLossesAs` / `rangeLossesAs` and turning a Block into Code
 * across `/code`, `Mod-Alt-c`, and ```` ``` ```` / `~~~` input rules.
 */
import { randomUUID } from "node:crypto";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  IMAGE_NODE,
  MIND_CONTENT_FIELD,
  MISSING_NUMBER_NODE,
  PAGE_BREAK_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_ATOM_NODE,
  WORD_CHANGE_ID,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../../src/core/api";
import {
  blockLossesAs,
  DISCARDABLE_BLOCK_MARKS,
  rangeLossesAs,
} from "../../src/renderer/src/editor/blockKindLoss";
import { toggleCodeBlockOrNotify } from "../../src/renderer/src/editor/lazyCodeBlock";
import { ProposalRewrites } from "../../src/renderer/src/editor/proposalRewrites";
import { noteSlashItems } from "../../src/renderer/src/editor/slashItems";
import { useNotices } from "../../src/renderer/src/notices";
import { INLINE_CODE_MARK } from "../../src/shared/aiText";
import { targetHash } from "../../src/shared/proposals";
import { boundEditorTo } from "../helpers/editor";

function makeEditor(build: (blocks: Y.XmlFragment) => void) {
  const yDoc = new Y.Doc();
  const blocks = yDoc.getXmlFragment(MIND_CONTENT_FIELD);
  yDoc.transact(() => build(blocks));
  const editor = boundEditorTo(yDoc, [ProposalRewrites.configure({ translate: (k) => String(k) })]);
  yUndoPluginKey.getState(editor.state)?.undoManager?.clear();
  return { editor, yDoc, blocks };
}

function codeTypeOf(editor: ReturnType<typeof boundEditorTo>) {
  const type = editor.schema.nodes.codeBlock;
  if (!type) throw new Error("missing codeBlock node type");
  return type;
}

function runCodeShortcut(editor: ReturnType<typeof boundEditorTo>): boolean {
  return toggleCodeBlockOrNotify(editor);
}

function runCodeInputRule(
  editor: ReturnType<typeof boundEditorTo>,
  fence: "``` " | "~~~ ",
): boolean {
  const prefix = fence.slice(0, -1);
  const trigger = fence.slice(-1);
  const start = 1;
  editor.view.dispatch(editor.state.tr.insertText(prefix, start));
  const pos = start + prefix.length;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
  let handled = false;
  for (const plugin of editor.state.plugins) {
    const fn = plugin.props.handleTextInput;
    if (fn?.call(plugin, editor.view, pos, pos, trigger, () => editor.state.tr)) {
      handled = true;
      break;
    }
  }
  if (!handled) {
    editor.view.dispatch(editor.state.tr.insertText(trigger, pos));
  }
  return editor.state.doc.child(0).type.name === "codeBlock";
}

function runCodeSlash(editor: ReturnType<typeof boundEditorTo>): void {
  const end = editor.state.doc.child(0).nodeSize - 1;
  editor.view.dispatch(editor.state.tr.insertText("/code", end));
  const item = noteSlashItems.find((i) => i.id === "code");
  expect(item).toBeDefined();
  item?.run(editor, { from: end, to: end + 5 });
}

describe("blockLossesAs and turning a Block into Code", () => {
  beforeEach(() => {
    useNotices.setState({ errors: [], confirmation: null });
  });

  // protects=formatting marks, AI generated mark, check mark, and line breaks can convert to codeBlock with newlines preserved; fails_when=allowed marks or hardBreak are falsely blocked or hardBreak is dropped instead of becoming "\n"
  it("allows formatting marks, AI text, check marks, and line breaks into Code (turning hardBreak into a newline)", () => {
    const { editor } = makeEditor((blocks) => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
      const t1 = new Y.XmlText();
      t1.insert(0, "bold ", { bold: {} });
      t1.insert(5, "https://example.com", { link: { href: "https://example.com" } });
      t1.insert(24, " hi ", { highlight: {}, [INLINE_CODE_MARK]: {} });
      t1.insert(28, "styled ", {
        [SUPERSCRIPT_MARK]: {},
        [TEXT_COLOR_MARK]: { color: "#111" },
        [TEXT_FONT_MARK]: { font: "serif" },
        [TEXT_SIZE_MARK]: { size: 14 },
        [WORD_RUN_MARK]: { k: "r1" },
      });
      t1.insert(35, "\t", { [WORD_TAB_MARK]: {} });
      t1.insert(36, "checked ", {
        [CLAIM_CHECK_MARK]: { verdict: "supported", sentence: "checked" },
        [SUBSCRIPT_MARK]: {},
      });
      t1.insert(44, "ai", { [GENERATED_MARK]: {} });
      const br = new Y.XmlElement("hardBreak");
      const t2 = new Y.XmlText("line two");
      p.insert(0, [t1, br, t2]);
      blocks.push([p]);
    });

    const codeType = codeTypeOf(editor);
    expect(DISCARDABLE_BLOCK_MARKS.has(CLAIM_CHECK_MARK)).toBe(true);
    expect(blockLossesAs(editor.state.doc.child(0), codeType)).toEqual([]);

    // Convert via shortcut -> becomes codeBlock, keeps generated mark and turns hardBreak into "\n".
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
    expect(runCodeShortcut(editor)).toBe(true);
    expect(useNotices.getState().errors).toEqual([]);
    const code = editor.state.doc.child(0);
    expect(code.type.name).toBe("codeBlock");
    expect(code.textContent).toBe("bold https://example.com hi styled \tchecked ai\nline two");
    const keptMarks = new Set<string>();
    code.descendants((node) => {
      for (const m of node.marks) keptMarks.add(m.type.name);
    });
    expect([...keptMarks]).toEqual([GENERATED_MARK]);

    // Toggling back from codeBlock to paragraph works with no notice.
    expect(runCodeShortcut(editor)).toBe(true);
    expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(useNotices.getState().errors).toEqual([]);

    // Undo restores the codeBlock, and a second Undo restores the original paragraph + hardBreak.
    yUndoPluginKey.getState(editor.state)?.undoManager?.undo();
    yUndoPluginKey.getState(editor.state)?.undoManager?.undo();
    expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    let hasBreak = false;
    editor.state.doc.child(0).descendants((n) => {
      if (n.type.name === "hardBreak") hasBreak = true;
    });
    expect(hasBreak).toBe(true);
    editor.destroy();

    // Positive input-rule check: ``` on a paragraph with formatting + hardBreak turns into codeBlock.
    for (const fence of ["``` ", "~~~ "] as const) {
      const { editor: fenceEd } = makeEditor((blocks) => {
        const p = new Y.XmlElement("paragraph");
        const t1 = new Y.XmlText();
        t1.insert(0, "one", { bold: {} });
        p.insert(0, [t1, new Y.XmlElement("hardBreak"), new Y.XmlText("two")]);
        blocks.push([p]);
      });
      expect(runCodeInputRule(fenceEd, fence), fence).toBe(true);
      expect(fenceEd.state.doc.child(0).type.name).toBe("codeBlock");
      expect(fenceEd.state.doc.child(0).textContent).toBe("one\ntwo");
      expect(useNotices.getState().errors).toEqual([]);
      fenceEd.destroy();
    }
  });

  // protects=Code refuses any Block holding formulas, calculated/missing numbers, Citations, chips, pictures, Word atoms, footnotes, page breaks, comments, or waiting changes across /code, Mod-Alt-c, and ```/~~~; fails_when=any of these is silently dropped or exposed by becoming Code
  it("refuses Code for meaningful inline nodes, comments, and waiting changes across /code, Mod-Alt-c, and fences", () => {
    const cases: {
      name: string;
      expectedLoss: { kind: string; name: string };
      build: (blocks: Y.XmlFragment) => void;
    }[] = [
      {
        name: "inlineMath",
        expectedLoss: { kind: "node", name: "inlineMath" },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const m = new Y.XmlElement("inlineMath");
          m.setAttribute("latex", "E=mc^2");
          p.insert(0, [new Y.XmlText("Value "), m, new Y.XmlText(" end")]);
          b.push([p]);
        },
      },
      {
        name: "calculatedFigure",
        expectedLoss: { kind: "node", name: CALCULATED_FIGURE_NODE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const cf = new Y.XmlElement(CALCULATED_FIGURE_NODE);
          cf.setAttribute("figure", {
            shown: "42",
            formula: "21*2",
            inputs: [],
          } as unknown as string);
          p.insert(0, [new Y.XmlText("Total "), cf]);
          b.push([p]);
        },
      },
      {
        name: "missingNumber",
        expectedLoss: { kind: "node", name: MISSING_NUMBER_NODE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const mn = new Y.XmlElement(MISSING_NUMBER_NODE);
          mn.setAttribute("detail", "missing");
          p.insert(0, [new Y.XmlText("Gap "), mn]);
          b.push([p]);
        },
      },
      {
        name: "citation",
        expectedLoss: { kind: "node", name: CITATION_NODE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const c = new Y.XmlElement(CITATION_NODE);
          c.setAttribute("documentId", "doc-1");
          c.setAttribute("documentName", "Report.pdf");
          c.setAttribute("quote", "tides peak");
          p.insert(0, [new Y.XmlText("Claim "), c, new Y.XmlText(".")]);
          b.push([p]);
        },
      },
      {
        name: "documentChip",
        expectedLoss: { kind: "node", name: DOCUMENT_CHIP_NODE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
          chip.setAttribute("documentId", "doc-1");
          chip.setAttribute("documentName", "Report.pdf");
          p.insert(0, [new Y.XmlText("See "), chip]);
          b.push([p]);
        },
      },
      {
        name: "inline picture (image)",
        expectedLoss: { kind: "node", name: IMAGE_NODE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const img = new Y.XmlElement(IMAGE_NODE);
          img.setAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
          img.setAttribute("alt", "pier");
          p.insert(0, [new Y.XmlText("Pic "), img]);
          b.push([p]);
        },
      },
      {
        name: "wordAtom",
        expectedLoss: { kind: "node", name: WORD_ATOM_NODE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const wa = new Y.XmlElement(WORD_ATOM_NODE);
          wa.setAttribute("kind", "field");
          wa.setAttribute("label", "PAGE");
          p.insert(0, [new Y.XmlText("Field "), wa]);
          b.push([p]);
        },
      },
      {
        name: "footnote",
        expectedLoss: { kind: "node", name: FOOTNOTE_NODE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const fn = new Y.XmlElement(FOOTNOTE_NODE);
          fn.setAttribute(BLOCK_ID_ATTRIBUTE, "fn-1");
          fn.insert(0, [new Y.XmlText("Footnote text")]);
          p.insert(0, [new Y.XmlText("Line"), fn]);
          b.push([p]);
        },
      },
      {
        name: "pageBreak",
        expectedLoss: { kind: "node", name: PAGE_BREAK_NODE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          p.insert(0, [new Y.XmlText("Before "), new Y.XmlElement(PAGE_BREAK_NODE)]);
          b.push([p]);
        },
      },
      {
        name: "link with custom label text",
        expectedLoss: { kind: "mark", name: "link" },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const t = new Y.XmlText();
          t.insert(0, "See harbour report", { link: { href: "https://example.com/report" } });
          p.insert(0, [t]);
          b.push([p]);
        },
      },
      {
        name: "comment mark",
        expectedLoss: { kind: "mark", name: COMMENT_MARK },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const t = new Y.XmlText();
          t.insert(0, "Commented text", { [COMMENT_MARK]: { id: "c-1" } });
          p.insert(0, [t]);
          b.push([p]);
        },
      },
      {
        name: "rewritten paragraph (del+ins)",
        expectedLoss: { kind: "mark", name: PROPOSAL_DELETE_MARK },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const t = new Y.XmlText();
          const ref = { id: "p-1", request: "r-1", target: targetHash("OLD") };
          t.insert(0, "OLD", { [PROPOSAL_DELETE_MARK]: ref });
          t.insert(3, "NEW", { [PROPOSAL_INSERT_MARK]: ref, [GENERATED_MARK]: {} });
          p.insert(0, [t]);
          b.push([p]);
        },
      },
      {
        name: "Word tracked words-changed",
        expectedLoss: { kind: "mark", name: PROPOSAL_DELETE_MARK },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const t = new Y.XmlText();
          const ref = {
            id: `${WORD_CHANGE_ID}1`,
            request: `${WORD_CHANGE_ID}1`,
            target: targetHash("old"),
          };
          t.insert(0, "Keep ");
          t.insert(5, "old", { [PROPOSAL_DELETE_MARK]: ref });
          t.insert(8, "new", { [PROPOSAL_INSERT_MARK]: ref });
          p.insert(0, [t]);
          b.push([p]);
        },
      },
      {
        name: "added block (proposal attr insert)",
        expectedLoss: { kind: "attribute", name: PROPOSAL_ATTRIBUTE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          p.setAttribute(PROPOSAL_ATTRIBUTE, {
            id: "p-ins",
            request: "r-ins",
            kind: "insert",
          } as unknown as string);
          p.insert(0, [new Y.XmlText("Added block.")]);
          b.push([p]);
        },
      },
      {
        name: "removed block (proposal attr delete)",
        expectedLoss: { kind: "attribute", name: PROPOSAL_ATTRIBUTE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          p.setAttribute(PROPOSAL_ATTRIBUTE, {
            id: "p-del",
            request: "r-del",
            kind: "delete",
          } as unknown as string);
          p.insert(0, [new Y.XmlText("Removed block.")]);
          b.push([p]);
        },
      },
      {
        name: "tracked hardBreak (proposal attr on break)",
        expectedLoss: { kind: "attribute", name: PROPOSAL_ATTRIBUTE },
        build: (b) => {
          const p = new Y.XmlElement("paragraph");
          const br = new Y.XmlElement("hardBreak");
          br.setAttribute(PROPOSAL_ATTRIBUTE, {
            id: `${WORD_CHANGE_ID}br`,
            request: `${WORD_CHANGE_ID}br`,
            kind: "insert",
          } as unknown as string);
          p.insert(0, [new Y.XmlText("Line 1"), br, new Y.XmlText("Line 2")]);
          b.push([p]);
        },
      },
    ];

    for (const c of cases) {
      // 1. Direct schema loss + Mod-Alt-c + can() dry run
      {
        useNotices.setState({ errors: [], confirmation: null });
        const { editor } = makeEditor(c.build);
        const codeType = codeTypeOf(editor);
        const beforeJson = editor.getJSON();
        const losses = blockLossesAs(editor.state.doc.child(0), codeType);
        expect(losses, c.name).toContainEqual(c.expectedLoss);
        expect(editor.can().setCodeBlock(), c.name).toBe(false);
        expect(editor.can().toggleCodeBlock(), c.name).toBe(false);
        expect(useNotices.getState().errors, `${c.name} dry run`).toEqual([]);

        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)),
        );
        runCodeShortcut(editor);
        expect(editor.getJSON(), `${c.name} after Mod-Alt-c`).toEqual(beforeJson);
        expect(
          useNotices.getState().errors.map((e) => e.wording?.key),
          `${c.name} notice`,
        ).toEqual(["editor.codeBlock.textOnly"]);
        editor.destroy();
      }

      // 2. Slash /code removes "/code", leaves Block unchanged, shows one short notice
      {
        useNotices.setState({ errors: [], confirmation: null });
        const { editor } = makeEditor(c.build);
        const beforeJson = editor.getJSON();
        runCodeSlash(editor);
        expect(editor.state.doc.child(0).type.name, `${c.name} after /code`).toBe("paragraph");
        expect(editor.state.doc.child(0).textContent, `${c.name} /code removed`).not.toContain(
          "/code",
        );
        expect(editor.getJSON(), `${c.name} content intact after /code`).toEqual(beforeJson);
        expect(
          useNotices.getState().errors.map((e) => e.wording?.key),
          `${c.name} /code notice`,
        ).toEqual(["editor.codeBlock.textOnly"]);
        editor.destroy();
      }

      // 3. Typing ``` or ~~~ leaves characters as typed text with NO notice
      for (const fence of ["``` ", "~~~ "] as const) {
        useNotices.setState({ errors: [], confirmation: null });
        const { editor } = makeEditor(c.build);
        const applied = runCodeInputRule(editor, fence);
        expect(applied, `${c.name} ${fence}`).toBe(false);
        expect(editor.state.doc.child(0).type.name, `${c.name} ${fence} stayed paragraph`).toBe(
          "paragraph",
        );
        expect(editor.state.doc.child(0).textContent, `${c.name} ${fence} text kept`).toContain(
          fence,
        );
        expect(useNotices.getState().errors, `${c.name} ${fence} stays quiet`).toEqual([]);
        editor.destroy();
      }
    }
  });

  // protects=multi-block selection turns none of its Blocks into Code when any one Block has a loss, and container Proposal attributes are also respected; fails_when=plain sibling turns into Code while guarded sibling stays or container Proposal is ignored
  it("refuses the whole multi-block selection if any Block has a loss, and catches ancestor Proposals", () => {
    // Multi-block: plain paragraph + paragraph with Citation
    {
      useNotices.setState({ errors: [], confirmation: null });
      const { editor } = makeEditor((blocks) => {
        const p1 = new Y.XmlElement("paragraph");
        p1.insert(0, [new Y.XmlText("Plain first.")]);
        const p2 = new Y.XmlElement("paragraph");
        const c = new Y.XmlElement(CITATION_NODE);
        c.setAttribute("documentId", "doc-1");
        c.setAttribute("documentName", "Report.pdf");
        c.setAttribute("quote", "tides");
        p2.insert(0, [new Y.XmlText("Cited second "), c]);
        blocks.push([p1, p2]);
      });
      const beforeJson = editor.getJSON();
      editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
      expect(
        rangeLossesAs(editor.state.doc, 1, editor.state.doc.content.size - 1, codeTypeOf(editor)),
      ).toContainEqual({ kind: "node", name: CITATION_NODE });

      runCodeShortcut(editor);
      expect(editor.getJSON()).toEqual(beforeJson);
      expect(editor.state.doc.child(0).type.name).toBe("paragraph");
      expect(editor.state.doc.child(1).type.name).toBe("paragraph");
      expect(useNotices.getState().errors.map((e) => e.wording?.key)).toEqual([
        "editor.codeBlock.textOnly",
      ]);
      editor.destroy();
    }

    // Ancestor Proposal attribute on blockquote enclosing a plain paragraph
    {
      useNotices.setState({ errors: [], confirmation: null });
      const { editor } = makeEditor((blocks) => {
        const bq = new Y.XmlElement("blockquote");
        bq.setAttribute(PROPOSAL_ATTRIBUTE, {
          id: "p-bq",
          request: "r-bq",
          kind: "insert",
        } as unknown as string);
        const p = new Y.XmlElement("paragraph");
        p.insert(0, [new Y.XmlText("Inside proposed quote.")]);
        bq.insert(0, [p]);
        blocks.push([bq]);
      });
      const beforeJson = editor.getJSON();
      editor.commands.setTextSelection(2);
      expect(rangeLossesAs(editor.state.doc, 2, 2, codeTypeOf(editor))).toContainEqual({
        kind: "attribute",
        name: PROPOSAL_ATTRIBUTE,
      });
      runCodeShortcut(editor);
      expect(editor.getJSON()).toEqual(beforeJson);
      expect(useNotices.getState().errors.map((e) => e.wording?.key)).toEqual([
        "editor.codeBlock.textOnly",
      ]);
      editor.destroy();
    }
  });

  // protects=linkMatchesText ignores case only in scheme/host (and after @ in mailto) and ignores a closing slash only when there is no path; fails_when=path case or path trailing slash or mailto local-part case is silently discarded
  it("allows bare-address links only when path case, path trailing slash, and mailto local-part match", () => {
    const checkLink = (shown: string, href: string) => {
      const { editor } = makeEditor((blocks) => {
        const p = new Y.XmlElement("paragraph");
        const t = new Y.XmlText();
        t.insert(0, shown, { link: { href } });
        p.insert(0, [t]);
        blocks.push([p]);
      });
      const losses = blockLossesAs(editor.state.doc.child(0), codeTypeOf(editor));
      editor.destroy();
      return losses;
    };

    // Allowed: scheme/host case, root trailing slash without path, mailto domain case.
    for (const [shown, href] of [
      ["https://example.com", "https://example.com"],
      ["HTTPS://EXAMPLE.COM", "https://example.com"],
      ["example.com", "https://example.com/"],
      ["example.com/", "https://example.com"],
      ["EXAMPLE.COM/Path/A", "https://example.com/Path/A"],
      ["https://Example.COM/a/", "https://example.com/a/"],
      ["Alice@EXAMPLE.COM", "mailto:Alice@example.com"],
      ["MAILTO:Alice@EXAMPLE.COM", "mailto:Alice@example.com"],
    ] as const) {
      expect(checkLink(shown, href), `allow ${shown} -> ${href}`).toEqual([]);
    }

    // Disallowed (both ways): path case differs, path trailing slash differs, mailto local-part case differs.
    for (const [shown, href] of [
      ["example.com/a", "https://example.com/A"],
      ["example.com/A", "https://example.com/a"],
      ["https://example.com/a", "https://example.com/A"],
      ["https://example.com/A", "https://example.com/a"],
      ["example.com/a", "https://example.com/a/"],
      ["example.com/a/", "https://example.com/a"],
      ["https://example.com/a", "https://example.com/a/"],
      ["https://example.com/a/", "https://example.com/a"],
      ["alice@example.com", "mailto:Alice@example.com"],
      ["Alice@example.com", "mailto:alice@example.com"],
      ["mailto:alice@example.com", "mailto:Alice@example.com"],
      ["mailto:Alice@example.com", "mailto:alice@example.com"],
    ] as const) {
      expect(checkLink(shown, href), `refuse ${shown} -> ${href}`).toEqual([
        { kind: "mark", name: "link" },
      ]);
    }
    // Typing ``` or /code with the inclusive link mark extending onto the command still converts an address-only link.
    {
      const url = "https://example.com/report";
      const { editor: slashEd } = makeEditor((blocks) => {
        const p = new Y.XmlElement("paragraph");
        const t = new Y.XmlText();
        t.insert(0, `/code${url}`, { link: { href: url } });
        p.insert(0, [t]);
        blocks.push([p]);
      });
      const item = noteSlashItems.find((i) => i.id === "code");
      item?.run(slashEd, { from: 1, to: 6 });
      expect(slashEd.state.doc.child(0).type.name).toBe("codeBlock");
      expect(slashEd.state.doc.child(0).textContent).toBe(url);
      expect(useNotices.getState().errors).toEqual([]);
      slashEd.destroy();

      const { editor: fenceEd } = makeEditor((blocks) => {
        const p = new Y.XmlElement("paragraph");
        const t = new Y.XmlText();
        t.insert(0, url, { link: { href: url } });
        p.insert(0, [t]);
        blocks.push([p]);
      });
      expect(runCodeInputRule(fenceEd, "``` ")).toBe(true);
      expect(fenceEd.state.doc.child(0).type.name).toBe("codeBlock");
      expect(fenceEd.state.doc.child(0).textContent).toBe(url);
      expect(useNotices.getState().errors).toEqual([]);
      fenceEd.destroy();
    }
  });
});
