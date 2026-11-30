/**
 * What a report lands, told back and marked, kept exactly as it was while landing stopped reading
 * the whole Note again after each report (#3948): each case's scripted reports, every result and
 * refusal, the Note's marks and its check record after each, as recorded before that change.
 */

import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE, MIND_SETTINGS_FIELD } from "../../src/core";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import type { AskedCheckEnd, OwnAiCheckEnd } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { readMindCheck } from "../../src/shared/mindCheck";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { xlsxOf } from "../helpers/office";
import { type Agent, called, citeOf, mindIdOf, runner, written } from "../helpers/ownRunShared";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

/**
 * The transcript with what differs from one run to the next named by the order it first appears
 * in: ids, the tasks named after them, the Passages and Citations given, and the times.
 */
function stable(steps: unknown[]): string {
  const named = new Map<string, string>();
  const name = (kind: string, value: string) => {
    const key = `${kind}\u0000${value}`;
    const known = named.get(key);
    if (known) return known;
    const made = `<${kind}${[...named.keys()].filter((each) => each.startsWith(`${kind}\u0000`)).length + 1}>`;
    named.set(key, made);
    return made;
  };
  const tasks: string[] = [];
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) for (const each of value) collect(each);
    else if (typeof value === "object" && value !== null)
      for (const [key, each] of Object.entries(value)) {
        if (key === "task" && typeof each === "string" && !tasks.includes(each)) tasks.push(each);
        collect(each);
      }
  };
  collect(steps);
  const text = (value: string): string => {
    let out = value;
    for (const task of tasks) out = out.split(task).join(name("task", task));
    return out
      .replace(/\[cite:[^\]\s]+\]/g, (cite) => name("cite", cite))
      .replace(UUID, (id) => name("id", id))
      .replace(TIME, "<time>");
  };
  // A long text, such as a sheet's part or a Passage, is kept as its hash: the same either way.
  const kept = (value: string) =>
    value.length <= 400
      ? value
      : `#${createHash("sha256").update(value).digest("hex").slice(0, 16)} (${value.length})`;
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") {
      if (key === "passageId" || key === "ref" || key === "cite") return name(key, value);
      return kept(text(value));
    }
    if (Array.isArray(value)) return value.map((each) => walk(each));
    if (typeof value === "object" && value !== null)
      return Object.fromEntries(Object.entries(value).map(([k, each]) => [k, walk(each, k)]));
    return value;
  };
  return `${JSON.stringify(walk(steps), null, 2)}\n`;
}

interface Shaped {
  refused: boolean;
  given: unknown;
}

const shapeOf = (result: unknown): Shaped => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  return {
    refused: isError === true,
    given: isError === true ? (content?.[0]?.text ?? "") : (structuredContent ?? null),
  };
};

/** What the User's Note shows after a step: each mark and the Note's check record. */
async function noteNow(client: MindClient) {
  await client.settled();
  const marks = markedSentences(client.blocks).map(({ element, from, to, check }) => {
    const { id: _id, request: _request, ...kept } = check;
    return { block: element.getAttribute("id"), from, to, check: kept };
  });
  return { marks, record: readMindCheck(client.doc.getMap<unknown>(MIND_SETTINGS_FIELD)) };
}

function transcript(client: MindClient, ended: () => unknown) {
  const steps: unknown[] = [];
  return {
    steps,
    async call(agent: Agent, name: string, args: Record<string, unknown>) {
      const shaped = shapeOf(await agent.callTool({ name, arguments: args }));
      steps.push({ call: name, ...shaped });
      return shaped;
    },
    async note(label: string) {
      steps.push({ after: label, ...(await noteNow(client)), ended: ended() });
    },
  };
}

interface Sentence {
  n: number;
  text: string;
  cell?: string;
  row?: string;
}

interface Drawn {
  task: string;
  sentences: Sentence[];
  sheetsNext?: number;
}

