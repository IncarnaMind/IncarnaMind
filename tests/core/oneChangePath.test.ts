/**
 * One path for a model's change to a Note (#2796). Every feature that writes one (Edit with AI,
 * Regenerate a change, the assistant's edit_mind and add_to_mind, an outside agent, Compare
 * Documents and Regenerate an edited Answer) writes the same change the same way: each of its
 * Proposals records the text it changes, so the User's edit puts it out of date; one record says
 * where it came from, on the core's clock; a Checkpoint is saved only when it applies at once; and
 * a part refused refuses the whole change, with its reason.
 */
import { getSchema } from "@tiptap/core";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../src/core";
import {
  ChangeRefused,
  type NamedChange,
  namedNote,
  type ProposeOptions,
  proposeNamed,
} from "../../src/core/agents/proposals";
import { createElement } from "../../src/core/answers/blocks";
import { docOf, forkChanges, usersBlocks } from "../../src/core/proposals/merge";
import {
  blockProposal,
  proposeRewrite,
  readSelection,
  setProposal,
} from "../../src/core/proposals/write";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { translate } from "../../src/shared/i18n";
import {
  pendingProposals,
  proposalRequestOf,
  recordProposalRequest,
} from "../../src/shared/proposals";
import { setUpWithDocuments } from "../helpers/citations";
import { wholeParagraph } from "../helpers/editing";
import type { MindClient } from "../helpers/mindClient";
import { heading, note, readMind, writeMind } from "../helpers/minds";
import { type ModelCall, type ScriptedReply, scriptedModel } from "../helpers/models";

const CLOCK = "2026-11-08T09:00:00.000Z";
const AGENT_CLOCK = "2026-11-08T10:30:00.000Z";

const TIDES = {
  name: "Tides.md",
  contents: "# Tides\n\nSpring tides happen at new moon and at full moon.",
};

const WORDS = {
  en: {
    before: "The quarter was very good, and sales were really strong.",
    after: "The quarter was good, and sales were strong.",
    gone: "very",
    added: "The supplier is two weeks late.",
    typed: "Write <removed>draft</removed> in the subject line until the memo is final.",
    dropsTag: "Write draft in the subject line until the memo is final.",
    keepsTag: "Write \\<removed>draft\\</removed> in the subject line until it is final.",
    most: "Sales were strong.",
    phrase: "very good",
    better: "excellent",
    noTable: "| Tide | When |\n| Spring | At new moon |",
  },
  "zh-CN": {
    before: "本季度业绩非常好，销售也真的很强。",
    after: "本季度业绩好，销售也很强。",
    gone: "非常",
    added: "供应商晚了两周。",
    typed: "备忘录定稿前，主题行里写<removed>草稿</removed>。",
    dropsTag: "备忘录定稿前，主题行里写草稿。",
    keepsTag: "备忘录定稿前，主题行里写\\<removed>草稿\\</removed>两字。",
    most: "好。",
    phrase: "非常好",
    better: "出色",
    noTable: "| 潮汐 | 时间 |\n| 大潮 | 新月 |",
  },
} as const;
type Language = keyof typeof WORDS;
const LANGUAGES: Language[] = ["en", "zh-CN"];

/** The passage an Edit with AI request asks to rewrite; null for any other request. */
const passageOf = (call: ModelCall) =>
  /<passage>\n([\s\S]*?)\n<\/passage>/.exec(call.prompt)?.[1] ?? null;

/**
 * A model that rewrites each passage with `rewrite`, answers a Question with `answer`, and in the
 * assistant makes `tool`'s call once before it replies.
 */
function modelOf({
  rewrite = () => "",
  answer = () => "Done.",
  tool = null,
}: {
  rewrite?: (passage: string) => string;
  answer?: () => string;
  tool?: { tool: string; input: Record<string, unknown> } | null;
}): MockLanguageModelV4 {
  return scriptedModel((call: ModelCall): ScriptedReply => {
    const passage = passageOf(call);
    if (passage !== null) return { text: rewrite(passage) };
    if (tool && call.tools.includes(tool.tool) && call.results.length === 0) {
      return { calls: [tool] };
    }
    return { text: answer() };
  });
}

/** A Note "Tides" on the core's standing clock, with a heading and `paragraphs`. */
async function noteOf(
  model: MockLanguageModelV4,
  paragraphs: readonly string[],
  files: readonly (typeof TIDES)[] = [],
) {
  const set = await setUpWithDocuments(model, files, { now: () => new Date(CLOCK) });
  writeMind(set.client, [heading(2, "Summary"), ...paragraphs.map((text) => note(text))]);
  await set.client.settled();
  return set;
}

