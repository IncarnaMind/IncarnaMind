/**
 * An outside agent's changes to a table in the User's Note, made through the Tools as the AI makes
 * them, and the table the User sees after them: as the change leaves it, and as Accept, Reject and
 * Undo give it back (#3958).
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CLAIM_CHECK_MARK,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_TEXT_ORIGINS_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import type { NodeJSON } from "../../src/shared/blockJson";
import { chartFromTable, chartPoints, gridOfTable, readChart } from "../../src/shared/charts";
import {
  decideProposals,
  outOfDateProposals,
  pendingProposals,
  readProposalAttribute,
} from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type Cell = string | JSONContent;

interface Proposed {
  status: string;
  version: string;
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent } = result as { isError?: boolean; structuredContent: T };
  expect(isError ?? false, resultText(result)).toBe(false);
  return structuredContent;
};

const refusal = (result: unknown): string => {
  expect((result as { isError?: boolean }).isError).toBe(true);
  return resultText(result);
};

const paragraphOf = (content: Cell[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: content.map((each) => (typeof each === "string" ? { type: "text", text: each } : each)),
});

/** A table of `rows`, the first its heading row; a cell is its words, or the nodes it holds. */
function table(id: string, rows: Cell[][]): JSONContent {
  return {
    type: "table",
    attrs: { id },
    content: rows.map((cells, at) => ({
      type: "tableRow",
      content: cells.map((cell) => ({
        type: at === 0 ? "tableHeader" : "tableCell",
        attrs: { colspan: 1, rowspan: 1 },
        content: [paragraphOf(typeof cell === "string" && cell === "" ? [] : [cell])],
      })),
    })),
  };
}

/** A chart of a table's figures, drawn from it as the editor draws one. */
function chartOf(source: JSONContent): JSONContent {
  const chart = chartFromTable(gridOfTable(source as NodeJSON), {
    blockId: String(source.attrs?.id),
    title: "Tonnes",
    language: "en",
  });
  if (!chart) throw new Error("The table made no chart.");
  return { type: CHART_NODE, attrs: { id: "chart-1", ...chart } };
}

async function paired(content: JSONContent[]) {
  const { core } = await startAgentsCore(replyingModel());
  const folder = await core.createLibraryGroup({ name: "Stock", description: "Stock." });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Stock", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, content);
  await client.settled();
  const agent = await connectLegacyAgent(launch);
  const steps: string[] = [];
  core.on("agents.noteChanged", (change) => {
    if (change.kind === "changed" && change.step) steps.push(change.step);
  });
  return { core, agent, mindId: mind.id, client, steps };
}

const readNamed = async (agent: Agent, mindId: string) =>
  structured<{ markdown: string; version: string }>(
    await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
  );

const propose = (agent: Agent, mindId: string, version: string, changes: object[]) =>
  agent.callTool({ name: "propose_changes", arguments: { mindId, version, changes } });

/** The name `read_mind` gives the cell holding `words`, the `nth` such cell. */
const nameOf = (markdown: string, words: string, nth = 0) => {
  const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = [...markdown.matchAll(new RegExp(`(¶\\d+)✓? ${escaped} \\|`, "g"))][nth]?.[1];
  if (!found) throw new Error(`No cell reads ${words}.`);
  return found;
};

const tableName = (markdown: string) => markdown.match(/^¶\d+(?=✓? \(table, )/m)?.[0] ?? "";

/**
 * The Note's first table as the User sees it: each row's cells' words, a calculated figure as
 * =its value, checked words in « », and + before a row, cell or words a change puts in, - before
 * one it takes out.
 */
function rows(client: MindClient): string[] {
  const doc = readMind(client).toJSON() as JSONContent;
  const found = (doc.content ?? []).find((node) => node.type === "table");
  const kind = (node: JSONContent) => {
    const proposal = readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE]);
    return proposal ? (proposal.kind === "insert" ? "+" : "-") : "";
  };
  const words = (node: JSONContent): string => {
    if (node.type === CALCULATED_FIGURE_NODE) {
      return `=${String((node.attrs?.figure as { shown?: string } | undefined)?.shown)}`;
    }
    if (node.type !== "text") return (node.content ?? []).map(words).join("");
    const marks = (node.marks ?? []).map((mark) => mark.type);
    const text = marks.includes(CLAIM_CHECK_MARK) ? `«${node.text}»` : (node.text ?? "");
    if (marks.some((mark) => mark.startsWith(PROPOSAL_DELETE_MARK))) return `[-${text}]`;
    if (marks.some((mark) => mark.startsWith(PROPOSAL_INSERT_MARK))) return `[+${text}]`;
    return text;
  };
  return (found?.content ?? []).map(
    (row) =>
      `${kind(row)}| ${(row.content ?? []).map((cell) => `${kind(cell)}${words(cell)}`).join(" | ")} |`,
  );
}