function replaceText(client: MindClient, from: string, to: string): void {
  const plainOf = (text: Y.XmlText): string =>
    (text.toDelta() as { insert?: unknown }[])
      .map((op) => (typeof op.insert === "string" ? op.insert : ""))
      .join("");
  const find = (node: Y.XmlFragment | Y.XmlElement): Y.XmlText | null => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText && plainOf(child) === from) return child;
      if (child instanceof Y.XmlElement) {
        const hit = find(child);
        if (hit) return hit;
      }
    }
    return null;
  };
  const found = find(client.blocks);
  if (!found) throw new Error(`No text "${from}" in the Note.`);
  client.doc.transact(() => {
    const attributes = (found.toDelta() as { attributes?: Record<string, unknown> }[])[0]
      ?.attributes;
    found.delete(0, found.length);
    found.insert(0, to, attributes);
  });
}

/** A new paragraph at the end of the Note, as the User writes one. */
function addParagraph(client: MindClient, text: string): void {
  client.doc.transact(() => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.setAttribute("id", randomUUID());
    paragraph.insert(0, [new Y.XmlText(text)]);
    client.blocks.insert(client.blocks.length, [paragraph]);
  });
}

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon.",
  "",
  "The range of a spring tide is the largest of the month.",
  "",
  "Spring tides rise 3 metres at the harbour and neap tides 1 metre.",
].join("\n");
const BIRDS = "# Birds\n\nPenguins nest on the cliffs above the harbour.\n";

async function library(names: readonly { file: string; body: string }[]) {
  const { core, dataDir } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  const sources = await createSourceFolder();
  const docs = await addAndProcess(
    core,
    await Promise.all(names.map(({ file, body }) => writeSourceFile(sources, file, body))),
  );
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  for (const doc of docs) await core.assignDocumentGroup(doc.id, coast.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [coast.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const asks: AskedCheckEnd[] = [];
  core.on("agents.askedCheckEnded", (end) => asks.push(end));
  const cite = async (query: string, quote: string): Promise<string> => {
    const { passages } = shapeOf(await agent.callTool({ name: "search", arguments: { query } }))
      .given as { passages: { passageId: string }[] };
    const { citations } = shapeOf(
      await agent.callTool({
        name: "cite",
        arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote })) },
      }),
    ).given as { citations: { cite: string | null }[] };
    const found = citations.find((each) => each.cite !== null)?.cite;
    if (!found) throw new Error(`No Citation of "${quote}".`);
    return found;
  };
  return { core, dataDir, docs, sources, pairing, agent, asks, cite };
}

const snapshot = (name: string) => `../fixtures/report-landing/${name}.json.snap`;

