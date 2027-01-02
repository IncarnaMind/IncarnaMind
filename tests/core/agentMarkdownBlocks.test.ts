/**
 * What a model writes as Markdown through `propose_changes` lands as the block it means (#3747):
 * a heading, a list, a quote, a code block, a table or a rule, added at the top, in the middle or
 * at the end of a Note, or put in place of one of its paragraphs; from an outside agent, where it
 * waits, and from the box at a Note's foot, where it applies at once.
 */
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  type CitedToken,
  namedNote,
  proposeNamed,
  settledOf,
} from "../../src/core/agents/proposals";
import { CITATION_NODE, FOOTNOTE_NODE, PROPOSAL_ATTRIBUTE } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { decideProposals, readProposalAttribute, waitingChanges } from "../../src/shared/proposals";
import { citingIn, harbours, optionsWith, SPRING, tides, userNote } from "../helpers/agentChanges";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { heading, note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

const P1 = "The early ferry runs late most weekdays.";
const P2 = "Commuters miss the 08:15 train when it does.";
const P3 = "The harbour plan adds a second ramp in 2027.";

/** Each block a model writes in everyday requests, as Markdown, and the node it means. */
const KINDS: [string, string, string][] = [
  ["a heading", "# Ferry delays", "heading:1"],
  ["a second-level heading", "## Ferry delays", "heading:2"],
  ["a third-level heading", "### Ferry delays", "heading:3"],
  ["a bullet list", "- Late on Mondays\n- Full café", "bulletList"],
  ["a numbered list", "1. Late on Mondays\n2. Full café", "orderedList"],
  ["a checklist", "- [ ] Call the harbour\n- [x] Print the timetable", "taskList"],
  ["a quote", "> The ramp is the bottleneck.", "blockquote"],
  ["a code block", "```\nferry --late\n```", "codeBlock"],
  ["a table", "| Day | Late |\n| --- | --- |\n| Monday | 12 |", "table"],
  ["a rule", "---", "horizontalRule"],
];

/** Where a change goes, and the Note's top-level blocks after it, `X` the block meant. */
const PLACES: [string, string, string[]][] = [
  ["at the top", "¶0+", ["X", "p:1", "p:2", "p:3"]],
  ["in the middle", "¶1+", ["p:1", "X", "p:2", "p:3"]],
  ["at the end", "¶3+", ["p:1", "p:2", "p:3", "X"]],
  ["in place of a paragraph", "¶2", ["p:1", "X", "p:3"]],
];

const WORDS: Record<string, string> = { "p:1": P1, "p:2": P2, "p:3": P3 };

/** The Note's top-level blocks: a paragraph by its words, anything else by its type (and level). */
const shape = (json: JSONContent): string[] =>
  (json.content ?? []).map((node) => {
    if (node.type === "heading") return `heading:${node.attrs?.level}`;
    if (node.type !== "paragraph") return node.type ?? "";
    const text = (node.content ?? []).map((each) => each.text ?? "").join("");
    return Object.entries(WORDS).find(([, words]) => words === text)?.[0] ?? `p(${text})`;
  });

const expected = (node: string, after: string[]) =>
  after.map((each) => (each === "X" ? node : each));

async function proposeTo(
  agent: { callTool(p: { name: string; arguments: Record<string, unknown> }): Promise<unknown> },
  mindId: string,
  paragraph: string,
  text: string,
) {
  const read = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId, named: true },
  })) as {
    structuredContent?: { version?: string };
  };
  return (await agent.callTool({
    name: "propose_changes",
    arguments: { mindId, version: read.structuredContent?.version, changes: [{ paragraph, text }] },
  })) as {
    isError?: boolean;
    content?: { text?: string }[];
    structuredContent?: { status?: string };
  };
}

const decided = async (client: MindClient, outcome: "accept" | "reject") => {
  client.doc.transact(() => decideProposals(client.blocks, () => true, outcome), "user");
  await client.settled();
  return shape(readMind(client).toJSON());
};