/** Each chart's figures as it draws them, once no change to it waits. */
const chartShown = (client: MindClient) =>
  ((readMind(client).toJSON() as JSONContent).content ?? [])
    .filter((node) => node.type === CHART_NODE)
    .map((node) => chartPoints(readChart(node.attrs ?? {})).map(({ value }) => value.shown));

/** The change, by its id, that puts in or takes out the first Block or row `found` picks. */
function changeOf(client: MindClient, found: (element: Y.XmlElement) => boolean): string {
  const visit = (parent: Y.XmlFragment | Y.XmlElement): string | null => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal && found(child)) return proposal.id;
      const inside = visit(child);
      if (inside) return inside;
    }
    return null;
  };
  const id = visit(client.blocks);
  if (!id) throw new Error("No change there.");
  return id;
}

/** Accepts or rejects in the editor's copy, as one step its Undo takes back, as the editor does. */
function decide(
  client: MindClient,
  undo: Y.UndoManager,
  picked: (id: string) => boolean,
  outcome: "accept" | "reject",
) {
  undo.stopCapturing();
  let decided: string[] = [];
  client.doc.transact(() => {
    decided = decideProposals(client.blocks, (proposal) => picked(proposal.id), outcome).map(
      (each) => each.id,
    );
  }, "user");
  return decided;
}

const undoOf = (client: MindClient) =>
  new Y.UndoManager(
    [
      client.blocks,
      client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD),
      client.doc.getMap(MIND_TEXT_ORIGINS_FIELD),
    ],
    { trackedOrigins: new Set(["user"]) },
  );

const pending = (client: MindClient) => [
  ...new Set(pendingProposals(client.blocks).map((each) => each.id)),
];

