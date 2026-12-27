/**
 * An agent given Not in a Folder writes and checks its own Note there (#3364): a new User has
 * no Folder, so their AI starts from the Documents in none. Through the shim the app ships, with
 * the MCP SDK's own client, as Claude Code or Codex call it. The agent reaches the Notes in no
 * Folder that it wrote itself and no other, and nothing of a Document outside what it was given.
 */
import { resolve } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import { MIND_WRITER_FIELD, NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { checkedWith, claimCheckShown } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { appendParagraph, connectToMind, removeCreatedTitle } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon.",
  "",
  "The range of a spring tide is the largest of the month.",
].join("\n");
const BUDGET = "# Budget\n\nThe harbour budget sets aside money for dredging the channel.\n";

const BOARD = [
  "# Harbour board",
  "",
  "Neap tides have the largest range of the month, the harbour board found.",
].join("\n");

const SPRING = "Spring tides come twice in every month.";
const NEAP = "Neap tides have the largest range of the month.";
const NOTE = [SPRING, NEAP].join("\n\n");

const PLANS: Record<string, Plan> = {
  [SPRING]: { verdict: "supported", quote: "Spring tides happen twice a month" },
  [NEAP]: {
    verdict: "contradicted",
    quote: "The range of a spring tide is the largest of the month.",
    says: "Tides says the spring tide's range is the largest.",
  },
};

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Listed {
  folders: {
    id: string;
    name: string;
    documents: number;
    documentList: { id: string; name: string; kind: string }[];
    minds: { id: string }[];
  }[];
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

function refusal(result: unknown): string {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
}

/** A fresh profile: no Folder and no Document, connecting agents on. */
const EXAMPLES = resolve(__dirname, "../../resources/examples");

async function fresh(
  calls: ModelCall[] = [],
  language: "en" | "zh-CN" = "en",
  examples = false,
  held?: { until: Promise<void>; arrived: number },
) {
  const model = checkingModel(PLANS, calls);
  if (held) {
    // Every request waits for `held.until`: a test does something while the check is under way.
    const generate = model.doGenerate.bind(model);
    const stream = model.doStream.bind(model);
    model.doGenerate = async (options) => {
      held.arrived++;
      await held.until;
      return generate(options);
    };
    model.doStream = async (options) => {
      held.arrived++;
      await held.until;
      return stream(options);
    };
  }
  const started = await startAgentsCore(model, examples ? { paths: { examples: EXAMPLES } } : {});
  const { core } = started;
  if (language !== "en") await core.updateSettings({ user: { language } });
  await core.setAgentsEnabled(true);
  const sources = await createSourceFolder();
  const add = async (name: string, text: string) => {
    const [added] = await addAndProcess(core, [await writeSourceFile(sources, name, text)]);
    if (!added) throw new Error(`${name} wasn't added.`);
    return added;
  };
  const connect = async (folderIds: string[], name = "Claude Code", propose = true) => {
    const { launch, pairing } = await core.connectAgent({ name, folderIds, propose });
    return { agent: await connectLegacyAgent(launch), pairing };
  };
  return { ...started, core, add, connect, calls };
}

const write = async (agent: Agent, title = "Tide summary", markdown = NOTE) =>
  structured<{ mindId: string; folder: string }>(
    await agent.callTool({ name: "create_mind", arguments: { title, markdown } }),
  );

const list = async (agent: Agent) =>
  structured<Listed>(await agent.callTool({ name: "list_minds", arguments: {} })).folders;

/** A Citation of `quote`, which the Documents the agent reads hold word for word. */
async function cited(agent: Agent, quote: string): Promise<string> {
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "spring tides range" } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote })) },
    }),
  );
  const found = citations.find((each) => each.cite !== null)?.cite;
  if (!found) throw new Error(`No Passage holds “${quote}”.`);
  return found;
}