describe("Markdown blocks through propose_changes (#3747)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=each block a model writes, at the top, in the middle, at the end or in a paragraph's place, applies as that block at once and Undo leaves the Note as it was (#3747, #3839); fails_when=a heading or list lands as a paragraph with its Markdown marks, or "¶0+" can't add at the top of a Note with paragraphs
  it("from an outside agent, lands as the block it means and Undo restores the Note", async () => {
    const { core } = await startAgentsCore(replyingModel());
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: ["all"],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const steps: string[] = [];
    core.on("agents.noteChanged", (change) => {
      if (change.kind === "changed" && change.step) steps.push(change.step);
    });
    for (const [kind, markdown, node] of KINDS) {
      for (const [place, name, after] of PLACES) {
        const mind = await core.createMind({ title: "Ferry notes" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note(P1), note(P2), note(P3)]);
        await client.settled();
        const result = await proposeTo(agent, mind.id, name, markdown);
        expect(result.isError ?? false, `${kind} ${place}: ${result.content?.[0]?.text}`).toBe(
          false,
        );
        expect(result.structuredContent?.status).toBe("applied");
        await client.settled();
        expect(waitingChanges(client.blocks)).toBe(0);
        expect(shape(readMind(client).toJSON()), `${kind} ${place}`).toEqual(expected(node, after));
      }
    }
    // Undone, a paragraph put in a block's place is back as it was.
    steps.length = 0;
    const mind = await core.createMind({ title: "Ferry notes" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(P1), note(P2), note(P3)]);
    await client.settled();
    await proposeTo(agent, mind.id, "¶2", "## Why it is late\n\n- The vans load first");
    await client.settled();
    expect(steps).toHaveLength(1);
    expect(await core.undoAgentChange(steps[0] ?? "")).toBe("done");
    await client.settled();
    expect(shape(readMind(client).toJSON())).toEqual(["p:1", "p:2", "p:3"]);
  }, 300_000);

  // protects=a title over a paragraph, written in that paragraph's place, lands as a heading and the paragraph, its Citation kept; in a Note with a title, "¶0+" adds under it; fails_when=the title lands as "# …" words
  it("puts a heading and the paragraph in its place, and adds under a title", async () => {
    const { core } = await startAgentsCore(replyingModel());
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: ["all"],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const plain = await core.createMind({ title: "Ferry notes" });
    const client = await connectToMind(core, plain.id);
    writeMind(client, [note(P1), note(P2)]);
    await client.settled();
    await proposeTo(agent, plain.id, "¶1", `# Ferry delays\n\n${P1}`);
    await client.settled();
    expect(await decided(client, "accept")).toEqual(["heading:1", "p:1", "p:2"]);

    const titled = await core.createMind({ title: "Ferry notes" });
    const under = await connectToMind(core, titled.id);
    writeMind(under, [heading(1, "Ferry notes"), note(P1)]);
    await under.settled();
    await proposeTo(agent, titled.id, "¶0+", "## This week");
    await under.settled();
    expect(await decided(under, "accept")).toEqual(["heading:1", "heading:2", "p:1"]);
  }, 120_000);

  // protects=two additions after one paragraph, in two calls, land in the order they were asked, as two items added to one list do; fails_when=the second lands before the first
  it("lands two additions after one paragraph, in two calls, in their order", async () => {
    const { core } = await startAgentsCore(replyingModel());
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: ["all"],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const mind = await core.createMind({ title: "Ferry notes" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      note(P1),
      { type: "bulletList", content: [{ type: "listItem", content: [note(P2)] }] },
      note(P3),
    ]);
    await client.settled();
    await proposeTo(agent, mind.id, "¶1+", "## First");
    await proposeTo(agent, mind.id, "¶2+", "## Second");
    await proposeTo(agent, mind.id, "¶4+", "- Late on Mondays");
    await proposeTo(agent, mind.id, "¶5+", "- Full café");
    await client.settled();
    const after = readMind(client).toJSON();
    const text = (node: JSONContent): string =>
      node.text ?? (node.content ?? []).map(text).join(" ");
    expect((after.content ?? []).map(text)).toEqual([
      P1,
      "First",
      "Second",
      `${P2} Late on Mondays Full café`,
      P3,
    ]);
    expect(after.content?.length).toBeGreaterThan(3);
  }, 60_000);

  // protects=a paragraph with the User's Citation and footnote, rewritten as a heading and a list that keep them by handle, lands as those blocks with the same Citation and footnote; a handle the Markdown would turn into code is refused; fails_when=the rewrite is refused, or the Citation or footnote is lost or changed
  it("keeps the paragraph's Citation and footnote by handle in the blocks it becomes", async () => {
    const { agent, client, mindId } = await citedNote();
    const inCode = await proposeTo(agent, mindId, "¶1", "## Ferry `[kept:1]`");
    expect(inCode.isError).toBe(true);
    expect(inCode.content?.[0]?.text).toBe(translate("en", "agents.propose.lost", { name: "¶1" }));

    const result = await proposeTo(
      agent,
      mindId,
      "¶1",
      "## Spring tides [kept:1] [note:1]\n\n- The ferry waits for the tide",
    );
    expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
    await client.settled();
    expect(await decided(client, "accept")).toEqual(["heading:2", "bulletList", "p:2"]);
    const [title] = readMind(client).toJSON().content ?? [];
    expectKept(title);
  }, 60_000);

  // protects=a paragraph asked for as a title and a list, written as the title in its place and the list after it (¶1, then ¶+), or taken out with the title and the list added after it, the list keeping the paragraph's Citation and footnote by handle, lands as a heading and a list holding them, in order, as Haiku 5.5 wrote it; fails_when=the handles land as words and the Citation and footnote go, or the title lands after the list
  it("keeps the handles of a list written after the paragraph it rewrites or takes out", async () => {
    const list = "- The ferry waits for the tide [kept:1]\n- Seen in March [note:1]";
    for (const [isRemove, changes] of [
      [
        false,
        [
          { paragraph: "¶1", text: "## Spring tides" },
          { paragraph: "¶+", text: list },
        ],
      ],
      [
        true,
        [
          { paragraph: "¶1", remove: true },
          { paragraph: "¶1+", text: "## Spring tides" },
          { paragraph: "¶+", text: list },
        ],
      ],
    ] as const) {
      const { agent, client, mindId } = await citedNote();
      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as { structuredContent?: { version?: string } };
      const result = (await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: read.structuredContent?.version, changes },
      })) as { isError?: boolean; content?: { text?: string }[] };
      expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
      await client.settled();
      expect(await decided(client, "accept")).toEqual(["heading:2", "bulletList", "p:2"]);
      const [, kept] = readMind(client).toJSON().content ?? [];
      expectKept(kept, !isRemove);
      expect(JSON.stringify(readMind(client).toJSON())).not.toMatch(/kept:|note:/);
    }
  }, 60_000);

  // protects=a paragraph's title in its place and a list after it keeping its Citation and footnote, decided apart: while both wait, with the list accepted and the title declined, with the title accepted and the list declined, and with both accepted, each Citation and footnote goes by its id in one place only; fails_when=the paragraph and the list hold the same Citation or footnote id, so "Checked by me" on one shows on the other
  it("keeps the ids apart whichever of the title and the list the User accepts", async () => {
    const ids = (client: MindClient) => {
      const out: unknown[] = [];
      const visit = (node: JSONContent) => {
        if (node.type === CITATION_NODE || node.type === FOOTNOTE_NODE) out.push(node.attrs?.id);
        for (const child of node.content ?? []) visit(child);
      };
      visit(readMind(client).toJSON());
      return out;
    };
    for (const [title, list] of [
      [null, null],
      ["reject", "accept"],
      ["accept", "reject"],
      ["accept", "accept"],
    ] as const) {
      const { agent, client, mindId } = await citedNote();
      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as { structuredContent?: { version?: string } };
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.structuredContent?.version,
          changes: [
            { paragraph: "¶1", text: "## Spring tides" },
            {
              paragraph: "¶+",
              text: "- The ferry waits for the tide [kept:1]\n- Seen in March [note:1]",
            },
          ],
        },
      });
      await client.settled();
      const listRef = client.blocks
        .toArray()
        .flatMap((each) =>
          each instanceof Y.XmlElement && each.nodeName === "bulletList"
            ? [readProposalAttribute(each.getAttribute(PROPOSAL_ATTRIBUTE))?.id]
            : [],
        )[0];
      expect(listRef).toBeTruthy();
      client.doc.transact(() => {
        if (list) decideProposals(client.blocks, (ref) => ref.id === listRef, list);
        if (title) decideProposals(client.blocks, (ref) => ref.id !== listRef, title);
      }, "user");
      await client.settled();
      const all = ids(client);
      expect(new Set(all).size, `${title} ${list}: ${JSON.stringify(all)}`).toBe(all.length);
    }

    // Same four decided outcomes for remove + add: accepting the whole move keeps the original
    // ids; any decision that leaves both halves standing gives the added list fresh ids, and Undo
    // of that decision brings the waiting state back.
    const removeAddChanges = [
      { paragraph: "¶1", remove: true },
      { paragraph: "¶1+", text: "## Spring tides" },
      {
        paragraph: "¶+",
        text: "- The ferry waits for the tide [kept:1]\n- Seen in March [note:1]",
      },
    ];
    for (const [removal, list] of [
      ["reject", "accept"],
      ["accept", "reject"],
      ["accept", "accept"],
      ["reject", "reject"],
    ] as const) {
      for (const order of ["list-first", "removal-first"] as const) {
        const { agent, client, mindId } = await citedNote();
        const read = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        })) as { structuredContent?: { version?: string } };
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: read.structuredContent?.version,
            changes: removeAddChanges,
          },
        });
        await client.settled();
        const listRef = client.blocks
          .toArray()
          .flatMap((each) =>
            each instanceof Y.XmlElement && each.nodeName === "bulletList"
              ? [readProposalAttribute(each.getAttribute(PROPOSAL_ATTRIBUTE))?.id]
              : [],
          )[0];
        expect(listRef).toBeTruthy();
        const undo = new Y.UndoManager(client.blocks, { trackedOrigins: new Set(["user"]) });
        const beforeSecond = JSON.stringify(readMind(client).toJSON());
        const step1 = () =>
          client.doc.transact(() => {
            if (order === "list-first") {
              decideProposals(client.blocks, (ref) => ref.id === listRef, list);
            } else {
              decideProposals(client.blocks, (ref) => ref.id !== listRef, removal);
            }
          }, "user");
        const step2 = () =>
          client.doc.transact(() => {
            if (order === "list-first") {
              decideProposals(client.blocks, (ref) => ref.id !== listRef, removal);
            } else {
              decideProposals(client.blocks, (ref) => ref.id === listRef, list);
            }
          }, "user");
        step1();
        await client.settled();
        const afterFirst = JSON.stringify(readMind(client).toJSON());
        undo.stopCapturing();
        step2();
        await client.settled();
        const all = ids(client);
        expect(
          new Set(all).size,
          `remove+add ${removal}/${list} (${order}): ${JSON.stringify(all)}`,
        ).toBe(all.length);
        if (removal === "accept" && list === "accept") {
          expect(all).toEqual([tides.id, "n1", harbours.id]);
        } else if (removal === "reject" && list === "accept") {
          expect(all).toHaveLength(6);
          expect(all.slice(0, 3)).toEqual([tides.id, "n1", harbours.id]);
          for (const addedId of all.slice(3)) {
            expect([tides.id, "n1", harbours.id]).not.toContain(addedId);
          }
        }
        // Undo of the second decision brings the waiting state before it back.
        undo.undo();
        await client.settled();
        expect(JSON.stringify(readMind(client).toJSON())).toBe(afterFirst);
        undo.undo();
        await client.settled();
        expect(JSON.stringify(readMind(client).toJSON())).toBe(beforeSecond);
        undo.destroy();
      }
    }
  }, 120_000);
  // protects=in one call, each of two paragraphs rewritten as a title with a list added after it: each list keeps only the handles it names, of the paragraph it follows; the first keeps its Citation and not its footnote, the second its own Citation; fails_when=a handle keeps the other paragraph's Citation, or a handle left out still keeps its footnote
  it("keeps, after each of two rewritten paragraphs, only the handles named of the paragraph it follows", async () => {
    const { agent, client, mindId } = await citedNote([
      {
        type: "paragraph",
        attrs: { id: "walls" },
        content: [
          { type: "text", text: "Harbour walls are built for them " },
          { type: CITATION_NODE, attrs: harbours },
          { type: "text", text: "." },
        ],
      },
    ]);
    const read = (await agent.callTool({
      name: "read_mind",
      arguments: { mindId, named: true },
    })) as { structuredContent?: { version?: string } };
    const result = (await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId,
        version: read.structuredContent?.version,
        changes: [
          { paragraph: "¶1", text: "## Spring tides" },
          { paragraph: "¶+", text: "- The ferry waits for the tide [kept:1]" },
          { paragraph: "¶2", text: "## Harbour walls" },
          { paragraph: "¶+", text: "- Built for the spring tides [kept:1]" },
        ],
      },
    })) as { isError?: boolean; content?: { text?: string }[] };
    expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
    await client.settled();
    expect(await decided(client, "accept")).toEqual([
      "heading:2",
      "bulletList",
      "heading:2",
      "bulletList",
    ]);
    const [, first, , second] = readMind(client).toJSON().content ?? [];
    expect(citingOf(first)).toEqual({ cites: [tides.documentId], footnote: false });
    expect(citingOf(second)).toEqual({ cites: [harbours.documentId], footnote: false });
    expect(JSON.stringify(readMind(client).toJSON())).not.toMatch(/kept:|note:/);
  }, 60_000);
  // protects=a paragraph inside a list, rewritten with something added after it that keeps its Citation by handle, lands where the same call without the handle lands (a list item after it in its list, a paragraph after the list), with the Citation; a paragraph in a table cell likewise; fails_when=a piece moves out of its list, above it or elsewhere, or the handle lands as words
  it("adds what keeps a list item's or a table cell's handles where it adds it without them", async () => {
    const item = (content: JSONContent) => ({ type: "listItem", content: [content] });
    const list = (): JSONContent => ({
      type: "bulletList",
      content: [item(note("First item.")), item(citedParagraph()), item(note("Third item."))],
    });
    const table = (): JSONContent => ({
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [note("Monday")] },
            { type: "tableCell", content: [citedParagraph()] },
          ],
        },
      ],
    });
    for (const [blocks, at, rewrite, added] of [
      [list, "¶2", "Spring tides", "- The ferry waits for the tide"],
      [list, "¶2", "Spring tides delay the ferry.", "The harbour master saw it."],
      [table, "¶2", "Spring tides", "The ferry waits for the tide."],
    ] as const) {
      const without = await landed(
        [blocks(), note(P2)],
        [
          { paragraph: at, text: rewrite },
          { paragraph: "¶+", text: added },
        ],
      );
      const kept = await landed(
        [blocks(), note(P2)],
        [
          { paragraph: at, text: rewrite },
          { paragraph: "¶+", text: `${added} [kept:1]` },
        ],
      );
      expect(
        wordsOf(kept).map((words) => words.trimEnd()),
        added,
      ).toEqual(wordsOf(without).map((words) => words.trimEnd()));
      expect(citingOf(kept), added).toEqual({ cites: [tides.documentId], footnote: false });
      expect(JSON.stringify(kept)).not.toMatch(/kept:|note:/);
    }
  }, 120_000);
});

