/**
 * A writing lands when the paragraphs it names are as the AI read them, whatever the User or
 * another AI changed elsewhere in the Note (#4392): a rewrite or removal needs its paragraph as it
 * was, an add after a paragraph needs it still there, an add at the top or the end always lands.
 */
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CALCULATED_FIGURE_NODE, CITATION_NODE, NOTE_TAB_NODE } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { pendingProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { blockedProbe } from "../helpers/conversationFilesScale";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, note, readMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { random } from "../helpers/random";

const P = [
  "Tides rise twice a day.",
  "Spring tides come at new moon.",
  "Neap tides come at the quarter moons.",
  "Ranges change through the month.",
];
const NEW = "Spring tides come twice a month.";
const TYPED = " Mostly.";
const say = (key: Parameters<typeof translate>[1]) => translate("en", key);

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
interface Answer {
  isError?: boolean;
  structuredContent?: {
    status: string;
    version: string;
    elsewhere?: string;
    waitingInNote: number;
  };
  content?: { text?: string }[];
}

async function paired(paragraphs: JSONContent[] = P.map((text) => note(text))) {
  const { core } = await startAgentsCore(replyingModel());
  const sources = await createSourceFolder();
  const tides = (
    await addAndProcess(core, [
      await writeSourceFile(sources, "Tides.md", "# Tides\n\nSpring tides come at new moon.\n"),
    ])
  )[0];
  if (!tides) throw new Error("Tides wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(tides.id, coast.id);
  await core.setAgentsEnabled(true);
  const steps: string[] = [];
  core.on("agents.noteChanged", (each) => {
    if (each.kind === "changed" && each.step) steps.push(each.step);
  });
  const connect = async (name: string) =>
    connectLegacyAgent(
      (await core.connectAgent({ name, folderIds: [coast.id], propose: true })).launch,
    );
  const agent = await connect("Claude Code");
  const mind = await core.createMind({ title: "", folderId: coast.id });
  const client = await connectToMind(core, mind.id);
  editMind(client, () => paragraphs);
  await client.settled();
  return { core, tides, agent, mindId: mind.id, client, steps, connect };
}

const read = async (agent: Agent, mindId: string) => {
  const answer = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId, named: true },
  })) as unknown as { structuredContent: { version: string; markdown: string } };
  return answer.structuredContent;
};

const propose = async (agent: Agent, mindId: string, version: string, changes: object[]) =>
  (await agent.callTool({
    name: "propose_changes",
    arguments: { mindId, version, changes },
  })) as Answer;

/** What the AI is told: applied with the line on other parts, or the refusal's words. */
const told = (answer: Answer) =>
  answer.isError
    ? { refused: answer.content?.[0]?.text }
    : {
        status: answer.structuredContent?.status,
        elsewhere: answer.structuredContent?.elsewhere,
      };

/** The Note's paragraphs as the User's window shows them, empty lines left out. */
const linesOf = (client: MindClient) => {
  const lines: string[] = [];
  readMind(client).descendants((node) => {
    if (node.isTextblock && node.textContent !== "") lines.push(node.textContent);
    return !node.isTextblock;
  });
  return lines;
};

const plain = (content: Y.XmlText) =>
  (content.toDelta() as { insert: unknown }[])
    .map((run) => (typeof run.insert === "string" ? run.insert : ""))
    .join("");

/** Types `text` into the paragraph holding `words`, at its end, as the User's typing is. */
function typeIn(client: MindClient, words: string, text: string): void {
  const visit = (parent: Y.XmlElement | Y.XmlFragment): boolean => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const content = child.get(0);
      if (content instanceof Y.XmlText && plain(content).includes(words)) {
        content.insert(content.length, text);
        return true;
      }
      if (visit(child)) return true;
    }
    return false;
  };
  if (!visit(client.blocks)) throw new Error(`No paragraph holds “${words}”.`);
}

