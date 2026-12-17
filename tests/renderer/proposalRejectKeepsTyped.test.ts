/**
 * No Reject removes words the User typed (#4392): Reject on the card, Reject all, or Reject of one
 * of two changes, of a whole Block the AI adds (a paragraph, a heading, a bulleted or numbered
 * list, a table), in real bound editors in two windows. The User's words stay where the Block was,
 * the AI's go; Undo brings the Block back waiting, Redo rejects it again.
 */
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, GENERATED_MARK, MIND_CONTENT_FIELD } from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { pendingProposals } from "../../src/shared/proposals";
import { boundEditorTo, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

const FROM_HUB = Symbol("hub");
const AI = { [GENERATED_MARK]: {} };
const CHANGE = { id: "change-ai", request: "req-ai" };
const OTHER = { id: "change-other", request: "req-other" };

const LANGUAGES = {
  en: {
    words: ["alpha bravo.", "charlie delta."],
    ai: /al|ph|ha|br|vo|ch|ar|li|de|lt|ta/,
    typed: "XYZ",
    composed: ["n", "ni", "你"],
  },
  "zh-CN": {
    words: ["甲乙丙丁。", "戊己庚辛。"],
    ai: /[甲乙丙丁戊己庚辛]/,
    typed: "我的",
    composed: ["w", "wo", "我"],
  },
} as const;
type Language = keyof typeof LANGUAGES;

function line(text: string, marks: Record<string, unknown> = {}, name = "paragraph") {
  const block = new Y.XmlElement(name);
  if (name === "heading") block.setAttribute("level", "2");
  block.setAttribute(BLOCK_ID_ATTRIBUTE, globalThis.crypto.randomUUID());
  const words = new Y.XmlText();
  words.insert(0, text, marks);
  block.insert(0, [words]);
  return block;
}

function wrap(name: string, children: Y.XmlElement[]): Y.XmlElement {
  const element = new Y.XmlElement(name);
  element.insert(0, children);
  return element;
}

const list = (name: string) => (words: readonly string[]) =>
  wrap(
    name,
    words.map((each) => wrap("listItem", [line(each, AI)])),
  );

const SHAPES = {
  paragraph: (words: readonly string[]) => line(words.join(" "), AI),
  heading: (words: readonly string[]) => line(words.join(" "), AI, "heading"),
  "bulleted list": list("bulletList"),
  "numbered list": list("orderedList"),
  table: (words: readonly string[]) =>
    wrap(
      "table",
      words.map((each) =>
        wrap("tableRow", [
          wrap("tableCell", [line(each, AI)]),
          wrap("tableCell", [line(each, AI)]),
        ]),
      ),
    ),
};
type Shape = keyof typeof SHAPES;

/** "Mine.", the AI's Block of `shape` waiting after it, and with `second` another AI line waiting. */
function note(shape: Shape, language: Language, second: boolean) {
  const core = new Y.Doc();
  const blocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  const added = SHAPES[shape](LANGUAGES[language].words);
  setProposal(added, blockProposal(CHANGE, "insert", ""));
  const rest: Y.XmlElement[] = [];
  if (second) {
    const later = line("Later.", AI);
    setProposal(later, blockProposal(OTHER, "insert", ""));
    rest.push(later);
  }
  core.transact(() => blocks.insert(0, [line("Mine."), added, ...rest]));
  const docs = [new Y.Doc(), new Y.Doc()];
  const all = [core, ...docs];
  for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), FROM_HUB);
  for (const doc of all) {
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_HUB) return;
      for (const other of all) if (other !== doc) Y.applyUpdate(other, update, FROM_HUB);
    });
  }
  const [mine, other] = docs.map((doc) => boundEditorTo(doc, [ProposalReview], true)) as [
    Editor,
    Editor,
  ];
  return { blocks, mine, other };
}

