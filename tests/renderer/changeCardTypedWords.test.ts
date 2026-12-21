/**
 * The card of a Block the AI adds speaks for the AI (#4392): once the User types in it, at its
 * start, in its middle or at its end, the card quotes and counts only the AI's words, and the Note
 * underlines only those, in a paragraph, a heading, a list and a table, in English and Chinese.
 * What Reject takes whole (an old change with no target and none of the AI's words left) still
 * speaks for every word in it, and a rewrite of the User's words reads as before.
 */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { groupChangeCardsIn } from "../../src/renderer/src/editor/changeCardDecorations";
import { describeChangeCard } from "../../src/renderer/src/editor/changeCards";
import { ProposalReview, pendingIn } from "../../src/renderer/src/editor/proposalReview";
import { uncitedSentences } from "../../src/renderer/src/editor/uncitedSentences";
import { translate } from "../../src/shared/i18n";
import { readProposalAttribute } from "../../src/shared/proposals";
import { optionsWith } from "../helpers/agentChanges";
import { boundEditorTo, typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);

const WORDS = {
  en: {
    mine: "Tides rise twice a day.",
    first: "Neap tides come at the first and third quarters of the moon.",
    second: "Spring tides follow the full moon.",
    heading: "Neap tides",
    typed: "My own note.",
    inserted: "very ",
    middle: "Neap ".length,
    rewrite: "Tides rise and fall twice a day.",
  },
  "zh-CN": {
    mine: "潮水一天涨两次。",
    first: "小潮出现在上弦月和下弦月的时候。",
    second: "大潮跟着满月来。",
    heading: "小潮",
    typed: "我自己的笔记。",
    inserted: "很",
    middle: "小".length,
    rewrite: "潮水一天涨落两次。",
  },
} as const;

type Words = (typeof WORDS)[Language];

const SHAPES = {
  paragraph: (words: Words) => `${words.first} ${words.second}`,
  heading: (words: Words) => `## ${words.heading}`,
  list: (words: Words) => `- ${words.first}\n- ${words.second}`,
  table: (words: Words) =>
    `| ${words.heading} | ${words.second} |\n|---|---|\n| ${words.first} | 1 |`,
};
type Shape = keyof typeof SHAPES;

/** The User's Note with the AI's `text` waiting after its line, as `propose_changes` writes it. */
function written(
  language: Language,
  text: (words: Words) => string,
  { rewrite = false, prepare = (_blocks: Y.XmlFragment) => {} } = {},
) {
  const words = WORDS[language];
  const core = new Y.Doc();
  const blocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  const line = new Y.XmlElement("paragraph");
  line.setAttribute(BLOCK_ID_ATTRIBUTE, "mine");
  const own = new Y.XmlText();
  own.insert(0, words.mine);
  line.insert(0, [own]);
  core.transact(() => blocks.insert(0, [line]));
  const named = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
  let ids = 0;
  const change = rewrite
    ? { kind: "rewrite" as const, at: 0, text: text(words) }
    : { kind: "add" as const, after: 0, text: text(words) };
  core.transact(() =>
    proposeNamed(
      blocks,
      named,
      [change],
      optionsWith(() => `ai-${++ids}`),
    ),
  );
  prepare(blocks);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(core));
  return { blocks, editor: boundEditorTo(doc, [ProposalReview], true) };
}

/** What the User reads on the card of the first change waiting, and its count of sentences. */
function card(editor: Editor, language: Language) {
  const [group] = groupChangeCardsIn(editor.state);
  if (!group) throw new Error("No change is waiting.");
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);
  return {
    says: describeChangeCard(group, t),
    uncited: group.proposals.flatMap((each) => uncitedSentences(editor.state.doc, each)).length,
  };
}

/** The first text block of the Block the AI adds, and where its text starts. */
function addedLine(editor: Editor): { from: number; text: string } {
  let found: { from: number; text: string } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found) return false;
    if (readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE] ?? null)?.kind !== "insert")
      return true;
    if (node.isTextblock) found = { from: pos + 1, text: node.textContent };
    node.descendants((child, at) => {
      if (!found && child.isTextblock) found = { from: pos + at + 2, text: child.textContent };
      return !found;
    });
    return false;
  });
  if (!found) throw new Error("The AI's Block isn't in the Note.");
  return found;
}

/** Types the User's words at the `where` of the Block the AI adds; returns them. */
function typeInAdded(editor: Editor, where: "start" | "middle" | "end", words: Words): string {
  const { from, text } = addedLine(editor);
  const offset = where === "start" ? 0 : where === "end" ? text.length : words.middle;
  const typed = { start: `${words.typed} `, middle: words.inserted, end: ` ${words.typed}` }[where];
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from + offset)),
  );
  typeText(editor, typed);
  return typed.trim();
}