/** Takes every word out of the paragraph holding `words`, leaving its Block, as the User's deleting does. */
function clearIn(client: MindClient, words: string): void {
  for (const child of client.blocks.toArray()) {
    const content = child instanceof Y.XmlElement ? child.get(0) : null;
    if (content instanceof Y.XmlText && plain(content).includes(words)) {
      content.delete(0, content.length);
      return;
    }
  }
  throw new Error(`No paragraph holds “${words}”.`);
}

const at = (blocks: JSONContent[], index: number, ...added: JSONContent[]) => [
  ...blocks.slice(0, index),
  ...added,
  ...blocks.slice(index),
];
const without = (blocks: JSONContent[], index: number) => blocks.filter((_, i) => i !== index);
const wordsOf = (block: JSONContent) =>
  (block.content ?? []).map((each) => each.text ?? "").join("");

describe("a writing beside the User's edits elsewhere in the Note (#4392)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  const landed = { status: "applied", elsewhere: say("agents.propose.elsewhere.user") };
  const refused = { refused: say("agents.problem.changedByUser") };
  const [P0, P1, P2, P3] = P as [string, string, string, string];
  // protects=typing, pasting, adding, removing or moving paragraphs anywhere else leaves the AI's writing to land on the paragraph it read, followed to where it is now, and the AI is told other parts changed; an edit to what it names refuses the whole call; fails_when=any edit to the Note refuses the writing, a moved paragraph is written over by number, or the User's words are overwritten
  it.each([
    {
      name: "typing in another paragraph",
      edit: (client: MindClient) => typeIn(client, P3, TYPED),
      changes: [{ paragraph: "¶2", text: NEW }],
      lines: [P0, NEW, P2, P3 + TYPED],
      answer: landed,
    },
    {
      name: "a paste of three paragraphs",
      edit: (client: MindClient) =>
        editMind(client, (blocks) => at(blocks, 3, note("One."), note("Two."), note("Three."))),
      changes: [{ paragraph: "¶2", text: NEW }],
      lines: [P0, NEW, P2, "One.", "Two.", "Three.", P3],
      answer: landed,
    },
    {
      name: "a new paragraph above, so the numbers shift",
      edit: (client: MindClient) => editMind(client, (blocks) => at(blocks, 0, note("Above."))),
      changes: [{ paragraph: "¶2", text: NEW }],
      lines: ["Above.", P0, NEW, P2, P3],
      answer: landed,
    },
    {
      name: "a paragraph removed above",
      edit: (client: MindClient) => editMind(client, (blocks) => without(blocks, 0)),
      changes: [{ paragraph: "¶2", text: NEW }],
      lines: [NEW, P2, P3],
      answer: landed,
    },
    {
      name: "two paragraphs swapped",
      edit: (client: MindClient) =>
        editMind(client, ([a, b, c, ...rest]) => [a, c, b, ...rest].filter((each) => !!each)),
      changes: [{ paragraph: "¶2", text: NEW }],
      lines: [P0, P2, NEW, P3],
      answer: landed,
    },
    {
      name: "the neighbour edited",
      edit: (client: MindClient) => typeIn(client, P2, TYPED),
      changes: [{ paragraph: "¶2", text: NEW }],
      lines: [P0, NEW, P2 + TYPED, P3],
      answer: landed,
    },
    {
      name: "the paragraph it adds after edited",
      edit: (client: MindClient) => typeIn(client, P1, TYPED),
      changes: [{ paragraph: "¶2+", text: "Added." }],
      lines: [P0, P1 + TYPED, "Added.", P2, P3],
      answer: landed,
    },
    {
      name: "the paragraph it adds after removed",
      edit: (client: MindClient) => editMind(client, (blocks) => without(blocks, 1)),
      changes: [{ paragraph: "¶2+", text: "Added." }],
      lines: [P0, P2, P3],
      answer: refused,
    },
    {
      name: "the paragraph it adds after emptied",
      edit: (client: MindClient) => clearIn(client, P1),
      changes: [{ paragraph: "¶2+", text: "Added." }],
      lines: [P0, "Added.", P2, P3],
      answer: landed,
    },
    {
      name: "the last paragraph removed, adding at the end",
      edit: (client: MindClient) => editMind(client, (blocks) => without(blocks, 3)),
      changes: [{ paragraph: "¶end+", text: "At the end." }],
      lines: [P0, P1, P2, "At the end."],
      answer: landed,
    },
    {
      name: "the first paragraph edited, adding at the top",
      edit: (client: MindClient) => typeIn(client, P0, TYPED),
      changes: [{ paragraph: "¶0+", text: "At the top." }],
      lines: ["At the top.", P0 + TYPED, P1, P2, P3],
      answer: landed,
    },
    {
      name: "the rewritten paragraph edited",
      edit: (client: MindClient) => typeIn(client, P1, TYPED),
      changes: [{ paragraph: "¶2", text: NEW }],
      lines: [P0, P1 + TYPED, P2, P3],
      answer: refused,
    },
    {
      name: "the removed paragraph edited",
      edit: (client: MindClient) => typeIn(client, P1, TYPED),
      changes: [{ paragraph: "¶2", remove: true }],
      lines: [P0, P1 + TYPED, P2, P3],
      answer: refused,
    },
    {
      name: "one of two rewritten paragraphs edited, so nothing lands by half",
      edit: (client: MindClient) => typeIn(client, P2, TYPED),
      changes: [
        { paragraph: "¶2", text: NEW },
        { paragraph: "¶3", text: "Neap tides are weaker." },
      ],
      lines: [P0, P1, P2 + TYPED, P3],
      answer: refused,
    },
  ])("$name", async ({ edit, changes, lines, answer }) => {
    const { agent, mindId, client } = await paired();
    const { version } = await read(agent, mindId);
    edit(client);
    await client.settled();
    expect(told(await propose(agent, mindId, version, changes))).toEqual(answer);
    await expect.poll(() => linesOf(client)).toEqual(lines);
    expect(pendingProposals(client.blocks)).toEqual([]);
  });

  // protects=a Figure the AI read is part of its paragraph: a removal built before the Figure changed is refused, though the User also typed elsewhere; fails_when=the removal takes out a Figure the AI never read
  it("refuses removing a paragraph whose Figure changed since the AI read it", async () => {
    const figure = (value: number): JSONContent => ({
      type: CALCULATED_FIGURE_NODE,
      attrs: { id: "rise", figure: { id: "fig-rise", value, shown: value.toFixed(1) } },
    });
    const rise = (value: number) => [
      { type: "text", text: "Spring tides rise " },
      figure(value),
      { type: "text", text: " metres." },
    ];
    const { agent, mindId, client } = await paired([
      note(P0),
      { ...note(""), content: rise(15) },
      note(P3),
    ]);
    const { version } = await read(agent, mindId);
    editMind(client, (blocks) =>
      blocks.map((block, index) => (index === 1 ? { ...block, content: rise(28) } : block)),
    );
    typeIn(client, P3, TYPED);
    await client.settled();
    const answer = await propose(agent, mindId, version, [{ paragraph: "¶2", remove: true }]);
    expect(told(answer)).toEqual(refused);
    const figures: unknown[] = [];
    readMind(client).descendants((node) => {
      if (node.type.name === CALCULATED_FIGURE_NODE) figures.push(node.attrs.figure);
    });
    expect(figures).toEqual([{ id: "fig-rise", value: 28, shown: "28.0" }]);
  });

  // protects=typing in a second window is the User's edit like any other: the writing lands beside it; fails_when=a second window's typing refuses the writing or is lost
  it("lands beside typing in a second window", async () => {
    const { core, agent, mindId, client } = await paired();
    const { version } = await read(agent, mindId);
    const second = await connectToMind(core, mindId);
    typeIn(second, P3, TYPED);
    await second.settled();
    expect(told(await propose(agent, mindId, version, [{ paragraph: "¶2", text: NEW }]))).toEqual(
      landed,
    );
    await expect.poll(() => linesOf(client)).toEqual([P0, NEW, P2, P3 + TYPED]);
    await expect.poll(() => linesOf(second)).toEqual([P0, NEW, P2, P3 + TYPED]);
  });

  // protects=another AI's change elsewhere leaves this AI's writing to land and says another AI changed other parts, and its change to the paragraph this AI rewrites refuses it, naming the other AI; fails_when=another AI's change anywhere refuses the writing, or the refusal blames the User
  it("lands beside another AI's change, and is refused by one to its own paragraph", async () => {
    const { agent, mindId, client, connect } = await paired();
    const other = await connect("Codex");
    const { version } = await read(agent, mindId);
    const theirs = await read(other, mindId);
    expect(
      told(await propose(other, mindId, theirs.version, [{ paragraph: "¶4", text: "Codex." }])),
    ).toMatchObject({ status: "applied" });
    expect(told(await propose(agent, mindId, version, [{ paragraph: "¶2", text: NEW }]))).toEqual({
      status: "applied",
      elsewhere: say("agents.propose.elsewhere.agent"),
    });
    await expect.poll(() => linesOf(client)).toEqual([P0, NEW, P2, "Codex."]);

    const again = await read(agent, mindId);
    const next = await read(other, mindId);
    await propose(other, mindId, next.version, [{ paragraph: "¶3", text: "Codex again." }]);
    expect(
      told(await propose(agent, mindId, again.version, [{ paragraph: "¶3", text: "Mine." }])),
    ).toEqual({ refused: say("agents.problem.changedByAnotherAgent") });
    expect(linesOf(client).join("\n")).not.toContain("Mine.");
  });

  // protects=a change of another AI's still waiting in the Note leaves this AI's writing elsewhere to land and keeps the waiting change as it was; fails_when=the waiting change refuses the writing or is taken back
  it("lands beside another AI's change that waits for the User", async () => {
    const { agent, mindId, client, connect } = await paired();
    const other = await connect("Codex");
    const { version } = await read(agent, mindId);
    const theirs = await read(other, mindId);
    const waits = await propose(other, mindId, theirs.version, [
      { paragraph: "¶1", text: "Codex one." },
      { paragraph: "¶3", text: "Codex three." },
      { paragraph: "¶4", text: "Codex four." },
    ]);
    expect(waits.structuredContent?.status).toBe("waiting");
    const waiting = pendingProposals(client.blocks).length;
    expect(waiting).toBeGreaterThan(0);
    const mine = await propose(agent, mindId, version, [{ paragraph: "¶2", text: NEW }]);
    expect(told(mine)).toMatchObject({ status: "applied" });
    expect(told(mine).elsewhere).toBeDefined();
    await expect.poll(() => linesOf(client)).toContain(NEW);
    expect(pendingProposals(client.blocks)).toHaveLength(waiting);
  });

  // protects=a Check finishing changes a Citation's mark in the paragraph the AI rewrites, not its words, so the writing still lands; fails_when=a Citation's check state refuses a rewrite of its paragraph
  it("lands on a paragraph whose Citation's mark a Check changed", async () => {
    const citation = (tidesId: string) => ({
      type: CITATION_NODE,
      attrs: {
        id: "c1",
        passageId: "passage-tides",
        documentId: tidesId,
        documentName: "Tides",
        contentHash: "hash-tides",
        quote: P1,
        check: "pending",
      },
    });
    const { tides, agent, mindId, client } = await paired();
    editMind(client, ([a, b, ...rest]) => [
      a ?? note(P0),
      { ...(b ?? note(P1)), content: [{ type: "text", text: `${P1} ` }, citation(tides.id)] },
      ...rest,
    ]);
    await client.settled();
    const { version } = await read(agent, mindId);
    client.doc.transact(() => {
      const paragraph = client.blocks.get(1) as Y.XmlElement;
      const mark = paragraph.toArray().find((each) => each instanceof Y.XmlElement);
      if (!(mark instanceof Y.XmlElement)) throw new Error("No Citation.");
      mark.setAttribute("check", "found");
    });
    await client.settled();
    expect(told(await propose(agent, mindId, version, [{ paragraph: "¶2", text: NEW }]))).toEqual({
      status: "applied",
    });
    await expect.poll(() => linesOf(client)).toEqual([P0, NEW, P2, P3]);
  });

  // protects=several calls in a row each land beside the User's edits when built on the version the last call returned, while a call built on the version before the AI's own last write stays refused, so a retried call never lands twice; fails_when=the second call is refused for typing elsewhere, or a retry adds its text twice
  it("lands several calls in a row beside the User's typing, and refuses one built before its own write", async () => {
    const { agent, mindId, client } = await paired();
    const { version } = await read(agent, mindId);
    const first = await propose(agent, mindId, version, [{ paragraph: "¶1", text: "First." }]);
    expect(told(first)).toEqual({ status: "applied" });
    typeIn(client, P3, TYPED);
    await client.settled();
    const second = await propose(agent, mindId, first.structuredContent?.version ?? "", [
      { paragraph: "¶2", text: NEW },
    ]);
    expect(told(second)).toEqual(landed);
    expect(
      told(await propose(agent, mindId, version, [{ paragraph: "¶end+", text: "Again." }])),
    ).toEqual({ refused: say("agents.problem.changedByYou") });
    await expect.poll(() => linesOf(client)).toEqual(["First.", NEW, P2, P3 + TYPED]);
  });

  // protects=Undo takes back the AI's writing in one step and leaves what the User typed before and after it landed; fails_when=Undo takes back the User's typing or leaves part of the writing
  it("is taken back by one Undo, leaving the User's typing before and after it", async () => {
    const { core, agent, mindId, client, steps } = await paired();
    const { version } = await read(agent, mindId);
    typeIn(client, P3, " Before.");
    await client.settled();
    await propose(agent, mindId, version, [{ paragraph: "¶2", text: NEW }]);
    await expect.poll(() => linesOf(client)).toContain(NEW);
    typeIn(client, P0, " After.");
    await client.settled();
    expect(steps).toHaveLength(1);
    expect(await core.undoAgentChange(steps[0] ?? "")).toBe("done");
    await expect.poll(() => linesOf(client)).toEqual([`${P0} After.`, P1, P2, `${P3} Before.`]);
  });
});