describe("what a report lands stays as it was (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a plain Note's reports land, refuse and leave the same results, marks and check record as before landing stopped re-reading the Note (#3948): a duplicate sentence skipped with its copy, a sentence the report left out, one the User changed while its report was out, evidence that can't be kept, a verdict with no Citation, and the ask ending once nothing is left; fails_when=any report result, refusal, mark, check record field or the ask's end differs from the recorded transcript
  it("a plain Note, asked to check, with the User writing between reports", async () => {
    const { core, dataDir, docs, pairing, agent, asks, cite } = await library([
      { file: "Tides.md", body: TIDES },
      { file: "Birds.md", body: BIRDS },
    ]);
    const birds = docs[1];
    if (!birds) throw new Error("Birds wasn't added.");
    const created = shapeOf(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Coast notes",
          markdown: [
            "Spring tides come twice in every month. Neap tides have the largest range of the month.",
            "",
            "Penguins nest on the cliffs above the harbour.",
            "",
            "These notes were drawn from the files in the Coast folder.",
            "",
            "The harbour wall is 12 metres high.",
            "",
            "These notes were drawn from the files in the Coast folder.",
          ].join("\n"),
        },
      }),
    ).given as { mindId: string };
    const { mindId } = created;
    const client = await connectToMind(core, mindId);
    const log = transcript(client, () => [...asks]);
    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });

    const first = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
    const n = (text: string) => first.sentences.find((each) => each.text === text)?.n;
    const twice = await cite("spring tides twice a month", "Spring tides happen twice a month");
    const largest = await cite(
      "range spring tide largest",
      "The range of a spring tide is the largest of the month.",
    );
    const nest = await cite(
      "penguins nest cliffs",
      "Penguins nest on the cliffs above the harbour.",
    );
    await log.call(agent, "report_check", {
      mindId,
      task: first.task,
      results: [
        { n: n("Spring tides come twice in every month."), verdict: "supported", cites: [twice] },
        {
          n: n("Neap tides have the largest range of the month."),
          verdict: "contradicted",
          cites: [largest],
          explanation: "Spring tides have the largest range.",
          change: { replace: "Neap", with: "Spring" },
        },
        {
          n: n("These notes were drawn from the files in the Coast folder."),
          verdict: "nothing to check",
        },
        { n: 99, verdict: "supported", cites: [twice] },
      ],
    });
    await log.note("a report that leaves two sentences out");

    replaceText(
      client,
      "Penguins nest on the cliffs above the harbour.",
      "Penguins nest on the high cliffs above the harbour.",
    );
    await log.call(agent, "report_check", {
      mindId,
      task: first.task,
      results: [
        {
          n: n("Penguins nest on the cliffs above the harbour."),
          verdict: "supported",
          cites: [nest],
        },
      ],
    });
    await log.note("a report on a sentence the User changed meanwhile");

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `CREATE TRIGGER no_birds BEFORE INSERT ON retained_versions
         WHEN NEW.document_id = '${birds.id}'
         BEGIN SELECT RAISE(ABORT, 'Birds cannot be kept'); END`,
      );
    } finally {
      db.close();
    }
    const second = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
    const m = (text: string) => second.sentences.find((each) => each.text === text)?.n;
    await log.call(agent, "report_check", {
      mindId,
      task: second.task,
      results: [
        {
          n: m("Penguins nest on the high cliffs above the harbour."),
          verdict: "supported",
          cites: [nest],
        },
        { n: m("The harbour wall is 12 metres high."), verdict: "supported", cites: [] },
      ],
    });
    await log.note("evidence that can't be kept, and a verdict with no Citation");

    const third = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
    await log.call(agent, "report_check", {
      mindId,
      task: third.task,
      results: third.sentences.map((each) => ({ n: each.n, verdict: "not found" })),
    });
    await log.note("the last report");
    await log.call(agent, "check_mind_yourself", { mindId });

    await expect(stable(log.steps)).toMatchFileSnapshot(snapshot("plain-asked"));
  });

  // protects=a Note's table lands its cells' reports as before (#3948): a value cell said to hold nothing to check stays to check, a row label is skipped, and the cell reported again lands; fails_when=any report result, mark or check record field differs from the recorded transcript
  it("a Note with a table", async () => {
    const { core, pairing, agent, asks, cite } = await library([{ file: "Tides.md", body: TIDES }]);
    const { mindId } = shapeOf(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Tide table",
          markdown: [
            "Spring tides happen twice a month.",
            "",
            "| Tide | Times a month | Rise (m) |",
            "| --- | --- | --- |",
            "| Spring | 2 | 3 |",
            "| Neap | 2 | 2 |",
          ].join("\n"),
        },
      }),
    ).given as { mindId: string };
    const client = await connectToMind(core, mindId);
    const log = transcript(client, () => [...asks]);
    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    const twice = await cite("spring tides twice a month", "Spring tides happen twice a month");
    const rise = await cite(
      "spring tides rise metres",
      "Spring tides rise 3 metres at the harbour and neap tides 1 metre.",
    );

    const first = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
    await log.call(agent, "report_check", {
      mindId,
      task: first.task,
      results: first.sentences.map((each) =>
        each.text === "Spring tides happen twice a month." || each.text === "2"
          ? { n: each.n, verdict: "supported", cites: [twice] }
          : each.text === "3"
            ? { n: each.n, verdict: "nothing to check" }
            : { n: each.n, verdict: "nothing to check" },
      ),
    });
    await log.note("a value cell said to hold nothing to check");

    const second = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
    await log.call(agent, "report_check", {
      mindId,
      task: second.task,
      results: second.sentences.map((each) =>
        each.text === "3"
          ? { n: each.n, verdict: "supported", cites: [rise] }
          : {
              n: each.n,
              verdict: "contradicted",
              cites: [rise],
              explanation: "Neap tides rise 1 metre.",
              change: { replace: "2", with: "1" },
            },
      ),
    });
    await log.note("the cells reported again");
    await log.call(agent, "check_mind_yourself", { mindId });

    await expect(stable(log.steps)).toMatchFileSnapshot(snapshot("table"));
  });

  // protects=a check of every line again keeps its ask while a line it hasn't judged is left, worked out after its report lands (#3948): a sentence the User writes while the report is out keeps the ask, the next task holds only it, and its report ends the ask; fails_when=any report result, mark, check record field or the ask's end differs from the recorded transcript
  it("a check of every line again, with the User writing a sentence while its report is out", async () => {
    const { core, pairing, agent, asks, cite } = await library([{ file: "Tides.md", body: TIDES }]);
    const { mindId } = shapeOf(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Harbour notes",
          markdown: [
            "Spring tides come twice in every month.",
            "",
            "The harbour wall is 12 metres high.",
            "",
            "These notes were drawn from the files in the Coast folder.",
          ].join("\n"),
        },
      }),
    ).given as { mindId: string };
    const client = await connectToMind(core, mindId);
    const log = transcript(client, () => [...asks]);
    const twice = await cite("spring tides twice a month", "Spring tides happen twice a month");
    const rise = await cite(
      "neap tides 1 metre",
      "Spring tides rise 3 metres at the harbour and neap tides 1 metre.",
    );
    const resultsOf = (given: Drawn) =>
      given.sentences.map((each) =>
        each.text.startsWith("Spring")
          ? { n: each.n, verdict: "supported", cites: [twice] }
          : each.text.startsWith("Neap")
            ? { n: each.n, verdict: "supported", cites: [rise] }
            : each.text.startsWith("These notes")
              ? { n: each.n, verdict: "nothing to check" }
              : { n: each.n, verdict: "not found" },
      );

    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    const first = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
    await log.call(agent, "report_check", { mindId, task: first.task, results: resultsOf(first) });
    await log.note("the first check");

    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    const again = (await log.call(agent, "check_mind_yourself", { mindId, again: true }))
      .given as Drawn;
    addParagraph(client, "Neap tides rise 1 metre at the harbour.");
    await log.call(agent, "report_check", { mindId, task: again.task, results: resultsOf(again) });
    await log.note("a report of every line again, with a sentence written meanwhile");

    const rest = (await log.call(agent, "check_mind_yourself", { mindId, again: true }))
      .given as Drawn;
    await log.call(agent, "report_check", { mindId, task: rest.task, results: resultsOf(rest) });
    await log.note("the sentence written meanwhile");
    await log.call(agent, "check_mind_yourself", { mindId });

    await expect(stable(log.steps)).toMatchFileSnapshot(snapshot("every-again"));
  });

  // protects=a sentence whose evidence can't be kept, twice in one run, is done for that run and no longer keeps the ask, worked out after the report lands (#3948); fails_when=any report result, mark, check record field or the ask's end differs from the recorded transcript
  it("evidence that can't be kept twice in one run", async () => {
    const { core, dataDir, docs, pairing, agent, asks, cite } = await library([
      { file: "Tides.md", body: TIDES },
      { file: "Birds.md", body: BIRDS },
    ]);
    const birds = docs[1];
    if (!birds) throw new Error("Birds wasn't added.");
    const { mindId } = shapeOf(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Cliff notes",
          markdown: [
            "Penguins nest on the cliffs above the harbour.",
            "",
            "Spring tides come twice in every month.",
          ].join("\n"),
        },
      }),
    ).given as { mindId: string };
    const client = await connectToMind(core, mindId);
    const log = transcript(client, () => [...asks]);
    const twice = await cite("spring tides twice a month", "Spring tides happen twice a month");
    const nest = await cite(
      "penguins nest cliffs",
      "Penguins nest on the cliffs above the harbour.",
    );
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `CREATE TRIGGER no_birds BEFORE INSERT ON retained_versions
         WHEN NEW.document_id = '${birds.id}'
         BEGIN SELECT RAISE(ABORT, 'Birds cannot be kept'); END`,
      );
    } finally {
      db.close();
    }
    const resultsOf = (given: Drawn) =>
      given.sentences.map((each) => ({
        n: each.n,
        verdict: "supported",
        cites: [each.text.startsWith("Penguins") ? nest : twice],
      }));

    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    for (let round = 1; round <= 3; round++) {
      const given = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
      if (given.sentences.length === 0) break;
      await log.call(agent, "report_check", {
        mindId,
        task: given.task,
        results: resultsOf(given),
      });
      await log.note(`report ${round}`);
    }
    await log.call(agent, "check_mind_yourself", { mindId });

    await expect(stable(log.steps)).toMatchFileSnapshot(snapshot("evidence-unkept"));
  });

  // protects=a workbook Note whose sheets come in parts lands as before (#3948): a report before the parts are read is held, a changed framing row refuses the report on stale sheets, and the bounded tasks land one after another; fails_when=any report result, refusal, mark or check record field differs from the recorded transcript
  it("a workbook Note with paged sheet parts and a framing row changed", async () => {
    const sources = await createSourceFolder();
    const { core } = await startAgentsCore(
      checkingModel({}),
      { canvasFiles: createCanvasFiles(join(sources, "canvases")) },
      { modelSetUp: false },
    );
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Rev.md", "# Ref\n\nRevenue was £45,000,000 in FY24.\n"),
    ]);
    if (!doc) throw new Error("Rev.md wasn't added.");
    const folder = await core.createLibraryGroup({ name: "Parts", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.updateSettings({ user: { checkAssistantWrites: false } });
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const path = join(sources, "paged.xlsx");
    writeFileSync(
      path,
      xlsxOf([
        {
          name: "PL",
          rows: [
            ["Line item", "Amount", "Note"],
            ["Revenue", 45000, "Group"],
            ["Costs", 12000, "Group"],
            ...Array.from({ length: 160 }, (_, r) => [
              `Commentary row ${r + 1}: ${"c".repeat(80)}`,
              "",
              "",
            ]),
            ["Units", "£ thousands", ""],
          ],
        },
      ]),
    );
    const { mindId } = shapeOf(
      await agent.callTool({ name: "hand_over_file", arguments: { path } }),
    ).given as { mindId: string };
    const client = await connectToMind(core, mindId);
    const log = transcript(client, () => null);
    const { passages } = shapeOf(
      await agent.callTool({ name: "search", arguments: { query: "Revenue FY24" } }),
    ).given as { passages: { passageId: string }[] };
    const { citations } = shapeOf(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: passages.map(({ passageId }) => ({
            passageId,
            quote: "Revenue was £45,000,000 in FY24.",
          })),
        },
      }),
    ).given as { citations: { cite: string | null }[] };
    const revenue = citations.find((each) => each.cite !== null)?.cite;
    if (!revenue) throw new Error("No Citation of the revenue.");
    const readParts = async (from: number | undefined) => {
      for (let at = from; at !== undefined; ) {
        at = (
          (await log.call(agent, "check_mind_yourself", { mindId, sheetsFrom: at })).given as Drawn
        ).sheetsNext;
      }
    };
    const verdicts = (drawn: Drawn) =>
      drawn.sentences.map((each) =>
        each.cell === "PL!B2"
          ? { n: each.n, verdict: "supported", cites: [revenue] }
          : each.cell === "PL!B3"
            ? { n: each.n, verdict: "not found", explanation: "No costs in the Library." }
            : { n: each.n, verdict: "nothing to check" },
      );

    const first = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
    await log.call(agent, "report_check", { mindId, task: first.task, results: verdicts(first) });
    await log.note("a report before the sheet parts are read");
    await readParts(first.sheetsNext);
    await log.call(agent, "report_check", { mindId, task: first.task, results: verdicts(first) });
    await log.note("the first task, its parts read");

    const second = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
    await readParts(second.sheetsNext);
    replaceText(client, "£ thousands", "£ millions");
    await log.call(agent, "report_check", { mindId, task: second.task, results: verdicts(second) });
    await log.note("a report after its framing row changed");

    for (let tasks = 0; tasks < 10; tasks++) {
      const next = (await log.call(agent, "check_mind_yourself", { mindId })).given as Drawn;
      if (next.sentences.length === 0) break;
      await readParts(next.sheetsNext);
      await log.call(agent, "report_check", { mindId, task: next.task, results: verdicts(next) });
      await log.note(`task ${tasks + 3}`);
    }

    await expect(stable(log.steps)).toMatchFileSnapshot(snapshot("workbook-paged"));
  });

  // protects=a check IncarnaMind starts on the User's own AI lands each report of its one run as before (#3948): a report leaving sentences out is told to report again, the record names what is still to check, and the run ends landed; fails_when=any report result, mark, check record field or the run's end differs from the recorded transcript
  it("a Note checked on the User's own AI", async () => {
    const lines = [
      "Station 1 logged 11 high tides in March.",
      "Station 2 logged 12 high tides in March.",
      "Station 3 logged 99 high tides in March.",
      "Station 4 logged 14 high tides in March.",
      "Station 5 logged 15 high tides in March.",
      "Station 6 logged 16 high tides in March.",
    ];
    const steps: unknown[] = [];
    let client: MindClient | null = null;
    const ends: OwnAiCheckEnd[] = [];
    const note = async (label: string) => {
      if (client) steps.push({ after: label, ...(await noteNow(client)), ended: [...ends] });
    };
    let leftOut = false;
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const take = async (name: string, args: Record<string, unknown>) => {
        const result = await called(agent, name, args);
        steps.push({
          call: name,
          refused: result.refused,
          given: result.refused ? result.text : result.given,
        });
        return result.given;
      };
      let given = await take("check_mind_yourself", { mindId });
      let reports = 0;
      while ((given.sentences ?? []).length > 0 && given.task && reports < 10) {
        reports += 1;
        const passages = new Map((given.passages ?? []).map((each) => [each.ref, each.text]));
        const sentences = given.sentences ?? [];
        const results = sentences.flatMap((sentence, index) => {
          if (!leftOut && index === sentences.length - 1) {
            leftOut = true;
            return [];
          }
          const cites = (sentence.passages ?? [])
            .map((ref) => citeOf(passages.get(ref) ?? "", sentence.text))
            .filter((cite): cite is string => cite !== null)
            .slice(0, 1);
          return [
            sentence.text.includes("99")
              ? { n: sentence.n, verdict: "not found", explanation: "No such count." }
              : { n: sentence.n, verdict: cites.length > 0 ? "supported" : "not found", cites },
          ];
        });
        given = await take("report_check", { mindId, task: given.task, results });
        await note(`report ${reports}`);
      }
      return { kind: "finished", reply: "" };
    });
    const setup = await written(run.adapter, lines, {
      log: lines.map((line) => line.replace("99", "13")),
    });
    client = setup.client;
    setup.core.on("agents.ownCheck", (end) => ends.push(end));
    await setup.core.checkWithOwnAi(setup.mindId);
    steps.push({ ended: await setup.ended() });
    await note("the run's end");

    await expect(stable(steps)).toMatchFileSnapshot(snapshot("own-ai"));
  });
});