describe("a token of a Citation the paragraph already holds (#3747)", () => {
  // protects=a token the agent may not cite with, of the Citation the paragraph holds, keeps that Citation in a rewrite written as words and in one written as a heading; fails_when=written as blocks the token reads as not found and the paragraph's Citation goes
  it("keeps the paragraph's own Citation, whether the rewrite is words or blocks", () => {
    const own = (token: string): CitedToken | null =>
      token === "tides1"
        ? {
            minted: { documentId: tides.documentId, quote: tides.quote, pageFrom: null },
            attributes: { ...tides },
            citable: false,
          }
        : null;
    for (const text of [
      "Spring tides come at new moon [cite:tides1].",
      "## Spring tides [cite:tides1]",
    ]) {
      const { doc, blocks } = userNote();
      const note = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
      let ids = 0;
      doc.transact(() =>
        proposeNamed(blocks, note, [{ kind: "rewrite", at: 0, text }], {
          ...optionsWith(() => `own-${++ids}`),
          cited: own,
        }),
      );
      doc.transact(() => decideProposals(blocks, () => true, "accept"));
      expect(citingIn(blocks)[`tides: ${SPRING}`], text).toBe(1);
    }
  });

  // protects=a handle named twice, once with a leading zero ([kept:1] and [kept:01], [note:1] and [note:01]), keeps the paragraph's Citation and footnote once, in a rewrite as blocks as in one as words, the second naming landing as words; fails_when=the Note holds the same Citation or footnote twice under one id
  it("keeps a handle named twice with a leading zero once", async () => {
    for (const text of [
      "## Spring tides [kept:1] [kept:01] [note:1] [note:01]",
      "Spring tides [kept:1] [kept:01] [note:1] [note:01].",
    ]) {
      const json = await landed([citedParagraph(), note(P2)], [{ paragraph: "¶1", text }]);
      const cites: unknown[] = [];
      const notes: unknown[] = [];
      const visit = (node: JSONContent) => {
        if (node.type === CITATION_NODE) cites.push(node.attrs?.documentId);
        if (node.type === FOOTNOTE_NODE) notes.push(node.attrs?.id);
        else for (const child of node.content ?? []) visit(child);
      };
      visit(json);
      expect(cites, text).toEqual([tides.documentId]);
      expect(notes, text).toHaveLength(1);
      expect(JSON.stringify(json), text).toMatch(/kept:01/);
    }
  }, 60_000);
});