const idOf = (client: MindClient, index: number) => String(readMind(client).child(index).attrs.id);

/** What the agent writes with, as the MCP Tool gives it (../../src/core/agents/access.ts). */
const agentOptions = (request: string): ProposeOptions => {
  let ids = 0;
  return {
    request,
    made: {
      source: "outside-agent",
      agent: "Codex",
      pairingId: "pairing-1",
      createdAt: AGENT_CLOCK,
    },
    cited: () => null,
    notFound: "[quote not found]",
    newId: () => `${request}-${++ids}`,
  };
};

/** A standalone Note with one paragraph of the User's, as the outside agent's writer gets it. */
function standalone(text: string) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const schema = getSchema(noteExtensions());
  prosemirrorToYXmlFragment(
    schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text }] }],
    }),
    blocks,
  );
  return { doc, blocks };
}

describe("An outside agent is told why its whole change was refused", () => {
  const SAID = {
    en: "The text for ¶1 leaves out a <removed> tag the User typed there, which would take their words out, so nothing was written. Keep each tag as the paragraph has it.",
    "zh-CN":
      "¶1 的文字漏掉了用户在这一段输入的 <removed> 标记，会删掉用户的文字，因此没有写入任何修改。请按原样保留每个标记。",
  };

  test.each(LANGUAGES)(
    "dropping the User's typed tag proposes nothing, and says so (%s)",
    (language) => {
      const words = WORDS[language];
      const propose = (rewrite: string) => {
        const note = standalone(words.typed);
        const named = namedNote(note.blocks, { citation: () => null, waiting: "", busy: "" });
        const changes: NamedChange[] = [
          { kind: "rewrite", at: 0, text: rewrite },
          { kind: "add", after: 0, text: words.added },
        ];
        return {
          note,
          run: () =>
            note.doc.transact(() => proposeNamed(note.blocks, named, changes, agentOptions("tag"))),
        };
      };

      const kept = propose(words.keepsTag);
      expect(kept.run()).toMatchObject({ waiting: 2 });

      const dropped = propose(words.dropsTag);
      let refused: unknown = null;
      try {
        dropped.run();
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(ChangeRefused);
      const { key, paragraph } = refused as ChangeRefused;
      expect(translate(language, key, { name: paragraph })).toBe(SAID[language]);
      expect(pendingProposals(dropped.note.blocks)).toEqual([]);
      expect(proposalRequestOf(dropped.note.doc, "tag")).toBeNull();
    },
  );
});

describe("Merged, a change may add Proposals and nothing else", () => {
  /** A Note of the User's paragraph, an empty line and a heading the assistant wrote, and a copy's change to it. */
  function merged(language: Language, change: (blocks: Y.XmlFragment) => void, typed?: string) {
    const words = WORDS[language];
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    blocks.insert(0, [
      new Y.XmlElement("paragraph"),
      new Y.XmlElement("paragraph"),
      new Y.XmlElement("heading"),
    ]);
    const paragraph = blocks.get(0) as Y.XmlElement;
    paragraph.insert(0, [new Y.XmlText()]);
    (paragraph.get(0) as Y.XmlText).insert(0, words.before);
    const title = blocks.get(2) as Y.XmlElement;
    title.insert(0, [new Y.XmlText()]);
    (title.get(0) as Y.XmlText).insert(0, "Summary", { [GENERATED_MARK]: {} });
    const base = Y.encodeStateAsUpdate(doc);

    const fork = new Y.Doc();
    Y.applyUpdate(fork, base);
    change(fork.getXmlFragment(MIND_CONTENT_FIELD));
    // Meanwhile the User may type in the empty line.
    if (typed) {
      const line = blocks.get(1) as Y.XmlElement;
      line.insert(0, [new Y.XmlText()]);
      (line.get(0) as Y.XmlText).insert(0, typed);
    }
    return forkChanges(base, fork, Y.encodeStateAsUpdate(doc));
  }

  const textOf = (blocks: Y.XmlFragment) => (blocks.get(0) as Y.XmlElement).get(0) as Y.XmlText;

  test.each(LANGUAGES)(
    "Proposals merge; taking the User's words outright doesn't (%s)",
    (language) => {
      const { before, gone } = WORDS[language];
      const at = before.indexOf(gone);
      const ref = { id: "p-1", request: "r-1", target: "t" };
      expect(
        merged(language, (blocks) =>
          textOf(blocks).insert(at, "x", { [PROPOSAL_INSERT_MARK]: ref, [GENERATED_MARK]: {} }),
        ),
      ).not.toBeNull();
      expect(merged(language, (blocks) => textOf(blocks).delete(at, gone.length))).toBeNull();
    },
  );

  test.each(LANGUAGES)(
    "an empty line holds none of the User's words; text the AI wrote, accepted, is theirs (%s)",
    (language) => {
      expect(merged(language, (blocks) => blocks.delete(1, 1))).not.toBeNull();
      expect(merged(language, (blocks) => blocks.delete(2, 1))).toBeNull();
      // Typed in since, the line is theirs.
      expect(merged(language, (blocks) => blocks.delete(1, 1), WORDS[language].added)).toBeNull();
    },
  );

  const ACCEPTED = {
    en: {
      own: "Sales rose.",
      ai: " The board approved the budget in March.",
      cut: " in March",
      reply: "Sales rose\nsharply.",
    },
    "zh-CN": {
      own: "销售上升。",
      ai: "董事会在三月批准了预算。",
      cut: "在三月",
      reply: "销售上升\n很快。",
    },
  } as const;

  /**
   * Edit with AI over the User's sentence, before an AI sentence they accepted, whose reply breaks
   * the line; meanwhile, perhaps, the User cuts words from the AI sentence.
   */
  function rewriteBeside(language: Language, cuts: boolean) {
    const { own, ai, cut, reply } = ACCEPTED[language];
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    blocks.insert(0, [new Y.XmlElement("paragraph")]);
    const paragraph = blocks.get(0) as Y.XmlElement;
    paragraph.setAttribute("id", "p1");
    paragraph.insert(0, [new Y.XmlText()]);
    const text = paragraph.get(0) as Y.XmlText;
    text.insert(0, own);
    text.insert(own.length, ai, { [GENERATED_MARK]: {} });
    const base = Y.encodeStateAsUpdate(doc);

    const fork = new Y.Doc();
    Y.applyUpdate(fork, base);
    const copy = fork.getXmlFragment(MIND_CONTENT_FIELD);
    const read = readSelection(
      copy,
      { blockId: "p1", offset: 0 },
      { blockId: "p1", offset: own.length },
    );
    if (!read.ok) throw new Error(`The sentence can't be read: ${read.reason}`);
    let ids = 0;
    fork.transact(() => proposeRewrite(read.selection, reply, "r-1", () => `p-${++ids}`));
    if (cuts) text.delete((own + ai).indexOf(cut), cut.length);
    return forkChanges(base, fork, Y.encodeStateAsUpdate(doc));
  }

  test.each(LANGUAGES)(
    "a rewrite beside AI text the User accepted merges, but not over words they cut from it since (%s)",
    (language) => {
      expect(rewriteBeside(language, false)).not.toBeNull();
      expect(rewriteBeside(language, true)).toBeNull();
    },
  );
});

describe("Regenerate makes a change again as it was asked", { timeout: 60_000 }, () => {
  test.each(LANGUAGES)(
    "what was asked, and what its text may leave out, carry over (%s)",
    async (language) => {
      const { before, phrase, better } = WORDS[language];
      const set = await noteOf(modelOf({ rewrite: (passage) => passage.replace(phrase, better) }), [
        before,
      ]);
      const edited = await set.core.editWithAi(
        wholeParagraph(
          set.client,
          set.mind.id,
          idOf(set.client, 1),
          "instruction",
          "Say it better",
        ),
      );
      if (edited.kind !== "proposed") throw new Error(`Not proposed: ${JSON.stringify(edited)}`);
      await set.client.settled();
      // As the assistant records a change the User asked for that only takes text out.
      const made = proposalRequestOf(set.client.doc, edited.request);
      if (made?.source !== "edit-with-ai") throw new Error("The edit has no record.");
      recordProposalRequest(set.client.doc, edited.request, {
        ...made,
        requested: "edit",
        removesOnly: true,
      });
      await set.client.settled();

      const again = await set.core.regenerateProposal({
        requestId: "regenerate-asked",
        mindId: set.mind.id,
        proposalId: pendingProposals(set.client.blocks)[0]?.id ?? "",
      });

      if (again.kind !== "proposed") throw new Error(`Not proposed: ${JSON.stringify(again)}`);
      await set.client.settled();
      expect(again.request).not.toBe(edited.request);
      expect(proposalRequestOf(set.client.doc, again.request)).toMatchObject({
        source: "edit-with-ai",
        action: "instruction",
        instruction: "Say it better",
        requested: "edit",
        removesOnly: true,
        keepsLeftOut: true,
        createdAt: CLOCK,
      });
    },
  );
});

describe("What a merge may take out (#2814)", () => {
  // protects=every Block counts as the User's, even one with no text, a picture: a merge that takes it out with no Proposal is refused as "changed"; fails_when=the merge is let through because the Block counts no text; no_claim=writers today, which take out no picture.
  test("a picture Block counts, and a merge that takes it out is refused", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    blocks.insert(0, [
      createElement({
        type: "paragraph",
        attrs: { id: "one" },
        content: [{ type: "text", text: "Words." }],
      }),
      createElement({
        type: "picture",
        attrs: {
          id: "chart",
          src: "data:image/png;base64,AA==",
          alt: "A chart",
          width: 10,
          height: 10,
        },
      }),
    ]);
    const base = Y.encodeStateAsUpdate(doc);
    expect(usersBlocks(blocks).map((row) => row.id)).toEqual(["one", "chart"]);

    const fork = docOf(base);
    fork.getXmlFragment(MIND_CONTENT_FIELD).delete(1, 1);

    expect(forkChanges(base, fork, base)).toBeNull();
  });

  // protects=User-typed text inside a block-level insert proposal (top-level or nested in a table cell) counts in usersBlocks so a merge or revision cannot silently drop it, while AI-only and Word-change insert blocks still count as empty; fails_when=usersBlocks skips every block carrying PROPOSAL_ATTRIBUTE kind="insert"
  test("User-typed words inside a block-level insert proposal count, and a merge dropping them is refused", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const aiOnly = new Y.XmlElement("heading");
    const withUser = new Y.XmlElement("heading");
    const wordIns = new Y.XmlElement("paragraph");
    const table = new Y.XmlElement("table");
    blocks.insert(0, [aiOnly, withUser, wordIns, table]);

    aiOnly.setAttribute("id", "ai-only");
    setProposal(aiOnly, blockProposal({ id: "p-ai", request: "req-1" }, "insert", ""));
    const aiOnlyText = new Y.XmlText();
    aiOnly.insert(0, [aiOnlyText]);
    aiOnlyText.insert(0, "AI heading", { [GENERATED_MARK]: {} });

    withUser.setAttribute("id", "with-user");
    setProposal(withUser, blockProposal({ id: "p-user", request: "req-1" }, "insert", ""));
    const withUserText = new Y.XmlText();
    withUser.insert(0, [withUserText]);
    withUserText.insert(0, "会议笔记", { [GENERATED_MARK]: {} });
    withUserText.insert(withUserText.length, " 评审将在三月完成", { [GENERATED_MARK]: null });

    wordIns.setAttribute("id", "word-ins");
    setProposal(
      wordIns,
      blockProposal({ id: `${WORD_CHANGE_ID}1`, request: "req-word" }, "insert", ""),
    );
    const wordInsText = new Y.XmlText();
    wordIns.insert(0, [wordInsText]);
    wordInsText.insert(0, "Tracked insertion from Word");

    table.setAttribute("id", "tbl-1");
    const row = new Y.XmlElement("tableRow");
    table.insert(0, [row]);
    const cell = new Y.XmlElement("tableCell");
    row.insert(0, [cell]);
    setProposal(cell, blockProposal({ id: "p-cell", request: "req-1" }, "insert", ""));
    const cellP = new Y.XmlElement("paragraph");
    cell.insert(0, [cellP]);
    const cellText = new Y.XmlText();
    cellP.insert(0, [cellText]);
    cellText.insert(0, "AI cell", { [GENERATED_MARK]: {} });
    cellText.insert(cellText.length, " UserCell", { [GENERATED_MARK]: null });

    const base = Y.encodeStateAsUpdate(doc);
    expect(usersBlocks(blocks)).toEqual([
      { id: "with-user", text: "<heading> 评审将在三月完成</heading>" },
      {
        id: "tbl-1",
        text: "<table><tableRow><tableCell><paragraph> UserCell</paragraph></tableCell></tableRow></table>",
      },
    ]);

    const fork = docOf(base);
    fork.getXmlFragment(MIND_CONTENT_FIELD).delete(1, 1);
    expect(forkChanges(base, fork, base)).toBeNull();
  });
});