describe("an outside agent's table changes, as the User then sees the table (#3958)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a table sent to one of its cells without its alignment row is the table, as with one: only the cell whose words differ changes, and Undo gives the table back; fails_when=its heading row lands as a row of the table's body, or the rows sent are added beside the ones they mean
  it("changes a table sent to a cell's name without its alignment row as the table", async () => {
    const { core, agent, mindId, client, steps } = await paired([
      note("Stock this week."),
      table("t1", [
        ["Item", "Qty"],
        ["A", "1"],
        ["B", "2"],
      ]),
    ]);
    const read = await readNamed(agent, mindId);
    const done = structured<Proposed>(
      await propose(agent, mindId, read.version, [
        { paragraph: nameOf(read.markdown, "A"), text: "| Item | Qty |\n| A | 2 |\n| B | 2 |" },
      ]),
    );
    expect(done.status).toBe("applied");
    await client.settled();
    expect(rows(client)).toEqual(["| Item | Qty |", "| A | 2 |", "| B | 2 |"]);
    expect(await core.undoAgentChange(steps[0] ?? "")).toBe("done");
    await client.settled();
    expect(rows(client)).toEqual(["| Item | Qty |", "| A | 1 |", "| B | 2 |"]);
  });

  // protects=a table sent whole with two rows of the same words in each other's places, by their cells' names, leaves the table as it reads, every row with its own words and check marks; fails_when=a row or a check mark is lost or doubled
  it("keeps two rows of the same words, with their check marks, when a table sent whole swaps them", async () => {
    const checked: JSONContent = {
      type: "text",
      text: "OK",
      marks: [{ type: CLAIM_CHECK_MARK, attrs: { id: "k1", state: "found", text: "OK" } }],
    };
    const { agent, mindId, client } = await paired([
      note("Checks."),
      table("t1", [
        ["Item", "Qty"],
        [checked, "10"],
        ["OK", "10"],
      ]),
    ]);
    const before = rows(client);
    expect(before).toEqual(["| Item | Qty |", "| «OK» | 10 |", "| OK | 10 |"]);
    const read = await readNamed(agent, mindId);
    const cells = (nth: number) =>
      `| ${nameOf(read.markdown, "OK", nth)} OK | ${nameOf(read.markdown, "10", nth)} 10 |`;
    const sent = [
      `| ${nameOf(read.markdown, "Item")} Item | ${nameOf(read.markdown, "Qty")} Qty |`,
      "| --- | --- |",
      cells(1),
      cells(0),
    ].join("\n");
    await propose(agent, mindId, read.version, [
      { paragraph: tableName(read.markdown), text: sent },
    ]);
    await client.settled();
    // The table reads as it did: nothing is written, and nothing waits.
    expect(rows(client)).toEqual(before);
    expect(pending(client)).toEqual([]);
  });

  // protects=taking out every cell of a table's heading row is refused in words, with nothing written, so no body row is written over the heading and lost; fails_when=the first body row's words replace the heading and that row is taken out
  it("refuses taking out a table's heading row, and the table stays as it is", async () => {
    const { agent, mindId, client } = await paired([
      note("Stock this week."),
      table("t1", [
        ["Item", "Qty"],
        ["A", "1"],
        ["B", "2"],
      ]),
    ]);
    const read = await readNamed(agent, mindId);
    const item = nameOf(read.markdown, "Item");
    const words = refusal(
      await propose(agent, mindId, read.version, [
        { paragraph: item, remove: true },
        { paragraph: nameOf(read.markdown, "Qty"), remove: true },
      ]),
    );
    expect(words).toBe(
      `${item} is in the table’s heading row, which a table keeps: change its cells’ words by their names, or send the table whole to its name with the heading row it should have.`,
    );
    await client.settled();
    expect(rows(client)).toEqual(["| Item | Qty |", "| A | 1 |", "| B | 2 |"]);
    expect(pending(client)).toEqual([]);
  });

  // protects=rows sent to a cell's name take that row's place: rows the table has already, as when its body is sent to a cell's or to a heading cell's name, are refused in words and the table stays as it is, while rows that are new take the row's place; fails_when=Accept leaves a row twice, or body rows become the heading row
  it("refuses rows sent to a cell's name that the table has already, and takes new ones", async () => {
    const { agent, mindId, client } = await paired([
      note("Stock this week."),
      table("t1", [
        ["Item", "Qty"],
        ["A", "1"],
        ["B", "2"],
      ]),
    ]);
    const before = rows(client);
    let read = await readNamed(agent, mindId);
    const body = "| A | 2 |\n| B | 2 |";
    const item = nameOf(read.markdown, "Item");
    expect(
      refusal(await propose(agent, mindId, read.version, [{ paragraph: item, text: body }])),
    ).toBe(
      `${item} is in the table’s heading row, which a table keeps: change its cells’ words by their names, or send the table whole to its name with the heading row it should have.`,
    );
    const a = nameOf(read.markdown, "A");
    expect(
      refusal(await propose(agent, mindId, read.version, [{ paragraph: a, text: body }])),
    ).toBe(
      `${a} is a cell of a table’s row, and the rows sent to it take that row’s place, yet one of them is a row the table has already: send only the rows that take that row’s place, or the table whole to its name.`,
    );
    await client.settled();
    expect(rows(client)).toEqual(before);
    expect(pending(client)).toEqual([]);
    read = await readNamed(agent, mindId);
    structured<Proposed>(
      await propose(agent, mindId, read.version, [
        { paragraph: nameOf(read.markdown, "A"), text: "| A | 2 |\n| C | 3 |" },
      ]),
    );
    await client.settled();
    const undo = undoOf(client);
    decide(client, undo, () => true, "accept");
    await client.settled();
    expect(rows(client)).toEqual(["| Item | Qty |", "| A | 2 |", "| C | 3 |", "| B | 2 |"]);
  });

  // protects=a row the User adds while a column's removal waits, its cell in that column holding only a calculated figure, puts the removal out of date: Accept keeps the figure, Reject keeps every cell, Undo puts the change back; fails_when=Accept takes out the User's figure with the column
  it("keeps a calculated figure the User puts in a column's place while its removal waits", async () => {
    const long = (site: string) =>
      `Quarterly stock count and reorder notes for site ${site}, checked against the ledger`;
    const { agent, mindId, client } = await paired([
      table("t1", [
        ["Item", "Notes"],
        ["A", long("A")],
        ["B", long("B")],
      ]),
    ]);
    const read = await readNamed(agent, mindId);
    const done = structured<Proposed>(
      await propose(
        agent,
        mindId,
        read.version,
        ["Notes", long("A"), long("B")].map((words) => ({
          paragraph: nameOf(read.markdown, words),
          remove: true,
        })),
      ),
    );
    expect(done.status).toBe("waiting");
    await client.settled();
    const figure: JSONContent = {
      type: CALCULATED_FIGURE_NODE,
      attrs: { id: "f1", figure: { id: "fig-1", value: 12, shown: "12%" }, analysisId: "a-1" },
    };
    editMind(client, (blocks) =>
      blocks.map((block) =>
        block.type === "table"
          ? {
              ...block,
              content: [
                ...(block.content ?? []),
                (table("t1", [
                  ["", ""],
                  ["C", figure],
                ]).content ?? [])[1] as JSONContent,
              ],
            }
          : block,
      ),
    );
    await client.settled();
    const waiting = rows(client);
    expect(waiting).toEqual([
      "| Item | -Notes |",
      `| A | -${long("A")} |`,
      `| B | -${long("B")} |`,
      "| C | =12% |",
    ]);
    const undo = undoOf(client);
    expect(decide(client, undo, () => true, "accept")).toEqual([]);
    await client.settled();
    expect(rows(client)).toEqual(waiting);
    expect(decide(client, undo, () => true, "reject")).toHaveLength(1);
    await client.settled();
    expect(rows(client)).toEqual([
      "| Item | Notes |",
      `| A | ${long("A")} |`,
      `| B | ${long("B")} |`,
      "| C | =12% |",
    ]);
    undo.undo();
    await client.settled();
    expect(rows(client)).toEqual(waiting);
  });

  // protects=a change another request made to a table and the User hasn't decided is the User's to decide first: a later request's table sent to its name is refused in words, and the table and the waiting change stay as they were (#3958); fails_when=the later request takes the waiting change over as its own, or writes beside it
  it("refuses a table sent while another request's change to it waits", async () => {
    const long = (site: string) =>
      `Quarterly stock count and reorder notes for site ${site}, checked against the ledger`;
    const { agent, mindId, client } = await paired([
      table("t1", [
        ["Item", "Notes"],
        ["A", long("A")],
        ["B", long("B")],
      ]),
    ]);
    let read = await readNamed(agent, mindId);
    const done = structured<Proposed>(
      await propose(
        agent,
        mindId,
        read.version,
        ["Notes", long("A"), long("B")].map((words) => ({
          paragraph: nameOf(read.markdown, words),
          remove: true,
        })),
      ),
    );
    expect(done.status).toBe("waiting");
    await client.settled();
    const waiting = rows(client);
    read = await readNamed(agent, mindId);
    const name =
      read.markdown.match(/^(¶\d+) \(changes waiting\) \(table, \d+ rows\)$/m)?.[1] ?? "";
    const said = refusal(
      await propose(agent, mindId, read.version, [
        { paragraph: name, text: "| Item | Count |\n| --- | --- |\n| B | 4 |\n| A | 7 |" },
      ]),
    );
    expect(said).toBe(
      `${name} already has changes waiting in IncarnaMind. Accept or reject them there first.`,
    );
    await client.settled();
    expect(rows(client)).toEqual(waiting);
  });

  describe("a chart drawn again from the table a change corrects", () => {
    const harvest = table("t9", [
      ["Year", "Tonnes"],
      ["2023", "900"],
      ["2024", "1840"],
      ["2025", "610"],
    ]);
    // Most of the User's words taken out, the change waits for the User (#3839).
    const sent = "| Year | Tonnes |\n| --- | --- |\n| 2026 | 700 |\n| 2027 | 650 |";

    async function waitingChart() {
      const made = await paired([harvest, chartOf(harvest)]);
      const read = await readNamed(made.agent, made.mindId);
      const done = structured<Proposed>(
        await propose(made.agent, made.mindId, read.version, [
          { paragraph: tableName(read.markdown), text: sent },
        ]),
      );
      expect(done.status).toBe("waiting");
      await made.client.settled();
      const chart = changeOf(made.client, (element) => element.nodeName === CHART_NODE);
      const added = changeOf(made.client, (element) =>
        element
          .toString()
          .replace(/<[^>]*>/g, "")
          .includes("2026"),
      );
      const all = pending(made.client);
      expect(rows(made.client)).toEqual([
        "| Year | Tonnes |",
        "-| 2023 | 900 |",
        "-| 2024 | 1840 |",
        "-| 2025 | 610 |",
        "+| 2026 | 700 |",
        "+| 2027 | 650 |",
      ]);
      expect(all.length).toBeGreaterThan(2);
      expect(chartShown(made.client)).toEqual([
        ["900", "1840", "610"],
        ["700", "650"],
      ]);
      return { ...made, chart, added, all, undo: undoOf(made.client) };
    }

    // protects=accepting a chart drawn again from a table's change accepts the changes it was drawn from, so the chart never draws figures the table doesn't hold, and rejecting it rejects them, so the old chart never stands beside the new rows; Undo puts all back to wait; fails_when=the chart is decided while the table's rows stay waiting
    it("accepts and rejects the table's changes with the chart drawn from them", async () => {
      const accepted = await waitingChart();
      expect(
        decide(accepted.client, accepted.undo, (id) => id === accepted.chart, "accept").sort(),
      ).toEqual([...accepted.all].sort());
      await accepted.client.settled();
      expect(rows(accepted.client)).toEqual([
        "| Year | Tonnes |",
        "| 2026 | 700 |",
        "| 2027 | 650 |",
      ]);
      expect(chartShown(accepted.client)).toEqual([["700", "650"]]);
      accepted.undo.undo();
      await accepted.client.settled();
      expect(pending(accepted.client).sort()).toEqual([...accepted.all].sort());

      const rejected = await waitingChart();
      expect(
        decide(rejected.client, rejected.undo, (id) => id === rejected.chart, "reject").sort(),
      ).toEqual([...rejected.all].sort());
      await rejected.client.settled();
      expect(rows(rejected.client)).toEqual([
        "| Year | Tonnes |",
        "| 2023 | 900 |",
        "| 2024 | 1840 |",
        "| 2025 | 610 |",
      ]);
      expect(chartShown(rejected.client)).toEqual([["900", "1840", "610"]]);
    });

    // protects=a row the User types into while the change that takes it out waits puts that change out of date, and the chart drawn from it too: Accept on the chart decides nothing, as the out-of-date change can't be accepted, and both say so, while Reject still decides them all; fails_when=the chart reads as up to date, so its Accept does nothing without a word
    it("puts the chart out of date with a row the User typed into", async () => {
      const made = await waitingChart();
      const typed = (parent: Y.XmlElement | Y.XmlFragment): Y.XmlText | null => {
        for (const child of parent.toArray()) {
          if (child instanceof Y.XmlText && child.toString() === "1840") return child;
          const found = child instanceof Y.XmlElement ? typed(child) : null;
          if (found) return found;
        }
        return null;
      };
      made.client.doc.transact(() => typed(made.client.blocks)?.insert(4, "0"));
      await made.client.settled();
      const stale = outOfDateProposals(made.client.blocks);
      expect(stale.has(made.chart)).toBe(true);
      expect(decide(made.client, made.undo, (id) => id === made.chart, "accept")).toEqual([]);
      expect(pending(made.client).sort()).toEqual([...made.all].sort());
      expect(decide(made.client, made.undo, (id) => id === made.chart, "reject").sort()).toEqual(
        [...made.all].sort(),
      );
      await made.client.settled();
      expect(rows(made.client)).toEqual([
        "| Year | Tonnes |",
        "| 2023 | 900 |",
        "| 2024 | 18400 |",
        "| 2025 | 610 |",
      ]);
    });

    // protects=rejecting a change a chart was drawn again from rejects the chart's redraw too, and accepting all of them one by one accepts it with the last; fails_when=the chart keeps a row the table won't hold, or stays waiting once its table's changes are decided
    it("rejects the chart drawn from a change rejected, and accepts it with the table's last", async () => {
      const rejected = await waitingChart();
      expect(
        decide(rejected.client, rejected.undo, (id) => id === rejected.added, "reject").sort(),
      ).toEqual([rejected.added, rejected.chart].sort());
      await rejected.client.settled();
      expect(chartShown(rejected.client)).toEqual([["900", "1840", "610"]]);
      expect(rows(rejected.client).some((row) => row.includes("2026"))).toBe(false);

      const accepted = await waitingChart();
      const tableChanges = accepted.all.filter((id) => id !== accepted.chart);
      for (const [at, id] of tableChanges.entries()) {
        const decided = decide(accepted.client, accepted.undo, (each) => each === id, "accept");
        expect(decided.sort()).toEqual(
          (at === tableChanges.length - 1 ? [id, accepted.chart] : [id]).sort(),
        );
      }
      await accepted.client.settled();
      expect(pending(accepted.client)).toEqual([]);
      expect(chartShown(accepted.client)).toEqual([["700", "650"]]);
    });
  });
});