/** Each marked sentence of the Note as the window shows it, with whose check it is. */
async function marks(core: Core, mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  return claimSpans(readMind(client), null).map((span) => ({
    text: span.sentence.text,
    state: claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId: null,
      scope: null,
    }).state,
    by: checkedWith(span.check)?.models.map((model) => model.modelId ?? model.agent ?? null) ?? [],
  }));
}

describe("an agent given Not in a Folder writes and checks its own Note there (#3364)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a new User with no Folder connects their AI and has it write and check a Note on day one; fails_when=connecting needs a Folder, create_mind needs a Folder, or check_mind_yourself refuses a Note in no Folder
  it("connects with no Document, writes a Note in no Folder and checks it against the Documents added since", async () => {
    const { core, add, calls } = await fresh();
    expect((await core.getLibrary()).groups).toEqual([]);
    expect(await core.listDocuments()).toEqual([]);
    // As the connect dialog sends it with nothing to read yet.
    const { pairing } = await core.setUpAgent({
      client: "other",
      folderIds: [NOT_IN_A_FOLDER_ID],
      name: "Claude Code",
      propose: true,
    });
    expect(pairing.folderIds).toEqual([NOT_IN_A_FOLDER_ID]);
    const { launch } = await core.connectAgent({
      name: "Codex",
      folderIds: [NOT_IN_A_FOLDER_ID],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    await add("Tides.md", TIDES);

    const made = await write(agent);
    await removeCreatedTitle(core, made.mindId, "Tide summary");
    expect(made.folder).toBe("");
    const mind = (await core.listMinds()).find((each) => each.id === made.mindId);
    expect(mind?.folderId).toBeNull();
    expect((await list(agent)).find((each) => each.id === NOT_IN_A_FOLDER_ID)).toMatchObject({
      documents: 1,
      minds: [{ id: made.mindId }],
    });
    const read = structured<{ markdown: string; folder: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId } }),
    );
    expect(read.markdown).toContain(SPRING);

    const given = structured<{ task: string; how: string; sentences: { text: string }[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: made.mindId } }),
    );
    expect(given.sentences.map((each) => each.text)).toEqual([SPRING, NEAP]);
    // A Note in no Folder is judged from all the agent reads: no Folder to name in its search.
    expect(given.how).not.toContain("folderIds");
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    const reported = structured<{ marked: number; next: string | null }>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: made.mindId,
          task: given.task,
          results: [
            { n: 1, verdict: "supported", cites: [twice] },
            { n: 2, verdict: "contradicted", cites: [largest] },
          ],
        },
      }),
    );
    expect(reported).toMatchObject({
      marked: 2,
      next: translate("en", "agents.check.counted"),
      counts: { canBeCited: 1, needLook: 1 },
    });
    expect(await marks(core, made.mindId)).toEqual([
      { text: SPRING, state: "supported", by: ["Codex"] },
      { text: NEAP, state: "contradicted", by: ["Codex"] },
    ]);
    expect(calls).toEqual([]);

    // Its changes to its own Note apply at once, as in a Folder (#3371).
    const named = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId, named: true } }),
    );
    const proposed = structured<{ status: string; waiting: number }>(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: made.mindId,
          version: named.version,
          changes: [{ paragraph: "¶2+", text: "Neap tides come between them." }],
        },
      }),
    );
    expect(proposed).toMatchObject({ status: "applied", waiting: 0 });
  });

  // protects=IncarnaMind's own check, started by the agent, reads only what the agent may read; fails_when=check_mind refuses a Note in no Folder or checks it against Documents the agent wasn't given
  it("has IncarnaMind's own check of its Note in no Folder run on the User's model", async () => {
    const calls: ModelCall[] = [];
    const { add, connect } = await fresh(calls);
    await add("Tides.md", TIDES);
    const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
    const made = await write(agent);
    const checked = structured<{
      status: string;
      supported?: number;
      needLook?: number;
      canBeCited?: number;
    }>(await agent.callTool({ name: "check_mind", arguments: { mindId: made.mindId } }));
    expect(checked).toMatchObject({ status: "checked", canBeCited: 1, needLook: 1 });
    expect(checked.supported).toBeUndefined();
  });

  // protects=the User's own Notes in no Folder, and another agent's, stay out of an agent's reach; fails_when=Not in a Folder lets an agent list, read, change or check a Note it didn't write
  it("can't list, read, change or check a Note in no Folder that it didn't write", async () => {
    const { core, add, connect } = await fresh();
    await add("Tides.md", TIDES);
    const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
    const { agent: other } = await connect([NOT_IN_A_FOLDER_ID], "Cursor");
    const theirs = await write(other, "Cursor's summary");
    const mine = await core.createMind({ title: "My own plans" });
    const own = await write(agent);

    expect((await list(agent)).flatMap((each) => each.minds.map((listed) => listed.id))).toEqual([
      own.mindId,
    ]);
    for (const mindId of [theirs.mindId, mine.id]) {
      for (const [name, args] of [
        ["read_mind", { mindId }],
        ["read_mind", { mindId, named: true }],
        ["propose_changes", { mindId, version: "v", changes: [{ paragraph: "¶1", text: "x" }] }],
        ["check_mind_yourself", { mindId }],
        ["check_mind", { mindId }],
      ] as const) {
        expect(
          refusal(await agent.callTool({ name, arguments: args })),
          `${name} of ${mindId}`,
        ).toBe(
          `No such passage, Document, note or Citation in the Folders shared with this agent. ${translate("en", "agents.notShared")}`,
        );
      }
    }
  });

  // protects=a Note the User copied from the agent's is the User's: what they add to it never reaches the agent; fails_when=the copied writer record lets the agent list, read, change or check the copy
  it("can't reach a copy the User made of its Note, nor what they wrote in it", async () => {
    const { core, add, connect } = await fresh();
    await add("Tides.md", TIDES);
    const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
    const own = await write(agent);
    const copy = await core.duplicateMind(own.mindId);
    expect(copy.folderId).toBeNull();
    const client = await connectToMind(core, copy.id);
    appendParagraph(client, "My private plans for the harbour sale.");
    await client.settled();

    expect((await list(agent)).flatMap((each) => each.minds.map((listed) => listed.id))).toEqual([
      own.mindId,
    ]);
    for (const [name, args] of [
      ["read_mind", { mindId: copy.id }],
      ["read_mind", { mindId: copy.id, named: true }],
      [
        "propose_changes",
        { mindId: copy.id, version: "v", changes: [{ paragraph: "¶1", text: "x" }] },
      ],
      ["check_mind_yourself", { mindId: copy.id }],
      ["check_mind", { mindId: copy.id }],
    ] as const) {
      const said = refusal(await agent.callTool({ name, arguments: args }));
      expect(said, name).toBe(
        `No such passage, Document, note or Citation in the Folders shared with this agent. ${translate("en", "agents.notShared")}`,
      );
    }
    const read = structured<{ markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: own.mindId } }),
    );
    expect(read.markdown).not.toContain("private plans");
  });

  // protects=a Note an agent wrote before its record named the Note stays the agent's, and only that Note; fails_when=such a Note is lost to its agent, or a copy of it counts as the agent's
  it("counts a record that names no Note for the Note itself, never for a copy of it", async () => {
    const { core, add, connect } = await fresh();
    await add("Tides.md", TIDES);
    const { agent, pairing } = await connect([NOT_IN_A_FOLDER_ID]);
    const older = await core.createMind({ title: "Older summary" });
    const client = await connectToMind(core, older.id);
    client.doc.getMap<unknown>(MIND_WRITER_FIELD).set("agent", {
      source: "outside-agent",
      agent: pairing.name,
      pairingId: pairing.id,
      createdAt: older.createdAt,
    });
    appendParagraph(client, SPRING);
    await client.settled();
    const copy = await core.duplicateMind(older.id);

    expect((await list(agent)).flatMap((each) => each.minds.map((listed) => listed.id))).toEqual([
      older.id,
    ]);
    structured(await agent.callTool({ name: "read_mind", arguments: { mindId: older.id } }));
    expect(
      refusal(await agent.callTool({ name: "read_mind", arguments: { mindId: copy.id } })),
    ).toMatch(/No such passage/);
  });

  // protects=Documents in a Folder the agent wasn't given stay unknown to it, through a list, a check task or a refusal; fails_when=a count, a name or a passage of such a Document reaches the agent
  it("learns nothing of a Document in a Folder it wasn't given", async () => {
    const calls: ModelCall[] = [];
    const { core, add, connect } = await fresh(calls);
    await add("Tides.md", TIDES);
    const budget = await add("Budget.md", BUDGET);
    const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
    const made = await write(agent);
    const finance = await core.createLibraryGroup({ name: "Finance", description: "Money." });
    await core.assignDocumentGroup(budget.id, finance.id);

    const tides = (await core.listDocuments()).find((each) => each.id !== budget.id);
    expect(await list(agent)).toEqual([
      expect.objectContaining({
        id: NOT_IN_A_FOLDER_ID,
        documents: 1,
        documentList: [{ id: tides?.id, name: "Tides", kind: "markdown" }],
      }),
    ]);
    const { passages } = structured<{ passages: { documentId: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: "harbour budget dredging" } }),
    );
    expect(passages.map((each) => each.documentId)).not.toContain(budget.id);
    expect(
      refusal(
        await agent.callTool({ name: "read_passages", arguments: { documentId: budget.id } }),
      ),
    ).not.toMatch(/Budget|Finance/);
    // A Note in no Folder with no chosen scope checks against everything the agent was given
    // (Tides only, #4292): Budget and Finance stay completely outside the check and never leak.
    for (const name of ["check_mind_yourself", "check_mind"] as const) {
      const result = structured<Record<string, unknown>>(
        await agent.callTool({ name, arguments: { mindId: made.mindId } }),
      );
      const text = JSON.stringify(result);
      expect(text).not.toMatch(/Budget|Finance|dredging/);
      expect(text).not.toContain(budget.id);
    }
    expect(JSON.stringify(calls)).not.toMatch(/Budget|Finance|dredging/);
    expect(
      refusal(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Money", markdown: "Money.", folderId: finance.id },
        }),
      ),
    ).toBe("That Folder isn’t shared with this agent. Share more in Settings → AI.");
  });

  // protects=an agent sees which Documents it may read, by name and kind, as IncarnaMind's own check does (#3363), and never one outside its reach; fails_when=a list names a Document of a Folder it wasn't given, or none of those it may read
  it("lists the Documents it may read, by name and kind, and none it may not", async () => {
    const { core, add, connect } = await fresh();
    const tides = await add("Tides.md", TIDES);
    const budget = await add("Budget.md", BUDGET);
    const finance = await core.createLibraryGroup({ name: "Finance", description: "Money." });
    await core.assignDocumentGroup(budget.id, finance.id);
    const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
    const { agent: accountant } = await connect([finance.id], "Cursor");

    const everything = JSON.stringify(await list(agent));
    expect(await list(agent)).toEqual([
      expect.objectContaining({
        documents: 1,
        documentList: [{ id: tides.id, name: "Tides", kind: "markdown" }],
      }),
    ]);
    expect(everything).not.toContain(budget.id);
    expect(everything).not.toContain("Budget");
    expect(await list(accountant)).toEqual([
      expect.objectContaining({
        id: finance.id,
        documentList: [{ id: budget.id, name: "Budget", kind: "markdown" }],
      }),
    ]);
  });

  // protects=the app's own example is not the User's Documents, so an agent given Not in a Folder neither lists nor reads it, and still checks its Note against the User's own; fails_when=an agent summarises the example as the User's, or its Note's check is refused because of the example
  it("leaves the app's own examples out of Not in a Folder", async () => {
    const { core, add, connect } = await fresh([], "en", true);
    const made = await core.createExamples();
    const examples = await vi.waitFor(
      async () => {
        const read = await core.listDocuments({ linkedFolderId: made.linkedFolderId ?? "" });
        expect(read.length).toBeGreaterThan(0);
        expect(read.every((each) => each.status === "ready")).toBe(true);
        return read;
      },
      { timeout: 30_000 },
    );
    const tides = await add("Tides.md", TIDES);
    const { agent } = await connect([NOT_IN_A_FOLDER_ID]);

    expect(await list(agent)).toEqual([
      expect.objectContaining({
        documents: 1,
        documentList: [{ id: tides.id, name: "Tides", kind: "markdown" }],
      }),
    ]);
    const { passages } = structured<{ passages: { documentId: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: "Northwind Retail net debt" } }),
    );
    const exampleIds = new Set(examples.map((each) => each.id));
    expect(passages.filter((each) => exampleIds.has(each.documentId))).toEqual([]);
    const note = await write(agent);
    await removeCreatedTitle(core, note.mindId, "Tide summary");
    const given = structured<{ sentences: { text: string }[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: note.mindId } }),
    );
    expect(given.sentences.map((each) => each.text)).toEqual([SPRING, NEAP]);
  });

  // protects=IncarnaMind's check for an agent reads only the Documents admitted as it began: one filed where the agent may not read during the run is never searched or sent; fails_when=a run with no scope of its own searches every Document at each search, so a Document the agent wasn't given decides a verdict it sees
  it("checks for the agent against the Documents admitted as it began, whatever arrives during the run", async () => {
    let release = () => {};
    const held = {
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
      arrived: 0,
    };
    const calls: ModelCall[] = [];
    const { core, add, connect } = await fresh(calls, "en", false, held);
    await add("Tides.md", TIDES);
    const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
    const made = await write(agent);
    const checking = agent.callTool({ name: "check_mind", arguments: { mindId: made.mindId } });
    // The check has begun, its Documents admitted, and its first request waits.
    await vi.waitFor(() => expect(held.arrived).toBeGreaterThan(0));
    // Under way: a Document that would decide a sentence lands in a Folder the agent wasn't given.
    const finance = await core.createLibraryGroup({ name: "Finance", description: "Money." });
    const secret = await add("Harbour board.md", BOARD);
    await core.assignDocumentGroup(secret.id, finance.id);
    release();
    const result = await checking;
    const said = JSON.stringify(result);
    expect(said).not.toMatch(/Harbour board|harbour board found/);
    expect(calls.length).toBeGreaterThan(0);
    // Nothing of it was searched, sent to the model or given back to the agent.
    for (const call of calls) {
      expect(call.prompt).not.toContain("harbour board found");
      expect(JSON.stringify(call.results)).not.toContain("Harbour board");
    }
  });

  // protects=the agent's own check searches only what it may read at each search; fails_when=a Document filed out of its reach during its own check is found by its search
  it("searches only its reach at each call while it checks its Note itself", async () => {
    const { core, add, connect } = await fresh();
    await add("Tides.md", TIDES);
    const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
    const made = await write(agent);
    structured(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: made.mindId } }),
    );
    const finance = await core.createLibraryGroup({ name: "Finance", description: "Money." });
    const secret = await add("Harbour board.md", BOARD);
    await core.assignDocumentGroup(secret.id, finance.id);
    const { passages } = structured<{ passages: { documentId: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: "neap tides largest range" } }),
    );
    expect(passages.map((each) => each.documentId)).not.toContain(secret.id);
  });

  // protects=an agent the User gave Folders and not Not in a Folder keeps exactly its reach; fails_when=it can write in no Folder, or reach a Note there, its own included
  it("with Folders and without Not in a Folder, behaves as before", async () => {
    const { core, add, connect } = await fresh();
    const tides = await add("Tides.md", TIDES);
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    await core.assignDocumentGroup(tides.id, coast.id);
    const { agent } = await connect([coast.id]);

    const made = await write(agent);
    expect(made.folder).toBe("Coast");
    expect(
      refusal(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Loose", markdown: "Loose.", folderId: NOT_IN_A_FOLDER_ID },
        }),
      ),
    ).toBe("That Folder isn’t shared with this agent. Share more in Settings → AI.");
    expect((await list(agent)).map((each) => each.id)).toEqual([coast.id]);
    // Its own Note, moved out of its Folder by the User, is out of its reach.
    await core.moveToFolder({ mindIds: [made.mindId], folderId: null });
    expect(
      refusal(await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId } })),
    ).toMatch(/No such passage/);
    expect((await list(agent)).flatMap((each) => each.minds)).toEqual([]);
  });

  // protects=an agent with a Folder and Not in a Folder still writes in its Folder unless told otherwise; fails_when=adding Not in a Folder moves where its Notes go, or not-in-a-folder can't be named
  it("with one Folder and Not in a Folder, writes in the Folder unless it names none", async () => {
    const { core, add, connect } = await fresh();
    const tides = await add("Tides.md", TIDES);
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    await core.assignDocumentGroup(tides.id, coast.id);
    const { agent } = await connect([coast.id, NOT_IN_A_FOLDER_ID]);
    expect((await write(agent)).folder).toBe("Coast");
    const none = structured<{ folder: string; mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Loose", markdown: NOTE, folderId: NOT_IN_A_FOLDER_ID },
      }),
    );
    expect(none.folder).toBe("");
    expect((await list(agent)).find((each) => each.id === NOT_IN_A_FOLDER_ID)?.minds).toEqual([
      expect.objectContaining({ id: none.mindId }),
    ]);
  });

  // protects=what is in no Folder reaches an agent with no Folder's name, in either language, so its reply and the Note it writes never say "in Not in a Folder" (#3487); fails_when=list_minds or create_mind hands the agent the Library's label for the place as a name, or the Tool's description stops saying what the empty name is
  it("gives what is in no Folder no Folder's name, in English and Chinese (#3487)", async () => {
    for (const language of ["en", "zh-CN"] as const) {
      const { connect } = await fresh([], language);
      const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
      const label = translate(language, "library.unsorted");
      const made = await write(agent);
      const listed = (await list(agent)).find((each) => each.id === NOT_IN_A_FOLDER_ID);
      expect(listed?.name).toBe("");
      expect(made.folder).toBe("");
      expect(JSON.stringify([listed, made])).not.toContain(label);
      const tools = await agent.listTools();
      expect(tools.tools.find((each) => each.name === "list_minds")?.description).toContain(
        "What is in no Folder is one entry with an empty name",
      );
    }
  });

  // protects=each refusal on this path says what is so and what the User can change; fails_when=an agent that just read the Documents is told it can't read any, or a Note in no Folder is said to have a Folder
  it("says what is so when it reads nothing, or there is nothing to check against, in English and Chinese", async () => {
    for (const language of ["en", "zh-CN"] as const) {
      const { connect } = await fresh([], language);
      const { agent: nothing } = await connect([], "Cursor");
      expect(refusal(await nothing.callTool({ name: "list_minds", arguments: {} }))).toBe(
        language === "en"
          ? "This agent can’t read any Documents yet. Choose its Folders in Settings → AI."
          : "这个智能体还不能读取任何文档。在“设置 → AI”中为它选择文件夹。",
      );
      const { agent } = await connect([NOT_IN_A_FOLDER_ID]);
      const made = await write(agent);
      expect(made.folder).toBe("");
      expect(
        refusal(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: made.mindId } }),
        ),
      ).toBe(
        language === "en"
          ? "There are no Documents to check this note against yet. The User can add some in IncarnaMind."
          : "还没有可用来核对这篇笔记的文档。用户可以在 IncarnaMind 中添加。",
      );
      const { agent: readOnly } = await connect([NOT_IN_A_FOLDER_ID], "Codex", false);
      expect(
        refusal(
          await readOnly.callTool({
            name: "create_mind",
            arguments: { title: "Summary", markdown: NOTE },
          }),
        ),
      ).toMatch(language === "en" ? /may only read.*Settings → AI/ : /只能读取.*设置 → AI/);
    }
  });
});
