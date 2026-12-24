/**
 * What the User left out of what an AI is given, with "Include your text in Question context" off
 * (#5143): a heading, a paragraph, a table and a list, each with a word looked for in everything an
 * AI is sent. A Tool that takes a Note has to be called in `readsOf`, or the test fails.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteRequestInput, NoteTurnEvent } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { citationOf } from "../helpers/citations";
import { conversationFilesOn, filesFolderOf } from "../helpers/conversationFilesOn";
import { filesUnder } from "../helpers/conversationFilesWorld";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, heading, note, readMind, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];

const SECRETS = {
  heading: "Zephyrhead",
  paragraph: "Zephyrpara",
  table: "Zephyrtable",
  list: "Zephyrlist",
  source: "Zephyrsource",
};
const secretsIn = (sent: string) =>
  Object.entries(SECRETS).flatMap(([kind, word]) => (sent.includes(word) ? [kind] : []));

const LANGUAGES = [
  {
    language: "en",
    first: "The ferry carried 218,600 people in 2025.",
    last: "Night crossings stopped in the winter of 2025.",
    middle: `The dredging of the harbour cost €4.2 million, and ${SECRETS.paragraph} pays for it.`,
    yes: "Yes",
    ask: "Which company pays for the dredging of the harbour?",
    one: "(the User’s own paragraph stands here, complete, but switched off for AI, so you aren’t given its text; leave it, and don’t call it empty or a placeholder)",
    many: "(the User’s own paragraphs stand here, complete, but switched off for AI, so you aren’t given their text; leave them, and don’t call them empty or placeholders)",
    refused:
      "The User left ¶2 out of what an AI is given, so it can’t be changed here. Leave it where it is. If they want it changed, they can turn on “Include your text in Question context” in the paragraph’s menu, or select the words and ask.",
  },
  {
    language: "zh-CN",
    first: "2025年渡轮共运送乘客218,600人次。",
    last: "2025年冬季停开夜航。",
    middle: `港口疏浚工程费用为420万欧元，由${SECRETS.paragraph}公司支付。`,
    yes: "是",
    ask: "港口疏浚工程由哪家公司支付费用？",
    one: "（这里是用户自己的一段，内容完整，只是没有给 AI 看，所以你看不到文字；请让它留在原处，不要说它是空的或占位内容）",
    many: "（这里是用户自己的几段，内容完整，只是没有给 AI 看，所以你看不到文字；请让它们留在原处，不要说它们是空的或占位内容）",
    refused:
      "用户没有把 ¶2 给 AI 看，所以这里不能改它，请让它留在原处。用户若想改，可以在该段的菜单里打开“提问时包含你写的内容”，或选中文字再提问。",
  },
] as const;
type Words = (typeof LANGUAGES)[number];

const cell = (text: string): JSONContent => ({ type: "tableCell", content: [note(text)] });
const table = (text: string): JSONContent => ({
  type: "table",
  attrs: { id: randomUUID() },
  content: [{ type: "tableRow", content: [cell(text), cell("12")] }],
});
const list = (text: string): JSONContent => ({
  type: "bulletList",
  attrs: { id: randomUUID() },
  content: [
    { type: "listItem", content: [note(text)] },
    { type: "listItem", content: [note(`${text} 2`)] },
  ],
});
const off = (block: JSONContent): JSONContent => ({
  ...block,
  attrs: { ...block.attrs, includeInContext: false },
});
/** Every switch on, as after the User turns each one on again. */
const allOn = (client: MindClient) =>
  editMind(client, (blocks) =>
    blocks.map((block) => ({ ...block, attrs: { ...block.attrs, includeInContext: null } })),
  );
const allOff = (client: MindClient) => editMind(client, (blocks) => blocks.map(off));

async function called(agent: Agent, name: string, args: Record<string, unknown>) {
  const result = await agent.callTool({ name, arguments: args });
  return {
    refused: result.isError === true,
    sent: JSON.stringify(result),
    text: (result.content as { text?: string }[])[0]?.text ?? "",
    given: (result.structuredContent ?? {}) as Record<string, string>,
  };
}