/** The Citations in `node`, by Document, and whether a footnote is in it. */
function citingOf(node: JSONContent | undefined): { cites: unknown[]; footnote: boolean } {
  const cites: unknown[] = [];
  let footnote = false;
  const visit = (each: JSONContent) => {
    if (each.type === CITATION_NODE) cites.push(each.attrs?.documentId);
    if (each.type === FOOTNOTE_NODE) footnote = true;
    else for (const child of each.content ?? []) visit(child);
  };
  if (node) visit(node);
  return { cites, footnote };
}

/** A paragraph of the User's holding a Citation of Tides and a footnote that cites. */
const citedParagraph = (): JSONContent => ({
  type: "paragraph",
  attrs: { id: "cited" },
  content: [
    { type: "text", text: "Spring tides delay the ferry " },
    { type: CITATION_NODE, attrs: tides },
    {
      type: FOOTNOTE_NODE,
      attrs: { id: "n1" },
      content: [
        { type: "text", text: "Seen by the harbour master " },
        { type: CITATION_NODE, attrs: harbours },
      ],
    },
    { type: "text", text: "." },
  ],
});

/** A Note of `blocks`, and an outside agent that may propose changes to it. */
async function noteWith(blocks: JSONContent[]) {
  const { core } = await startAgentsCore(replyingModel());
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: ["all"],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({ title: "Ferry notes" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, blocks);
  await client.settled();
  return { agent, client, mindId: mind.id };
}

/** A Note whose first paragraph holds the User's Citation of Tides and a footnote that cites. */
const citedNote = (rest: JSONContent[] = [note(P2)]) => noteWith([citedParagraph(), ...rest]);

/** `blocks` as they read once an outside agent's `changes` to them are accepted. */
async function landed(
  blocks: JSONContent[],
  changes: { paragraph: string; text?: string; remove?: boolean }[],
): Promise<JSONContent> {
  const { agent, client, mindId } = await noteWith(blocks);
  const read = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId, named: true },
  })) as { structuredContent?: { version?: string } };
  const result = (await agent.callTool({
    name: "propose_changes",
    arguments: { mindId, version: read.structuredContent?.version, changes },
  })) as { isError?: boolean; content?: { text?: string }[] };
  expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
  await client.settled();
  await decided(client, "accept");
  return readMind(client).toJSON();
}