/** A Note of a paragraph and two 2-by-2 tables, each cell named by its words. */
const cell = (words: string): JSONContent => ({
  type: "tableCell",
  attrs: { colspan: 1, rowspan: 1 },
  content: [note(words)],
});
const table = (...rows: [string, string][]): JSONContent => ({
  type: "table",
  attrs: { id: crypto.randomUUID() },
  content: rows.map(([a, b]) => ({ type: "tableRow", content: [cell(a), cell(b)] })),
});
const TABLES = [
  note("Figures follow."),
  table(["Licence", "1,150"], ["Payback", "14 months"]),
  table(["Berths", "12"], ["Cranes", "4"]),
];

describe("a writing in a table beside the User's edits (#4392)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  const nameOf = (markdown: string, words: string) =>
    `¶${new RegExp(`¶(\\d+) ${words}`).exec(markdown)?.[1]}`;
  const tableName = (markdown: string, firstCell: string) => {
    const lines = markdown.split("\n");
    const row = lines.findIndex((line) => line.includes(` ${firstCell} |`));
    return /^¶\d+/.exec(lines[row - 1] ?? "")?.[0] ?? "";
  };

  // protects=a cell is a paragraph of its own: a cell's rewrite lands beside an edit to another cell, in its table or another, while a rewrite of the whole table needs every cell as the AI read it; fails_when=any cell edit refuses every writing in the Note, or a whole-table rewrite overwrites a cell the User changed
  it.each([
    { target: "the cell Licence", typed: "Cranes", lands: true },
    { target: "the cell Licence", typed: "Payback", lands: true },
    { target: "the table holding Licence", typed: "Cranes", lands: true },
    { target: "the table holding Licence", typed: "Payback", lands: false },
  ])("$target, with $typed edited", async ({ target, typed, lands }) => {
    const { agent, mindId, client } = await paired(TABLES);
    const { version, markdown } = await read(agent, mindId);
    const paragraph = target.startsWith("the cell")
      ? nameOf(markdown, "Licence")
      : tableName(markdown, "Licence");
    const text = target.startsWith("the cell")
      ? "1,200"
      : "| Licence | 1,200 |\n| --- | --- |\n| Payback | 14 months |";
    typeIn(client, typed, "!");
    await client.settled();
    const answer = told(await propose(agent, mindId, version, [{ paragraph, text }]));
    expect(answer).toEqual(
      lands
        ? { status: "applied", elsewhere: say("agents.propose.elsewhere.user") }
        : { refused: say("agents.problem.changedByUser") },
    );
    await expect.poll(() => linesOf(client)).toContain(`${typed}!`);
    expect(linesOf(client).includes("1,200")).toBe(lands);
  });

  // protects=a table sent under one cell's name rewrites its other cells too, so it needs them as the AI read them, while one cell's words still land beside an edit to another cell; fails_when=a table or its rows sent under a cell's name write over another cell the User changed
  it.each([
    { sent: "| Licence | 1,200 |\n| --- | --- |\n| Payback | 14 months |", typed: "14 months" },
    { sent: "Licence | 1,200\nPayback | 14 months", typed: "14 months" },
    { sent: "| Licence | 1,200 |", typed: "1,150" },
  ])("$sent under the cell Licence, with $typed edited", async ({ sent, typed }) => {
    const { agent, mindId, client } = await paired(TABLES);
    const { version, markdown } = await read(agent, mindId);
    typeIn(client, typed, "!");
    await client.settled();
    const answer = told(
      await propose(agent, mindId, version, [
        { paragraph: nameOf(markdown, "Licence"), text: sent },
      ]),
    );
    expect(answer).toEqual({ refused: say("agents.problem.changedByUser") });
    await client.settled();
    expect(linesOf(client)).toContain(`${typed}!`);
    expect(linesOf(client)).not.toContain("1,200");
  });

  it("a table sent under a cell's name lands beside an edit to another table", async () => {
    const { agent, mindId, client } = await paired(TABLES);
    const { version, markdown } = await read(agent, mindId);
    typeIn(client, "Cranes", "!");
    await client.settled();
    const answer = told(
      await propose(agent, mindId, version, [
        {
          paragraph: nameOf(markdown, "Licence"),
          text: "| Licence | 1,200 |\n| --- | --- |\n| Payback | 14 months |",
        },
      ]),
    );
    expect(answer).toEqual({
      status: "applied",
      elsewhere: say("agents.propose.elsewhere.user"),
    });
    await expect.poll(() => linesOf(client)).toContain("1,200");
    expect(linesOf(client)).toContain("Cranes!");
  });

  // protects=an add after a paragraph the User emptied that follows a tab's start or a table is refused, never written into the other tab or into the table; fails_when=the add lands in the tab before or in the table's rows
  it.each([
    {
      where: "the first paragraph of a tab",
      blocks: [
        note("Overview words."),
        { type: NOTE_TAB_NODE, attrs: { id: crypto.randomUUID(), title: "Forecast" } },
        note("Forecast words."),
        note("More forecast."),
      ],
      emptied: "Forecast words.",
    },
    {
      where: "the Note's first paragraph, before a tab",
      blocks: [
        note("Overview words."),
        { type: NOTE_TAB_NODE, attrs: { id: crypto.randomUUID(), title: "Forecast" } },
        note("Forecast words."),
      ],
      emptied: "Overview words.",
    },
    {
      where: "a paragraph after a table",
      blocks: [
        note("Figures follow."),
        table(["Item", "Amount"], ["Rent", "1,000"]),
        note("After the table."),
      ],
      emptied: "After the table.",
    },
  ])("refuses an add after $where the User emptied", async ({ blocks, emptied }) => {
    const { agent, mindId, client } = await paired(blocks);
    const { version, markdown } = await read(agent, mindId);
    const before = linesOf(client);
    clearIn(client, emptied);
    await client.settled();
    const answer = await propose(agent, mindId, version, [
      {
        paragraph: `${nameOf(markdown, emptied)}+`,
        text: "| Item | Amount |\n| --- | --- |\n| Fees | 20 |",
      },
    ]);
    expect(told(answer)).toEqual({ refused: say("agents.problem.changedByUser") });
    expect(linesOf(client)).toEqual(before.filter((line) => line !== emptied));
  });
});