/** The words the Note underlines as the change's in the Block the User typed in. */
const underlined = (editor: Editor): string[] =>
  [...editor.view.dom.querySelectorAll(".proposal-typed .generated-text")].map(
    (each) => each.textContent ?? "",
  );

describe.each<Language>(["en", "zh-CN"])("in %s", (language) => {
  const words = WORDS[language];

  describe.each<Shape>(["paragraph", "heading", "list", "table"])("a %s the AI adds", (shape) => {
    it.each(["start", "middle", "end"] as const)(
      "quotes and counts only the AI's words after the User types at its %s",
      (where) => {
        const { editor } = written(language, SHAPES[shape]);
        const before = card(editor, language);
        expect(editor.view.dom.querySelector(".proposal-typed")).toBeNull();
        const typed = typeInAdded(editor, where, words);
        expect(editor.state.doc.textContent).toContain(typed);
        expect(card(editor, language)).toEqual(before);
        expect(editor.view.dom.querySelector(".proposal-typed")).not.toBeNull();
        expect(underlined(editor).join("")).not.toContain(typed);
        expect(underlined(editor).join("").length).toBeGreaterThan(0);
      },
    );
  });

  it("counts the paragraph's own sentences as the card did before the User typed", () => {
    const { editor } = written(language, SHAPES.paragraph);
    expect(card(editor, language).uncited).toBe(2);
    typeInAdded(editor, "start", words);
    expect(card(editor, language).uncited).toBe(2);
  });

  it("quotes none of the User's words when only theirs are left in it", () => {
    const { editor } = written(language, (each) => each.first);
    typeInAdded(editor, "end", words);
    const { from, text } = addedLine(editor);
    const ai = text.indexOf(words.first);
    editor.view.dispatch(editor.state.tr.delete(from + ai, from + ai + words.first.length));
    expect(addedLine(editor).text.trim()).toBe(words.typed);
    expect(card(editor, language)).toEqual({
      says: translate(language, "proposal.card.addBlock"),
      uncited: 0,
    });
    expect(underlined(editor)).toEqual([]);
  });

  it("quotes only the AI's words of a list it writes over the User's line, whose Reject keeps theirs", () => {
    const { editor } = written(language, SHAPES.list, { rewrite: true });
    const before = card(editor, language);
    typeInAdded(editor, "start", words);
    expect(card(editor, language)).toEqual(before);
    expect(editor.view.dom.querySelector(".proposal-typed")).not.toBeNull();
  });

  it("reads a rewrite of the User's words as before: what they type in it was never the AI's", () => {
    const { editor } = written(language, (each) => each.rewrite, { rewrite: true });
    const before = card(editor, language);
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      const adds = node.marks.some((mark) => mark.type.name === PROPOSAL_INSERT_MARK);
      if (at < 0 && node.isText && adds) at = pos + 1;
      return at < 0;
    });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
    typeText(editor, words.inserted);
    expect(editor.state.doc.textContent).toContain(words.inserted);
    expect(card(editor, language)).toEqual(before);
    expect(editor.view.dom.querySelector(".proposal-typed")).toBeNull();
  });

  describe("an old change with no target", () => {
    /** The AI's line waiting, its proposal saved before changes recorded a target. */
    const untargeted = () =>
      written(language, (each) => each.first, {
        prepare: (blocks) => {
          const added = blocks.toArray()[1];
          if (!(added instanceof Y.XmlElement)) throw new Error("The AI's line isn't there.");
          const saved = readProposalAttribute(added.getAttribute(PROPOSAL_ATTRIBUTE));
          if (!saved) throw new Error("The AI's line waits for nothing.");
          const { target: _target, ...proposal } = saved;
          (added as unknown as Y.XmlElement<Record<string, object>>).setAttribute(
            PROPOSAL_ATTRIBUTE,
            proposal,
          );
        },
      });

    it("quotes only the AI's words while it holds some", () => {
      const { editor } = untargeted();
      const before = card(editor, language);
      typeInAdded(editor, "start", words);
      expect(card(editor, language)).toEqual(before);
    });

    it("quotes the User's words once none of the AI's are left, as Reject takes it whole", () => {
      const { editor } = untargeted();
      typeInAdded(editor, "end", words);
      const { from, text } = addedLine(editor);
      const ai = text.indexOf(words.first);
      editor.view.dispatch(editor.state.tr.delete(from + ai, from + ai + words.first.length));
      expect(card(editor, language).says).toContain(words.typed);
      expect(editor.view.dom.querySelector(".proposal-typed")).toBeNull();
    });
  });
});

it("reads the AI's words by the mark the editor keeps off what the User types", () => {
  const { editor } = written("en", SHAPES.paragraph);
  typeInAdded(editor, "middle", WORDS.en);
  const marked: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.marks.some((mark) => mark.type.name === GENERATED_MARK)) {
      marked.push(node.text ?? "");
    }
  });
  expect(marked.join("")).not.toContain(WORDS.en.typed);
  expect(pendingIn(editor.state)).toHaveLength(1);
});