/** Each Block's words, a list item or a table cell by its own, the way they stand. */
function wordsOf(json: JSONContent): string[] {
  const words = (node: JSONContent): string =>
    node.text ?? (node.content ?? []).map(words).join("");
  const out: string[] = [];
  const visit = (node: JSONContent, depth: number) => {
    if (node.type === "paragraph" || node.type === "heading")
      out.push(`${"  ".repeat(depth)}${words(node)}`);
    else
      for (const child of node.content ?? []) visit(child, depth + (node.type === "doc" ? 0 : 1));
  };
  visit(json, 0);
  return out;
}

/**
 * `block` holds the paragraph's Citation of Tides and its footnote, its own Citation in it: under
 * their ids where the paragraph's own replacement keeps them, under ids of their own (`copies`)
 * where what is added after the paragraph keeps them, since that is decided apart (#1933).
 */
function expectKept(block: JSONContent | undefined, copies = false): void {
  const all: JSONContent[] = [];
  const visit = (node: JSONContent) => {
    all.push(node);
    if (node.type !== FOOTNOTE_NODE) for (const child of node.content ?? []) visit(child);
  };
  if (block) visit(block);
  const citation = all.find((each) => each.type === CITATION_NODE)?.attrs;
  expect(citation).toMatchObject({ documentId: tides.documentId, quote: tides.quote });
  const kept = all.find((each) => each.type === FOOTNOTE_NODE);
  const inner = kept?.content?.find((each) => each.type === CITATION_NODE)?.attrs;
  expect(inner).toMatchObject({ documentId: harbours.documentId, quote: harbours.quote });
  const ids = [citation?.id, kept?.attrs?.id, inner?.id];
  if (copies)
    for (const [at, id] of ids.entries()) expect(id).not.toBe([tides.id, "n1", harbours.id][at]);
  else expect(ids).toEqual([tides.id, "n1", harbours.id]);
}