describe("User edits at random points while writings land (#4392)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=over random sequences of User typing, new and removed paragraphs, and writings built on the version the AI last read, every character the User typed and kept is still in the Note, and most writings land; fails_when=a writing lands over a paragraph the User changed after the AI read it, or every edit refuses the writing
  it.each([11, 4392, 20261217])(
    "seed %i: User characters lost is 0",
    async (seed) => {
      const rand = random(seed);
      const int = (from: number, to: number) => from + Math.floor(rand.next() * (to - from + 1));
      const { agent, mindId, client } = await paired(
        Array.from({ length: 12 }, (_, i) => note(`Paragraph ${i + 1}.`)),
      );
      const kept = new Set<string>();
      let typedCount = 0;
      let landings = 0;
      let refusals = 0;
      for (let round = 0; round < 30; round += 1) {
        const { version } = await read(agent, mindId);
        const shown = linesOf(client);
        for (let edits = int(0, 3); edits > 0; edits -= 1) {
          const lines = linesOf(client);
          const pick = lines[int(0, lines.length - 1)] ?? "";
          typedCount += 1;
          const typed = ` ‹u${typedCount}›`;
          const kind = rand.pick(["type", "type", "add", "remove"] as const);
          if (kind === "type" && pick) {
            typeIn(client, pick, typed);
            kept.add(typed.trim());
          } else if (kind === "add") {
            editMind(client, (blocks) => at(blocks, int(0, blocks.length), note(typed.trim())));
            kept.add(typed.trim());
          } else if (lines.length > 3) {
            editMind(client, (blocks) => blocks.filter((block) => wordsOf(block) !== pick));
            for (const each of kept) if (pick.includes(each)) kept.delete(each);
          }
        }
        await client.settled();
        const n = int(1, shown.length);
        const text = `AI ${round}.`;
        const change = rand.pick([
          { paragraph: `¶${n}`, text },
          { paragraph: `¶${n}`, remove: true },
          { paragraph: `¶${n}+`, text },
          { paragraph: "¶end+", text },
          { paragraph: "¶0+", text },
        ]);
        if ("remove" in change && shown.length <= 4) continue;
        const answer = await propose(agent, mindId, version, [change]);
        if (answer.isError) refusals += 1;
        else landings += 1;
        // Words the AI read in the paragraph it rewrote or removed were its to change.
        if (!answer.isError && !change.paragraph.endsWith("+")) {
          for (const each of kept) if (shown[n - 1]?.includes(each)) kept.delete(each);
        }
        const now = linesOf(client).join("\n");
        expect([...kept].filter((each) => !now.includes(each))).toEqual([]);
      }
      expect(landings).toBeGreaterThan(refusals);
    },
    120_000,
  );
});

