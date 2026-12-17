/**
 * "Rewrites most of your text" is true of a card (#4392): it shows only on one that itself takes out
 * more than half of the User's own words in the paragraphs it touches, a Block taken out whole
 * counted in full, measured as the core measures a request (letters and Han characters).
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type NamedChange, namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, PROPOSAL_DELETE_MARK } from "../../src/core/api";
import { takesOutMost } from "../../src/renderer/src/editor/cardTakesOut";
import { groupChangeCardsIn } from "../../src/renderer/src/editor/changeCardDecorations";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { optionsWith } from "../helpers/agentChanges";
import { boundEditorTo } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);

/**
 * Whether the card of `change` to the User's `paragraphs` takes out most of their words: a change
 * `propose_changes` writes, or one `write` marks in the Note itself.
 */
function takesOutMostOf(
  paragraphs: readonly string[],
  change: NamedChange | ((blocks: Y.XmlFragment) => void),
): boolean {
  const core = new Y.Doc();
  const blocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  core.transact(() =>
    blocks.insert(
      0,
      paragraphs.map((words, at) => {
        const line = new Y.XmlElement("paragraph");
        line.setAttribute(BLOCK_ID_ATTRIBUTE, `mine-${at}`);
        const text = new Y.XmlText();
        text.insert(0, words);
        line.insert(0, [text]);
        return line;
      }),
    ),
  );
  if (typeof change === "function") core.transact(() => change(blocks));
  else {
    const named = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    let ids = 0;
    core.transact(() =>
      proposeNamed(
        blocks,
        named,
        [change],
        optionsWith(() => `ai-${++ids}`),
      ),
    );
  }
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(core));
  const editor = boundEditorTo(doc, [ProposalReview], true);
  const cards = groupChangeCardsIn(editor.state);
  expect(cards).toHaveLength(1);
  const [card] = cards;
  if (!card) throw new Error("No change is waiting.");
  const most = takesOutMost(editor.state.doc, card);
  editor.destroy();
  return most;
}

const CASES = {
  en: {
    five: "Tides rise twice each day.",
    oneOfFive: "Tides rise thrice each day.",
    threeOfFive: "Tides rise slowly at noon.",
    ebb: "Ebb. Tides rise twice each day.",
    ebbOnly: "Ebb.",
    anew: "Ferries leave the harbour at noon.",
    long: "Tides rise twice each day. The moon pulls the sea toward it as the earth turns beneath. Yes.",
    shortOut:
      "Tides rise twice each day. The moon pulls the sea toward it as the earth turns beneath.",
    other:
      "The harbour master writes the times of every tide on the board by the gate each morning.",
  },
  "zh-CN": {
    five: "潮水一天涨两次。",
    oneOfFive: "潮水一天涨三次。",
    threeOfFive: "潮水早上退去。",
    ebb: "退。潮水一天涨两次。",
    ebbOnly: "退。",
    anew: "渡轮中午离港。",
    long: "潮水一天涨两次。月亮拉着海水，地球在下面转动，所以潮水总是来来去去。好。",
    shortOut: "潮水一天涨两次。月亮拉着海水，地球在下面转动，所以潮水总是来来去去。",
    other: "港务长每天早上把每一次潮水的时间写在门边的板子上，大家都去看。",
  },
} as const;

describe.each(Object.entries(CASES))("in %s", (_language, words) => {
  it("doesn't say so of a card that replaces one word of five", () => {
    expect(
      takesOutMostOf([words.five, words.other], { kind: "rewrite", at: 0, text: words.oneOfFive }),
    ).toBe(false);
  });

  it("says so of a card that replaces three words of five, whatever the rest of the Note holds", () => {
    expect(
      takesOutMostOf([words.five, words.other], {
        kind: "rewrite",
        at: 0,
        text: words.threeOfFive,
      }),
    ).toBe(true);
  });

  it("says so of a card that takes most of a paragraph out, writing nothing in its place", () => {
    expect(
      takesOutMostOf([words.ebb, words.other], (blocks) => {
        const text = (blocks.get(0) as Y.XmlElement).get(0) as Y.XmlText;
        text.format(words.ebbOnly.length, text.length - words.ebbOnly.length, {
          [PROPOSAL_DELETE_MARK]: { id: "cut", request: "cut-request" },
        });
      }),
    ).toBe(true);
  });

  it("says so of a card that replaces a whole paragraph", () => {
    expect(
      takesOutMostOf([words.five, words.other], { kind: "rewrite", at: 0, text: words.anew }),
    ).toBe(true);
  });

  it("says so of a card that takes a whole paragraph out", () => {
    expect(takesOutMostOf([words.five, words.other], { kind: "remove", at: 0 })).toBe(true);
  });

  it("doesn't say so of a card that takes one short sentence out of a long paragraph", () => {
    expect(
      takesOutMostOf([words.long, words.other], { kind: "rewrite", at: 0, text: words.shortOut }),
    ).toBe(false);
  });

  it("doesn't say so of a card that only adds a paragraph", () => {
    expect(
      takesOutMostOf([words.five, words.other], { kind: "add", after: 0, text: words.anew }),
    ).toBe(false);
  });
});