describe("Markdown blocks from the box at a Note's foot (#3747)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a heading at the top, and a list in a paragraph's place, asked from the box, apply at once as those blocks; fails_when=they land as words with their marks
  it("applies at once as the block it means", async () => {
    const cases: [string, string, string[]][] = [
      ["¶0+", "# Ferry delays", ["heading:1", "p:1", "p:2", "p:3"]],
      ["¶2", "- Late on Mondays\n- Full café", ["p:1", "bulletList", "p:3"]],
      ["¶3+", "> The ramp is the bottleneck.", ["p:1", "p:2", "p:3", "blockquote"]],
    ];
    for (const [name, markdown, after] of cases) {
      let asked = "";
      const ownAi: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        purge: async () => true,
        choosesModes: (client: string) => client === "claude-code",
        async run(request) {
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const result = await proposeTo(agent, mindId, name, markdown);
          asked = result.structuredContent?.status ?? result.content?.[0]?.text ?? "";
          return { kind: "finished", reply: "Done." };
        },
      };
      const { core } = await startAgentsCore(replyingModel(), { ownAi }, { modelSetUp: false });
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: ["all"],
        propose: true,
      });
      const mind = await core.createMind({ title: "Ferry notes" });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note(P1), note(P2), note(P3)]);
      await client.settled();
      const ended = new Promise<{ turnId: string; applied: { request: string }[] }>((resolve) =>
        core.on("agents.noteTurn", (turn) => {
          if (turn.state !== "working") resolve(turn);
        }),
      );
      await core.askInNote({ mindId: mind.id, words: "change the note" });
      const end = await ended;
      expect(asked, `${name} ${markdown}`).toBe("applied");
      await core.applyAskedChanges({
        answerId: end.turnId,
        mindId: mind.id,
        requests: end.applied.map((each) => each.request),
      });
      await client.settled();
      expect(shape(readMind(client).toJSON()), `${name} ${markdown}`).toEqual(after);
    }
  }, 180_000);

  // protects=namedNote emits Markdown pipe-table rows with a ¶N name per cell (preserving empty cells and escaping literal pipes) and keeps exact blockId/word parity with settledOf on tables (#3918); fails_when=table cells flatten into separate paragraphs, pipes break columns, or namedNote and settledOf disagree on table cell blocks
  it("renders tables as pipe rows with per-cell ¶ names and keeps namedNote/settledOf parity (#3918)", () => {
    const { doc, blocks } = userNote();
    const initial = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    const tableMarkdown = [
      "| Store | Status | Notes |",
      "| --- | --- | --- |",
      "| West Lake | Active | A \\| B |",
      "| East Pier | | Pending |",
    ].join("\n");
    let ids = 0;
    doc.transact(() =>
      proposeNamed(blocks, initial, [{ kind: "add", after: 0, text: tableMarkdown }], {
        ...optionsWith(() => `tbl-${++ids}`),
        request: "req-1",
      }),
    );
    const pendingSettled = settledOf(blocks, "pairing", () => true);
    doc.transact(() => decideProposals(blocks, () => true, "accept"));

    const after = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    const acceptedSettled = settledOf(blocks, "pairing", () => true);
    // Settled version before accepting own table insert equals settled version once accepted.
    expect(acceptedSettled.version).toBe(pendingSettled.version);
    // Exact blockId parity between namedNote paragraphs and settledOf kept map (empty cell skipped in both).
    expect([...acceptedSettled.kept.keys()]).toEqual(after.paragraphs.map((p) => p.blockId));

    // The table's own name on the line before its rows, then a ¶N per non-empty cell and the
    // empty cell's slot kept (#3958).
    expect(after.text).toContain("\n\n¶2\n| ¶3 Store | ¶4 Status | ¶5 Notes |");
    expect(after.text).toContain("| --- | --- | --- |");
    expect(after.text).toContain("| ¶6 West Lake | ¶7 Active | ¶8 A \\| B |");
    expect(after.text).toContain("| ¶9 East Pier |  | ¶10 Pending |");

    // Rewriting a single cell (including an escaped pipe) updates only that cell and changes settledOf.version.
    const notesIndex = after.paragraphs.findIndex((p) => p.name === "¶8");
    expect(notesIndex).toBeGreaterThan(-1);
    doc.transact(() =>
      proposeNamed(blocks, after, [{ kind: "rewrite", at: notesIndex, text: "A \\| C" }], {
        ...optionsWith(() => `tbl-${++ids}`),
        request: "req-2",
      }),
    );
    doc.transact(() => decideProposals(blocks, () => true, "accept"));
    const updated = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    expect(updated.paragraphs[notesIndex]?.text).toBe("A | C");
    expect(updated.text).toContain("| ¶6 West Lake | ¶7 Active | ¶8 A \\| C |");
    expect(settledOf(blocks, "pairing", () => true).version).not.toBe(acceptedSettled.version);
  });

  // protects=table cells preserve line breaks via <br> across namedNote and proposeNamed, unescape pipes left-to-right beside code spans, links, and literal backslashes (\\|) without adding backslashes, and do not emit a nested table twice (#3918); fails_when=cell line breaks flatten to spaces, pipe unescape is removed or adds a backslash to \\|, or a nested table appears twice
  it("preserves table cell line breaks (<br>) and unescapes pipes left-to-right beside code, links, and \\| (#3918)", () => {
    const { doc, blocks } = userNote();
    const initial = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    const tableMarkdown = [
      "| Case | Value |",
      "| --- | --- |",
      "| Break | Line 1<br>Line 2 |",
      "| Code | `x` \\| y |",
      "| Link | [doc](https://example.com) \\| y |",
      "| Slash | keep |",
    ].join("\n");
    let ids = 0;
    doc.transact(() =>
      proposeNamed(blocks, initial, [{ kind: "add", after: 0, text: tableMarkdown }], {
        ...optionsWith(() => `esc-${++ids}`),
        request: "req-1",
      }),
    );
    doc.transact(() => decideProposals(blocks, () => true, "accept"));

    const read1 = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    // Cell line break is emitted as <br> (not flattened to a space).
    expect(read1.text).toContain("| ¶5 Break | ¶6 Line 1<br>Line 2 |");
    expect(read1.text).toContain("| ¶7 Code | ¶8 x \\| y |");
    expect(read1.text).toContain("| ¶9 Link | ¶10 doc \\| y |");

    const breakIdx = read1.paragraphs.findIndex((p) => p.name === "¶6");
    const codeIdx = read1.paragraphs.findIndex((p) => p.name === "¶8");
    const linkIdx = read1.paragraphs.findIndex((p) => p.name === "¶10");
    const slashIdx = read1.paragraphs.findIndex((p) => p.name === "¶12");
    expect([breakIdx, codeIdx, linkIdx, slashIdx].every((i) => i > -1)).toBe(true);

    // Rewrite: cell with <br>, escaped pipe beside a code span, escaped pipe beside a link, and literal \\|.
    // Rewriting with backticks/links triggers the `withoutEmphasisEscapes` path, which fails if unescapeTableCell is removed.
    doc.transact(() =>
      proposeNamed(
        blocks,
        read1,
        [
          { kind: "rewrite", at: breakIdx, text: "First line<br>Second line" },
          { kind: "rewrite", at: codeIdx, text: "`x` \\| z" },
          { kind: "rewrite", at: linkIdx, text: "[doc](https://example.com) \\| z" },
          { kind: "rewrite", at: slashIdx, text: "`a` \\\\| b" },
        ],
        {
          ...optionsWith(() => `esc-${++ids}`),
          request: "req-2",
        },
      ),
    );
    doc.transact(() => decideProposals(blocks, () => true, "accept"));

    const read2 = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    // Line break survives rewrite as a real break in storage (\n) and <br> in namedNote.
    expect(read2.paragraphs[breakIdx]?.text).toBe("First line\nSecond line");
    expect(read2.text).toContain("First line<br>Second line");
    // Escaped pipe beside code span and link unescapes cleanly (would stay \| if unescapeTableCell were removed).
    expect(read2.paragraphs[codeIdx]?.text).toBe("`x` | z");
    expect(read2.paragraphs[linkIdx]?.text).toBe("[\u2060doc](https://example.com) | z");
    // Literal backslash before pipe (\\|) beside code becomes single \| (zero extra backslash) and encodes as \\\|.
    expect(read2.paragraphs[slashIdx]?.text).toBe("`a` \\\\| b");
    expect(read2.text).toContain("`a` \\\\\\| b");

    // Round-trip of the literal \| cell using its encoded form (`a` \\\| c) and plain `a \\| c` stays single \|.
    doc.transact(() =>
      proposeNamed(
        blocks,
        read2,
        [
          { kind: "rewrite", at: codeIdx, text: "plain \\\\| w" },
          { kind: "rewrite", at: slashIdx, text: "`a` \\\\\\| c" },
        ],
        {
          ...optionsWith(() => `esc-${++ids}`),
          request: "req-3",
        },
      ),
    );
    doc.transact(() => decideProposals(blocks, () => true, "accept"));
    const read3 = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    expect(read3.paragraphs[codeIdx]?.text).toBe("plain \\\\| w");
    expect(read3.paragraphs[slashIdx]?.text).toBe("`a` \\\\| c");
    // Verify the underlying Yjs text holds a single literal backslash before pipe (not doubled).
    const rawOf = (blockId: string) =>
      blocks
        .toArray()
        .flatMap((top) =>
          top instanceof Y.XmlElement && top.nodeName === "table"
            ? top
                .toArray()
                .flatMap((r) =>
                  r instanceof Y.XmlElement
                    ? r
                        .toArray()
                        .flatMap((c) =>
                          c instanceof Y.XmlElement
                            ? c
                                .toArray()
                                .flatMap((p) =>
                                  p instanceof Y.XmlElement && p.getAttribute("id") === blockId
                                    ? [p.toString()]
                                    : [],
                                )
                            : [],
                        )
                    : [],
                )
            : [],
        )[0] ?? "";
    expect(rawOf(read3.paragraphs[codeIdx]?.blockId ?? "")).toContain("plain \\| w");
    expect(rawOf(read3.paragraphs[slashIdx]?.blockId ?? "")).toContain("`a` \\| c");
  });

  // protects=a nested table inside a table cell is emitted only once under its outermost table (#3918); fails_when=the inner table is rendered a second time as a standalone table
  it("does not emit a table nested inside a table cell twice (#3918)", () => {
    const { doc, blocks } = userNote();
    doc.transact(() => {
      const outer = new Y.XmlElement("table");
      const outerRow = new Y.XmlElement("tableRow");
      const outerCell = new Y.XmlElement("tableCell");
      const inner = new Y.XmlElement("table");
      const innerRow = new Y.XmlElement("tableRow");
      const innerCell = new Y.XmlElement("tableCell");
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", "nested-cell-p");
      const t = new Y.XmlText();
      t.insert(0, "NestedCellText");
      p.insert(0, [t]);
      innerCell.insert(0, [p]);
      innerRow.insert(0, [innerCell]);
      inner.insert(0, [innerRow]);
      outerCell.insert(0, [inner]);
      outerRow.insert(0, [outerCell]);
      outer.insert(0, [outerRow]);
      blocks.insert(blocks.length, [outer]);
    });
    const read = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    expect(read.text.match(/NestedCellText/g)).toHaveLength(1);
  });
});