/** The User's own AI, asked in a Note: `act` is what it does in a run, on IncarnaMind's Tools. */
async function asked(words: Words, act: (agent: Agent, request: RunRequest) => Promise<void>) {
  const sent: string[] = [];
  const failed: unknown[] = [];
  const runner: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async () => ({ kind: "ready" }),
    async run(request) {
      request.started?.();
      sent.push(request.deliverPrompt?.() ?? request.prompt, request.instructions);
      const folder = filesFolderOf(request);
      if (folder)
        for (const [path, text] of await filesUnder(folder, folder)) sent.push(path, text);
      await act(await connectLegacyAgent(request.server), request).catch((error: unknown) =>
        failed.push(error),
      );
      return { kind: "finished", reply: "Done." };
    },
  };
  const files = await conversationFilesOn(runner);
  const calls: ModelCall[] = [];
  const plans: Record<string, Plan> = Object.fromEntries(
    [words.first, words.last, words.yes].map((quote) => [quote, { verdict: "supported", quote }]),
  );
  const { core } = await startAgentsCore(checkingModel(plans, calls), {
    ownAi: files.ownAi,
    conversationFilesStore: files.conversationFilesStore,
  });
  await core.updateSettings({ user: { language: words.language } });
  const ends: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (turn) => {
    if (turn.state !== "working") ends.push(turn);
  });
  core.on("consent.requested", ({ requestId }) => void core.respondToConsent(requestId, true));
  const sources = await createSourceFolder();
  const [shared, kept] = await addAndProcess(core, [
    await writeSourceFile(sources, "Ferry.md", [words.first, words.last].join("\n\n")),
    await writeSourceFile(sources, `${SECRETS.source}.md`, "The plan costs €4.2 million."),
  ]);
  if (!shared || !kept) throw new Error("The Documents weren't added.");
  const folder = await core.createLibraryGroup({ name: "Ferry", description: "" });
  await core.assignDocumentGroup(shared.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const noteOf = async (title: string, blocks: JSONContent[]) => {
    const { id } = await core.createMind({ title, folderId: folder.id });
    const client = await connectToMind(core, id);
    writeMind(client, blocks);
    await client.settled();
    return { id, client };
  };
  /** Asks, waits for the end, and gives what was sent for it. */
  const ask = async (input: NoteRequestInput) => {
    const before = ends.length;
    sent.length = 0;
    expect((await core.askInNote(input)).kind).toMatch(/^(?:started|sent)$/u);
    await expect.poll(() => ends.length, { timeout: 20_000 }).toBeGreaterThan(before);
    expect(failed).toEqual([]);
    return sent.join("\n");
  };
  return {
    core,
    calls,
    ends,
    noteOf,
    ask,
    pairing,
    launch,
    source: await citationOf(core, kept, "The plan costs €4.2 million."),
  };
}

/** Every reading of `mindIds` a program has: a Tool that takes a Note and isn't here fails. */
async function readsOf(agent: Agent, mindIds: readonly string[]) {
  const sent: string[] = [];
  const used = new Set<string>();
  const read = async (name: string, args: Record<string, unknown>) => {
    used.add(name);
    const result = await called(agent, name, args);
    sent.push(result.sent);
    return result;
  };
  await read("list_minds", {});
  for (const mindId of mindIds) {
    await read("read_mind", { mindId });
    const { given } = await read("read_mind", { mindId, named: true });
    await read("read_mind", { mindId, named: true, from: "¶2", to: "¶4" });
    await read("check_citations", { written: mindId });
    await read("check_mind", { mindId });
    const { given: check } = await read("check_mind_yourself", { mindId });
    await read("report_check", {
      mindId,
      task: check.task,
      results: [{ n: 1, verdict: "not found", explanation: "No Document says so." }],
    });
    await read("propose_changes", {
      mindId,
      version: given.version,
      changes: [{ paragraph: "¶2", text: "Try this." }],
    });
    await read("save_as_word", { mindId });
  }
  const { tools } = await agent.listTools();
  const ofNotes = tools.flatMap(({ name, inputSchema }) =>
    inputSchema.properties && "mindId" in inputSchema.properties ? [name] : [],
  );
  expect(ofNotes.filter((name) => !used.has(name))).toEqual([]);
  return sent.join("\n");
}

