/**
 * A table row of a checked Word file is judged with what the file says of it: the line above the
 * table, which most often gives its unit, the column headings where no heading row is marked, as in
 * most Word and WPS files, and the row whole where its claim leaves a cell out (#5023).
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import * as Y from "yjs";
import type { AgentCheckFrame } from "../../src/core/agents/access/checkTypes";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { called, citeOf, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { paragraph, table, wordFile } from "../helpers/word";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const merged = (text: string, restart: boolean) =>
  `<w:tcPr><w:vMerge${restart ? ' w:val="restart"' : ""}/></w:tcPr>${paragraph(text)}`;

const LEDGER = "第4港区9月货物吞吐量1,139万吨，前三季度累计1,033万吨。";

/** Checks a Word file of `body` against the ledger, every row that cites it judged supported. */
async function checked(body: string) {
  const given: { text: string; frame: Partial<AgentCheckFrame> }[] = [];
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Given & {
      frames?: AgentCheckFrame[];
    };
    while (drawn.task && drawn.sentences?.length) {
      const cite = drawn.passages?.map(({ text }) => citeOf(text, LEDGER)).find(Boolean);
      const results = drawn.sentences.map((sentence) => {
        const { id: _, ...frame } = drawn.frames?.find(
          ({ id }) => id === (sentence as { frame?: number }).frame,
        ) ?? { id: 0 };
        given.push({ text: sentence.text, frame });
        return cite && sentence.text.includes("1,139")
          ? { n: sentence.n, verdict: "supported", cites: [cite] }
          : { n: sentence.n, verdict: "nothing to check" };
      });
      drawn = (await called(agent, "report_check", { mindId, task: drawn.task, results })).given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const report = join(sources, "三季度 报告.docx");
  await writeFile(report, wordFile({ body }));
  const added = await addAndProcess(core, [
    await writeSourceFile(sources, "统计快报.md", `${LEDGER}\n`),
    report,
  ]);
  const folder = await core.createLibraryGroup({ name: "报告", description: "" });
  for (const { id } of added) await core.assignDocumentGroup(id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const ends: unknown[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const documentId = added.at(-1)?.id ?? "";
  await core.checkItem({ item: { kind: "file", documentId } });
  await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
  const frameOf = (words: string) => given.find(({ text }) => text.includes(words))?.frame;
  return { core, documentId, frameOf, given };
}

test("a row is given with its table's unit line and the headings its file doesn't mark", async () => {
  const { frameOf, given } = await checked(
    [
      paragraph("表1 分港区货物吞吐量"),
      paragraph("单位：万吨"),
      table([
        ["港区", "9月", "1—9月", "同比"],
        ["第4港区", "1,139", "1,033", "5.9%"],
        ["第5港区", "1,207", "", "6.1%"],
      ]),
    ].join(""),
  );
  expect(frameOf("第4港区")).toEqual({
    above: "表1 分港区货物吞吐量",
    table: "单位：万吨",
    firstRow: "| 港区 | 9月 | 1—9月 | 同比 |",
  });
  expect(frameOf("第5港区")).toMatchObject({
    firstRow: "| 港区 | 9月 | 1—9月 | 同比 |",
    rowLine: "| 第5港区 | 1,207 |  | 6.1% |",
  });
  // The unit has nothing of its own to judge: "单位：亿吨" was called contradicted by a source in 万吨.
  expect(given.map(({ text }) => text)).not.toContain("单位：万吨");
});

test("a unit that labels a row keeps its row", async () => {
  const { given } = await checked(
    [
      paragraph("Port dues"),
      table([
        ["Currency", "July", "August"],
        ["USD million", "410", "432"],
      ]),
    ].join(""),
  );
  expect(given.map(({ text }) => text).join("\n")).toContain("410");
});

test("a row under a merged cell is given whole, and merged headings each over their columns", async () => {
  const { frameOf } = await checked(
    [
      paragraph("Amounts in EUR thousand"),
      table([
        [
          merged("Terminal", true),
          merged("Period", true),
          '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + paragraph("Cost"),
        ],
        [merged("", false), merged("", false), "Internal", "External"],
        [merged("North", true), "July", "410", "95"],
        [merged("", false), "August", "432", "88"],
      ]),
    ].join(""),
  );
  expect(frameOf("July")).toEqual({
    table: "Amounts in EUR thousand",
    firstRow: "| Terminal | Period | Cost Internal | Cost External |",
  });
  expect(frameOf("August")).toMatchObject({ rowLine: "| North | August | 432 | 88 |" });
});

test("a table of words is given without headings, since none can be told", async () => {
  const { frameOf } = await checked(
    table([
      ["甲方", "临江港务有限公司"],
      ["乙方", "远帆软件有限公司"],
    ]),
  );
  expect(frameOf("乙方")?.headers).toBeUndefined();
});

/** The checked file as a Note to edit, and what its claims show now. */
async function asNote({ core, documentId }: Awaited<ReturnType<typeof checked>>) {
  const made = await core.editFileAsNote({ kind: "file", documentId });
  if (made.kind !== "opened") throw new Error(`No Note was made: ${made.kind}`);
  const mindId = made.mind.id;
  const client = await connectToMind(core, mindId);
  const states = async () => {
    await client.settled();
    const judgedNow = new Map(Object.entries((await core.judgedWithNow(mindId)).lines));
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    return claimsOf(readMind(client), {
      footing: "not-yet-known",
      versions,
      folderId: null,
      scope: null,
      judgedNow,
    }).claims.map(({ shown }) => shown.state);
  };
  return { client, states };
}

test("a row's result needs a new check once a heading it was given changes", async () => {
  const { client, states } = await asNote(
    await checked(
      [
        paragraph("单位：万吨"),
        table([
          ["港区", "9月", "1—9月"],
          ["第4港区", "1,139", "1,033"],
          ["第5港区", "1,207", "1,101"],
        ]),
      ].join(""),
    ),
  );
  expect(await states()).toEqual(["supported"]);
  const heading = [...client.blocks.createTreeWalker((node) => node instanceof Y.XmlText)].find(
    (node) => String(node) === "9月",
  ) as Y.XmlText;
  heading.delete(0, 1);
  heading.insert(0, "8");
  expect(await states()).toEqual(["needs-recheck"]);
});

test("a row given without headings needs a new check once its table has them", async () => {
  const { client, states } = await asNote(
    await checked(
      table([
        ["第4港区", "1,139", "1,033"],
        ["第5港区", "1,207", "1,101"],
        ["第6港区", "1,315", "1,220"],
      ]),
    ),
  );
  expect(await states()).toEqual(["supported"]);
  const rows = client.blocks.querySelector("table") as Y.XmlElement;
  const headings = (rows.get(0) as Y.XmlElement).clone();
  rows.insert(0, [headings]);
  const words = [...headings.createTreeWalker((node) => node instanceof Y.XmlText)] as Y.XmlText[];
  ["港区", "8月", "1—8月"].forEach((heading, at) => {
    const word = words[at] as Y.XmlText;
    word.delete(0, word.length);
    word.insert(0, heading);
  });
  expect(await states()).toEqual(["needs-recheck"]);
});

test("an older stored row verdict without firstRow stays standing on an unchanged table", async () => {
  const { client, states } = await asNote(
    await checked(
      table([
        ["Loan", "Principal", "Interest"],
        ["港区", "Due 2025", "Due 2026"],
        ["第4港区", "1,139", "1,033"],
        ["第5港区", "1,207", "1,101"],
      ]),
    ),
  );
  expect(await states()).toEqual(["supported"]);
  const text = [...client.blocks.createTreeWalker((node) => node instanceof Y.XmlText)].find(
    (node) =>
      (node as Y.XmlText)
        .toDelta()
        .some(
          (op: { insert?: unknown }) => typeof op.insert === "string" && op.insert === "第4港区",
        ),
  ) as Y.XmlText;
  const delta = text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[];
  const attrs = delta[0]?.attributes ?? {};
  const key = Object.keys(attrs).find(
    (name) => name === "claimCheck" || name.startsWith("claimCheck--"),
  );
  expect(key).toBeTruthy();
  const mark = (key ? attrs[key] : undefined) as { judgedWith?: Record<string, string> };
  expect(mark?.judgedWith?.firstRow).toBeTruthy();
  const { firstRow: _, ...legacyJudgedWith } = mark.judgedWith ?? {};
  if (key) text.format(0, text.length, { [key]: { ...mark, judgedWith: legacyJudgedWith } });
  expect(await states()).toEqual(["supported"]);
});