/** The Note as the User reads it: a line per text block, indented by its depth. */
function read(editor: Editor): string[] {
  const lines: string[] = [];
  const walk = (node: ProseMirrorNode, depth: number) => {
    if (node.isTextblock) {
      lines.push(`${"  ".repeat(depth)}${node.textContent}`);
      return;
    }
    node.forEach((child) => {
      walk(child, node.type.name === "doc" ? 0 : depth + 1);
    });
  };
  walk(editor.state.doc, 0);
  return lines;
}

const WHERE = { "at the start": 0, "in the middle": 2, "at the end": -1 } as const;
type Where = keyof typeof WHERE;

function caretIn(editor: Editor, words: string, where: Where): void {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isTextblock) return found < 0;
    const index = node.textContent.indexOf(words);
    const offset = WHERE[where] < 0 ? words.length : WHERE[where];
    if (index >= 0) found = pos + 1 + index + offset;
    return false;
  });
  if (found < 0) throw new Error(`"${words}" isn't in the Note.`);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)));
}

/** An input method's updates at the caret, each replacing the one before, then its end. */
async function compose(editor: Editor, updates: readonly string[]): Promise<string> {
  editor.view.someProp("handleDOMEvents", (handlers) => {
    handlers.compositionstart?.(editor.view, { type: "compositionstart" } as CompositionEvent);
  });
  let shown = "";
  for (const update of updates) {
    const to = editor.state.selection.from;
    editor.view.dispatch(
      editor.state.tr.insertText(update, to - shown.length, to).setMeta("composition", 1),
    );
    shown = update;
  }
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionend?.call(plugin, editor.view, {
      data: shown,
    } as CompositionEvent);
  }
  await Promise.resolve();
  await Promise.resolve();
  return shown;
}

const DECISIONS = ["Reject on the card", "Reject all", "Reject one of two changes"] as const;
type Decision = (typeof DECISIONS)[number];

function reject(editor: Editor, decision: Decision): void {
  resolveInEditor(editor, decision === "Reject all" ? "all" : new Set([CHANGE.id]), "reject");
}

const history = (editor: Editor) => yUndoPluginKey.getState(editor.state)?.undoManager;

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());

describe.each(Object.keys(LANGUAGES) as Language[])(
  "Reject keeps the User's words (%s)",
  (language) => {
    const { words } = LANGUAGES[language];
    describe.each(Object.keys(SHAPES) as Shape[])("in a %s the AI adds", (shape) => {
      describe.each(DECISIONS)("%s", (decision) => {
        it.each(
          (Object.keys(WHERE) as Where[]).flatMap((where) =>
            (["typed", "composed"] as const).map((how) => [how, where] as const),
          ),
        )("words %s %s stay, and Undo and Redo work", async (how, where) => {
          const second = decision === "Reject one of two changes";
          const { blocks, mine, other } = note(shape, language, second);
          caretIn(mine, words[0], where);
          const mineWords =
            how === "typed"
              ? (typeText(mine, LANGUAGES[language].typed), LANGUAGES[language].typed)
              : await compose(mine, LANGUAGES[language].composed);
          history(mine)?.stopCapturing();
          const before = read(mine);

          reject(mine, decision);
          const after = read(mine);
          const text = after.join("\n");
          expect(text.split(mineWords)).toHaveLength(2);
          expect(text).not.toMatch(LANGUAGES[language].ai);
          expect(after[0]).toBe("Mine.");
          if (shape === "paragraph" || shape === "heading") expect(after[1]).toBe(mineWords);
          expect(read(other)).toEqual(after);
          const waiting = pendingProposals(blocks).map((each) => each.id);
          expect(waiting).toEqual(decision === "Reject all" || !second ? [] : [OTHER.id]);

          history(mine)?.undo();
          expect(read(mine)).toEqual(before);
          expect(read(other)).toEqual(before);
          expect(pendingProposals(blocks).map((each) => each.id)).toContain(CHANGE.id);

          history(mine)?.redo();
          expect(read(mine)).toEqual(after);
          expect(read(other)).toEqual(after);
        });
      });
    });
  },
);