describe("the cost of a landing beside the User's edits (#4392)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=on a 500-paragraph Note a writing lands beside the User's typing, and the longest block it holds the app is logged for the speed record; fails_when=a writing beside an edit elsewhere is refused
  it("lands beside the User's typing on a 500-paragraph Note", async () => {
    const { agent, mindId, client } = await paired(
      Array.from({ length: 500 }, (_, i) => note(`Paragraph ${i + 1} of the long report.`)),
    );
    const probe = blockedProbe();
    const blockedMs: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      const { version } = await read(agent, mindId);
      typeIn(client, "Paragraph 499 ", "!");
      await client.settled();
      probe.start();
      const answer = await propose(agent, mindId, version, [
        { paragraph: `¶${10 + run}`, text: `Rewritten ${run}.` },
      ]);
      blockedMs.push(Math.round(probe.stopMs()));
      expect(told(answer)).toMatchObject({ status: "applied" });
    }
    await client.settled();
    const lines = linesOf(client);
    expect(lines.slice(9, 14)).toEqual([0, 1, 2, 3, 4].map((run) => `Rewritten ${run}.`));
    expect(lines[498]).toBe("Paragraph 499 of the long report.!!!!!");
    console.log(`[writing-beside-edits] ${JSON.stringify({ paragraphs: 500, blockedMs })}`);
  }, 120_000);
});