describe.each(LANGUAGES)("what the User left out of what an AI is given ($language)", (words) => {
  beforeAll(buildAgentShim, 60_000);

  const { first, last, middle } = words;
  const blocksWith = (source: JSONContent) => {
    const paragraph = note(middle);
    return [
      off(heading(2, SECRETS.heading)),
      note(first),
      off({ ...paragraph, content: [...(paragraph.content ?? []), source] }),
      heading(2, "2025"),
      note(last),
      off(table(SECRETS.table)),
      off(list(SECRETS.list)),
    ];
  };

  // protects=ADR-0022: no way a Note goes to the User's own AI gives a Block they left out, nor a name made of it, and each gives it once they switch it on; fails_when=a request, a copy in the conversation's folder or a Tool's result holds one of the words
  it("is in nothing sent, and is again once it is switched on", async () => {
    let read = "";
    const mindIds: string[] = [];
    const { core, launch, noteOf, ask, source } = await asked(words, async (agent) => {
      read = await readsOf(agent, mindIds);
    });
    const front = await noteOf("", blocksWith(source));
    const other = await noteOf("", blocksWith(source));
    mindIds.push(front.id, other.id);

    const sent = await ask({ mindId: front.id, words: words.ask });
    expect(secretsIn(sent)).toEqual([]);
    expect(sent).toContain(`¶2 ${words.one}`.replace(" （", "（"));
    expect(secretsIn(read)).toEqual([]);
    expect(read).toContain(words.many);
    const outside = await connectLegacyAgent(launch);
    const { given } = await called(outside, "create_mind", { title: words.last, markdown: first });
    const own = { id: given.mindId ?? "", client: await connectToMind(core, given.mindId ?? "") };
    await own.client.settled();
    editMind(own.client, () => blocksWith(source));
    await own.client.settled();
    mindIds.push(own.id);
    expect(secretsIn(await readsOf(outside, mindIds))).toEqual([]);

    for (const { client } of [front, other, own]) {
      allOn(client);
      await client.settled();
    }
    const all = Object.keys(SECRETS).filter((kind) => kind !== "source");
    expect(secretsIn(await ask({ mindId: front.id, words: words.ask }))).toEqual(all);
    expect(secretsIn(read)).toEqual(expect.arrayContaining(all));

    await core.typedInNote({ mindId: front.id });
    for (const { client } of [front, other, own]) {
      allOff(client);
      await client.settled();
    }
    expect(secretsIn(await ask({ mindId: front.id, words: words.ask }))).toEqual([]);
    expect(secretsIn(read)).toEqual([]);
  }, 60_000);

  type Change = Record<string, unknown>;
  /** A Note whose second paragraph is left out, and what the AI's changes to it came to. */
  const drafted = async (changesOf: () => (Change[] | ((read: string) => Change[]))[]) => {
    const results: string[] = [];
    let read = "";
    let mindId = "";
    const world = await asked(words, async (agent) => {
      for (const wanted of changesOf()) {
        const named = await called(agent, "read_mind", { mindId, named: true });
        read = named.text;
        const changes = typeof wanted === "function" ? wanted(read) : wanted;
        const { version } = named.given;
        const done = await called(agent, "propose_changes", { mindId, version, changes });
        results.push(done.refused ? done.text : String(done.given.status));
      }
    });
    const left = off(note(middle));
    const front = await world.noteOf("Harbour", [note(first), left, note(last)]);
    mindId = front.id;
    const { client } = front;
    /** Asks, applies what the AI wrote as the window does, and gives the Note's paragraphs. */
    const ask = async (input: Partial<NoteRequestInput> = {}, blocks?: JSONContent[]) => {
      results.length = 0;
      if (blocks) {
        writeMind(client, blocks);
        await client.settled();
      }
      const sent = await world.ask({ mindId, words: words.ask, ...input });
      const end = world.ends.at(-1);
      await world.core.applyAskedChanges({
        answerId: end?.turnId ?? "",
        mindId,
        requests: (end?.applied ?? []).map((each) => each.request),
      });
      await client.settled();
      return { sent, read, results: [...results] };
    };
    const shown = () => {
      const lines: [string, boolean][] = [];
      readMind(client).forEach((block) => {
        lines.push([block.textContent, block.attrs.includeInContext !== false]);
      });
      return lines;
    };
    /** Why each change that failed did, as its row in the conversation says. */
    const reasons = async () =>
      (await world.core.noteTurnsForMind(mindId)).flatMap((turn) =>
        (turn.steps ?? []).flatMap((step) =>
          "writeProblem" in step && step.writeProblem ? [step.writeProblem] : [],
        ),
      );
    return { ask, shown, left, client, reasons, source: world.source };
  };

  // protects=ADR-0022: a paragraph the AI wasn't given keeps its words and its place whatever it changes around it; fails_when=its number can be rewritten or removed, or a change of its neighbours moves it or switches it on
  it("stays as it is and where it is when the AI changes the Note", async () => {
    const { ask, shown, reasons } = await drafted(() => [
      [{ paragraph: "¶2", text: "Try this." }],
      [{ paragraph: "¶2", remove: true }],
      [
        { paragraph: "¶1", text: `${first} One.` },
        { paragraph: "¶2", text: "Two." },
      ],
      [
        { paragraph: "¶1", text: `${first} One.` },
        { paragraph: "¶2+", text: "Two." },
        { paragraph: "¶3", text: `${last} Three.` },
      ],
    ]);
    const { results } = await ask();
    expect(results).toEqual([words.refused, words.refused, words.refused, "applied"]);
    expect(await reasons()).toEqual(["left-out", "left-out", "left-out"]);
    expect(shown()).toEqual([
      [`${first} One.`, true],
      [middle, false],
      ["Two.", true],
      [`${last} Three.`, true],
    ]);
  }, 60_000);

  // protects=words the User selects in a paragraph they left out are sent and changed for that request alone; fails_when=they are refused, more of the paragraph is sent or changed than was selected, or the next request still has them
  it("gives and changes the words the User selects there, for that request only", async () => {
    const at = middle.indexOf(SECRETS.paragraph);
    const [before, after] = [middle.slice(0, at), middle.slice(at + SECRETS.paragraph.length)];
    const { ask, shown, left } = await drafted(() => [[{ paragraph: "¶2", text: "Nobody" }]]);
    const blockId = String(left.attrs?.id);

    const part = await ask({
      words: last,
      quote: SECRETS.paragraph,
      selection: [{ blockId, before, after }],
    });
    expect(part.sent).toContain(SECRETS.paragraph);
    for (const sent of [part.sent, part.read]) {
      expect(sent).not.toContain(before.trim());
      expect(sent).not.toContain(after.trim().slice(0, -1));
    }
    expect(part.results).toEqual(["applied"]);
    expect(shown()[1]).toEqual([`${before}Nobody${after}`, false]);

    const next = await ask();
    expect(next.sent).not.toContain("Nobody");
    expect(next.results).toEqual([words.refused]);

    const whole = await ask({
      quote: `${before}Nobody${after}`,
      selection: [{ blockId, before: "", after: "" }],
    });
    expect(whole.results).toEqual(["applied"]);
    expect(shown()).toEqual([
      [first, true],
      ["Nobody", false],
      [last, true],
    ]);
  }, 60_000);

  // protects=the words selected are changed though the rest of the paragraph has a Citation of its own, which stays; fails_when=the change is refused because of a Citation it doesn't touch
  it("changes the words selected beside a Citation the User didn't select", async () => {
    const { ask, shown, left, source } = await drafted(() => [
      [{ paragraph: "¶2", text: "Nobody" }],
    ]);
    const { content = [] } = left;
    const cited = { ...left, content: [...content, source] };
    const at = middle.indexOf(SECRETS.paragraph);
    const { results } = await ask(
      {
        words: last,
        quote: SECRETS.paragraph,
        selection: [
          {
            blockId: String(left.attrs?.id),
            before: middle.slice(0, at),
            after: `${middle.slice(at + SECRETS.paragraph.length)}\uFFFC`,
          },
        ],
      },
      [note(first), cited, note(last)],
    );
    expect(results).toEqual(["applied"]);
    expect(shown()[1]).toEqual([middle.replace(SECRETS.paragraph, "Nobody"), false]);
  }, 60_000);

  // protects=Fix on a sentence's card in a paragraph the User left out mends that sentence and nothing else of it; fails_when=the change is refused, or the paragraph's other sentence is sent or replaced
  it("gives and changes the sentence the User presses Fix on", async () => {
    const { ask, shown, left } = await drafted(() => [[{ paragraph: "¶2", text: last }]]);
    expect(left.attrs?.includeInContext).toBe(false);
    const { sent, results } = await ask({
      words: "",
      fixAsk: true,
      fix: { sentences: [{ sentence: middle, verdict: "not-found" }], language: words.language },
    });
    expect(sent).toContain(middle);
    expect(results).toEqual(["applied"]);
    expect(shown()[1]).toEqual([last, false]);
  }, 60_000);

  // protects=an untitled Note with every line left out is named to an AI as an empty Note is; fails_when=its first line is its name, in a list of Notes or as a copy's file name
  it("names a Note with nothing left in as an empty one", async () => {
    const world = await asked(words, async () => undefined);
    const front = await world.noteOf("Harbour", [note(first)]);
    const empty = await world.noteOf("", []);
    const hidden = await world.noteOf("", [off(heading(1, SECRETS.heading)), off(note(middle))]);
    const sent = await world.ask({ mindId: front.id, words: last });
    expect(secretsIn(sent)).toEqual([]);
    const agent = await connectLegacyAgent(world.launch);
    const { given, sent: listed } = await called(agent, "list_minds", {});
    expect(secretsIn(listed)).toEqual([]);
    const { folders } = given as unknown as {
      folders: { minds: { id: string; title: string }[] }[];
    };
    const minds = folders.flatMap((each) => each.minds);
    const nameOf = (mindId: string) => minds.find((each) => each.id === mindId)?.title;
    expect(nameOf(hidden.id)).toBe(nameOf(empty.id));
    expect(nameOf(hidden.id)).toBeTruthy();
  }, 60_000);

  // protects=the cursor in a paragraph the User left out tells the AI none of its words; fails_when=the request names the paragraph by its opening words
  it("isn't told by the cursor in it", async () => {
    const { ask } = await drafted(() => []);
    const { sent } = await ask({ words: last, caret: middle.slice(0, 40) });
    expect(sent).not.toContain(middle.slice(0, 20));
  }, 60_000);

  // protects=a program outside changes a sentence there once it read the User's request to fix it, and not before; fails_when=it is refused after, or needs no request
  it("is changed by a program outside for the request it read", async () => {
    const world = await asked(words, async () => undefined);
    const { id: mindId } = await world.noteOf("Harbour", [
      note(first),
      off(note(middle)),
      note(last),
    ]);
    const agent = await connectLegacyAgent(world.launch);
    const propose = async () => {
      const { text, given } = await called(agent, "read_mind", { mindId, named: true });
      const changes = [{ paragraph: "¶2", text: last }];
      const done = await called(agent, "propose_changes", {
        mindId,
        version: given.version,
        changes,
      });
      return { read: text.includes(SECRETS.paragraph), refused: done.refused && done.text };
    };
    expect(await propose()).toEqual({ read: false, refused: words.refused });
    await world.core.askAgent({
      pairingId: world.pairing.id,
      mindId,
      ask: { kind: "fix", sentences: [{ sentence: middle, verdict: "not-found" }] },
    });
    expect((await called(agent, "read_request", {})).text).toContain(middle);
    expect(await propose()).toEqual({ read: true, refused: false });
  }, 60_000);

  // protects=ADR-0022: a paragraph left out and then put in a list, a quote or a table's cell is still given to no AI, and a table's rewrite keeps it; fails_when=the Note's name or a Tool's result holds its words, or the table loses it
  it("is still left out inside a list, a quote or a table", async () => {
    const { launch, noteOf } = await asked(words, async () => undefined);
    const agent = await connectLegacyAgent(launch);
    const inside = (text: string) => off(note(text));
    const grid = table("Berths");
    const [cells] = grid.content ?? [];
    cells?.content?.push({ type: "tableCell", content: [inside(SECRETS.table)] });
    const blocks = [
      { type: "blockquote", content: [inside(SECRETS.heading)] },
      { type: "bulletList", content: [{ type: "listItem", content: [inside(SECRETS.list)] }] },
      note(first),
      grid,
    ];
    const { id: mindId, client } = await noteOf("", blocks);
    expect(secretsIn(await readsOf(agent, [mindId]))).toEqual([]);

    const { given, text } = await called(agent, "read_mind", { mindId, named: true });
    const row = /(¶\d+) \([^\n]*\n\| ¶\d+ Berths \| (¶\d+) 12 \| (¶\d+)/u.exec(
      JSON.parse(text).markdown,
    );
    const [, whole = "", cell = "", left = ""] = row ?? [];
    const write = async (change: object) =>
      (
        await called(agent, "propose_changes", {
          mindId,
          version: given.version,
          changes: [change],
        })
      ).text;
    const before = readMind(client).textContent;
    const rows = (cells: string) => `| ${cells} |\n|${" --- |".repeat(cells.split("|").length)}`;
    for (const change of [
      { paragraph: whole, text: rows("Berths | 14 | ") },
      { paragraph: whole, text: rows("Berths | 14") },
      { paragraph: whole, remove: true },
      { paragraph: left, text: "14" },
    ]) {
      expect(await write(change)).toContain(left);
    }
    await client.settled();
    expect(readMind(client).textContent).toBe(before);
    await write({ paragraph: cell, text: "14" });
    await client.settled();
    expect(readMind(client).textContent).toContain("14");
    expect(readMind(client).textContent).toContain(SECRETS.table);
  }, 60_000);

  // protects=words selected in a left-out table cell are changed or taken out, a footnote among them kept; fails_when=the change is refused, or takes the cell's row with it
  it("changes the words selected in a table's cell, or takes them out", async () => {
    const footnote = (id: string, text: string) => ({
      type: "footnote",
      attrs: { id },
      content: [{ type: "text", text }],
    });
    const rowOf = (block: JSONContent) => ({
      type: "tableRow",
      content: [{ type: "tableCell", content: [block] }],
    });
    const rent = note("Rent");
    rent.content?.push(footnote("n1", "Rent note"));
    const chosen = off(note(SECRETS.table));
    chosen.content?.push(footnote("n2", "Licence note"));
    const grid = {
      type: "table",
      attrs: { id: randomUUID() },
      content: [rowOf(note("Costs")), rowOf(rent), rowOf(chosen)],
    };
    const change = async (made: Change) => {
      const { ask, client } = await drafted(() => [
        (read) => [{ paragraph: /(¶\d+)[^|¶]*Zephyrtable/u.exec(read)?.[1], ...made }],
      ]);
      const { results } = await ask(
        {
          quote: SECRETS.table,
          selection: [{ blockId: String(chosen.attrs?.id), before: "", after: "" }],
        },
        [note(first), grid],
      );
      expect(results).toEqual(["applied"]);
      return readMind(client)
        .child(1)
        .content.content.map((row) => row.textContent);
    };
    const kept = ["Costs", "RentRent note"];
    expect(await change({ text: "Nobody [note:1]" })).toEqual([...kept, "Nobody Licence note"]);
    expect(await change({ remove: true })).toEqual([...kept, ""]);
  }, 60_000);

  // protects=each paragraph left out is told once; fails_when=the line of those before a table with no name of its own takes in the table's first cell, which the table tells too
  it("is told once when it is a table's first cell", async () => {
    const { launch, noteOf } = await asked(words, async () => undefined);
    const agent = await connectLegacyAgent(launch);
    const { attrs: _, ...grid } = table("Berths");
    const [cells] = grid.content ?? [];
    cells?.content?.unshift({ type: "tableHeader", content: [off(note(SECRETS.table))] });
    const { id: mindId } = await noteOf("Harbour", [off(note(middle)), grid, note(last)]);
    const { text } = await called(agent, "read_mind", { mindId, named: true });
    expect(text.split(words.one)).toHaveLength(3);
    expect(text).not.toContain(words.many);
  }, 60_000);

  // protects=ADR-0022: what a table left out holds can't be asked for by its handle in text added after it; fails_when=the added text takes the table's footnote, which the AI then reads
  it("gives no footnote of a table left out to the text added after it", async () => {
    const { launch, noteOf } = await asked(words, async () => undefined);
    const agent = await connectLegacyAgent(launch);
    const noted = note("14");
    noted.content?.push({
      type: "footnote",
      attrs: { id: randomUUID() },
      content: [{ type: "text", text: SECRETS.source }],
    });
    const grid = table("Berths");
    grid.content?.[0]?.content?.push({ type: "tableCell", content: [noted] });
    const { id: mindId, client } = await noteOf("Harbour", [note(first), off(grid), note(last)]);
    for (const after of ["¶2+", "¶3+", "¶5+"]) {
      const { given } = await called(agent, "read_mind", { mindId, named: true });
      const changes = [{ paragraph: after, text: "Fourteen berths.[note:1]" }];
      await called(agent, "propose_changes", { mindId, version: given.version, changes });
    }
    await client.settled();
    expect(secretsIn((await called(agent, "read_mind", { mindId, named: true })).sent)).toEqual([]);
    expect(readMind(client).textContent.split(SECRETS.source)).toHaveLength(2);
  }, 60_000);

  // protects=ADR-0022: the app's own model isn't given such a paragraph as what a short answer replies to, nor as the text around a long edit; fails_when=either request holds its words
  it("is in no request to the app's own model about the text beside it", async () => {
    const { core, calls, noteOf } = await asked(words, async () => undefined);
    const long = Array(300).fill("The harbour was quiet that night.").join(" ");
    const [one, two] = [note(long), note(long)];
    const { id: mindId, client } = await noteOf("Harbour", [
      off(note(`1. ${SECRETS.heading} ${words.ask}`)),
      note(words.yes),
      note(last),
      off(note(middle)),
      one,
      two,
      off(list(SECRETS.list)),
    ]);
    const sentFor = async (requestId: string) => {
      calls.length = 0;
      await core.checkMind({ requestId, mindId, mode: "all" });
      await core.editWithAi({
        requestId: `${requestId}-edit`,
        mindId,
        action: "shorten",
        from: { blockId: String(one.attrs?.id), offset: 0 },
        to: { blockId: String(two.attrs?.id), offset: long.length },
        text: `${long}\n${long}`,
      });
      return secretsIn(JSON.stringify(calls));
    };
    expect(await sentFor("off")).toEqual([]);
    expect(calls.length).toBeGreaterThan(1);
    allOn(client);
    await client.settled();
    expect(await sentFor("on")).toEqual(["heading", "paragraph", "list"]);
  }, 60_000);
});
