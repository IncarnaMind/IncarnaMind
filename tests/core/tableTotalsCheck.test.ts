/**
 * A table's total in a Word file or a Note (#2994): the User's own AI is given a gap with the rows
 * that were added, and "Doesn't add up" shows only where it says the total should be their sum.
 * Through the core's public interface, as the Check button, the AI's own app and a Note check.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core, Printer } from "../../src/core";
import type { SumGap } from "../../src/core/answers/checks/tableTotals";
import type { Language } from "../../src/core/language";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { sumLines } from "../../src/shared/checkedSums";
import { claimHeadStateKey } from "../../src/shared/claimReason";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { type Agent, called, mindIdOf, runner } from "../helpers/ownRunShared";
import { fakePrinter } from "../helpers/printer";
import { paragraph, table, wordFile } from "../helpers/word";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

type Rows = readonly (readonly string[])[];
type Route = "file" | "own-app" | "note";
type Drawn = { n: number; text: string; sums?: SumGap[] };
interface Page {
  task?: string;
  how?: string;
  more?: boolean;
  sentences?: Drawn[];
  passages?: { text: string }[];
}

const LOG =
  "# Sales log\n\nNorth sold 150. South sold 250. The total is 400.\n\n华北 150，华南 250，合计 400。\n";
const sales = (language: Language, total: string): Rows =>
  language === "en"
    ? [
        ["Region", "Sales"],
        ["North", "150"],
        ["South", "250"],
        ["Total", total],
      ]
    : [
        ["地区", "销售额"],
        ["华北", "150"],
        ["华南", "250"],
        ["合计", total],
      ];

const noteTable = (rows: Rows, headed: boolean) => ({
  type: "table",
  attrs: { id: randomUUID() },
  content: rows.map((cells, at) => ({
    type: "tableRow",
    content: cells.map((text) => ({
      type: headed && at === 0 ? "tableHeader" : "tableCell",
      attrs: { colspan: 1, rowspan: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { id: randomUUID() },
          content: text ? [{ type: "text", text }] : [],
        },
      ],
    })),
  })),
});

const citeIn = (text: string) => text.match(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]\s]+\]/)?.[0];

/** A Citation of `quote` the AI finds itself, as it does in its own app. */
async function citedBy(agent: Agent, quote: string): Promise<string | undefined> {
  const { passages } = (await called(agent, "search", { query: quote })).given as unknown as {
    passages: { passageId: string }[];
  };
  const { citations } = (
    await called(agent, "cite", {
      citations: passages.map(({ passageId }) => ({ passageId, quote })),
    })
  ).given as unknown as { citations: { cite: string | null }[] };
  return citations.find((each) => each.cite !== null)?.cite ?? undefined;
}

/** The User's AI checks every line it is given, and says of each gap what `flags` gives. */
async function judge(
  agent: Agent,
  mindId: string,
  flags: (line: Drawn) => number[],
  verdict = "supported",
): Promise<{ lines: Drawn[]; rules: string }> {
  const lines: Drawn[] = [];
  let rules = "";
  let cite: string | undefined;
  let call = await called(agent, "check_mind_yourself", { mindId });
  for (let calls = 0; calls < 12; calls++) {
    expect(call.refused, call.text).toBe(false);
    const page = call.given as unknown as Page;
    rules += page.how ?? "";
    if (!page.task) break;
    if (!page.sentences?.length) {
      call = await called(agent, "check_mind_yourself", { mindId, task: page.task });
      continue;
    }
    lines.push(...page.sentences);
    cite ??= page.passages
      ? citeIn(page.passages.map((passage) => passage.text).join("\n"))
      : await citedBy(agent, "North sold 150.");
    call = await called(agent, "report_check", {
      mindId,
      task: page.task,
      results: page.sentences.map((line) => {
        const told = flags(line);
        return {
          n: line.n,
          verdict,
          cites: cite ? [cite] : [],
          ...(told.length > 0 && { doesntAddUp: told }),
        };
      }),
    });
  }
  return { lines, rules };
}

const all = (line: Drawn) => (line.sums ?? []).map(({ id }) => id);
const none = () => [];

interface Checked {
  core: Core;
  mindId: string;
  folderId: string;
  client: Pick<MindClient, "doc" | "blocks" | "settled">;
  lines: Drawn[];
  rules: string;
  check(flags: (line: Drawn) => number[]): Promise<void>;
}

async function checkTotals(
  route: Route,
  language: Language,
  rows: Rows,
  flags: (line: Drawn) => number[] = all,
  {
    headed = false,
    verdict = "supported",
    printer,
  }: { headed?: boolean; verdict?: string; printer?: Printer } = {},
): Promise<Checked> {
  let told = flags;
  let seen: Awaited<ReturnType<typeof judge>> = { lines: [], rules: "" };
  const own = runner(async (agent, request) => {
    // A longer Note is shared out over several runs at once.
    const { lines, rules } = await judge(agent, mindIdOf(request), told, verdict);
    seen = { lines: [...seen.lines, ...lines], rules: seen.rules + rules };
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ...(route !== "own-app" && { ownAi: own.adapter }), ...(printer && { printer }) },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [log] = await addAndProcess(core, [await writeSourceFile(sources, "Sales log.md", LOG)]);
  if (!log) throw new Error("The log wasn't added.");
  const folder = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(log.id, folder.id);
  await core.setAgentsEnabled(true);
  const client = route === "own-app" ? "antigravity" : "claude-code";
  const { pairing, launch } = await core.connectAgent({
    name: client,
    client,
    folderIds: [folder.id],
    propose: true,
  });
  const intro =
    language === "en" ? "The sales of each region are below." : "下表是各地区的销售额。";
  let ended = 0;
  core.on("agents.ownCheck", () => ended++);
  const finished = (before: number) =>
    expect.poll(() => ended, { timeout: 30_000 }).toBeGreaterThan(before);

  if (route === "note") {
    const { id } = await core.createMind({ title: "Sales", folderId: folder.id });
    const mind = await connectToMind(core, id);
    writeMind(mind, [note(intro), noteTable(rows, headed)]);
    await mind.settled();
    const check = async (next: (line: Drawn) => number[]) => {
      told = next;
      const before = ended;
      await core.checkItem({ item: { kind: "note", mindId: id } });
      await finished(before);
      await mind.settled();
    };
    await check(flags);
    return { core, mindId: id, folderId: folder.id, client: mind, ...seen, check };
  }

  const path = join(sources, "Report.docx");
  await writeFile(path, wordFile({ body: paragraph(intro) + table(rows) }));
  const [report] = await addAndProcess(core, [path]);
  if (!report) throw new Error("The report wasn't added.");
  await core.assignDocumentGroup(report.id, folder.id);
  const start = await core.checkItem({ item: { kind: "file", documentId: report.id } });
  if (start.kind === "refused") throw new Error("The Check was refused.");
  const mindId = start.targetId;
  if (route === "own-app") {
    expect(start.kind).toBe("ask");
    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    seen = await judge(await connectLegacyAgent(launch), mindId, told, verdict);
  } else {
    await finished(0);
  }
  const file = await connectToFileCheck(core, report.id);
  return {
    core,
    mindId,
    folderId: folder.id,
    client: file,
    ...seen,
    check: () => Promise.reject(new Error("A file is checked once here.")),
  };
}

/** The check on the line that holds the total, as its card and its mark show it. */
async function shownOn(at: Checked, language: Language, total: string) {
  await at.client.settled();
  const root = readMind(at.client);
  const { lines } = await at.core.judgedWithNow(at.mindId);
  const documents = await at.core.listDocuments();
  const { claims } = claimsOf(root, {
    footing: "not-yet-known",
    versions: new Map(documents.map((each) => [each.id, each.contentHash])),
    folderId: at.folderId,
    scope: null,
    judgedNow: new Map(Object.entries(lines)),
  });
  // A Note's cell has a check of its own, and a file's row one, on its first cell.
  const label = language === "en" ? "Total" : "合计";
  const claim =
    claims.find(({ sentence }) => sentence.text.includes(total)) ??
    claims.find(({ sentence }) => sentence.text === label);
  if (!claim || claim.kind === "chart") throw new Error(`No check on ${total}.`);
  const t = (
    ...args: Parameters<typeof translate> extends [Language, ...infer Rest] ? Rest : never
  ) => translate(language, ...args);
  return {
    shown: claim.shown,
    head: t(claimHeadStateKey(claim.shown, claim.check, 0)),
    lines: sumLines(t, claim.check),
    verdict: claim.check.state,
  };
}

const lineOf = (at: Checked, total: string) => at.lines.find((line) => line.text.includes(total));

const WORDS = {
  en: {
    head: "Needs a look · Doesn’t add up",
    gap: "The rows above add to 400; the total says 410",
    adds: "The rows above add to 400",
    rows: ["North: 150", "South: 250"],
    column: "Sales",
  },
  "zh-CN": {
    head: "需要留意：合计对不上",
    gap: "上面各行相加为 400，合计写的是 410",
    adds: "上面各行相加为 400",
    rows: ["华北: 150", "华南: 250"],
    column: "销售额",
  },
} as const;

describe.each(["file", "own-app", "note"] as const)("a total checked by %s", (route) => {
  test.each(["en", "zh-CN"] as const)(
    "a wrong one is given with its rows, and shown once the AI says it should add up (%s)",
    async (language) => {
      const words = WORDS[language];
      const at = await checkTotals(route, language, sales(language, "410"));

      expect(lineOf(at, "410")?.sums).toEqual([
        { id: 1, column: words.column, total: "410", rows: words.rows, addsTo: "400" },
      ]);
      expect(at.lines.filter((line) => line.sums)).toHaveLength(1);
      expect(at.rules).toContain("doesntAddUp");
      expect(await shownOn(at, language, "410")).toMatchObject({
        head: words.head,
        lines: [words.gap],
        verdict: "supported",
      });
      await at.core.close();
    },
    60_000,
  );

  test.each(["en", "zh-CN"] as const)(
    "a gap the AI doesn't confirm says nothing (%s)",
    async (language) => {
      const at = await checkTotals(route, language, sales(language, "410"), none);
      expect(lineOf(at, "410")?.sums).toHaveLength(1);
      expect(await shownOn(at, language, "410")).toMatchObject({
        shown: { state: "supported" },
        lines: [],
      });
      await at.core.close();
    },
    60_000,
  );

  test.each(["en", "zh-CN"] as const)(
    "a right one is given as any line is, and its card says what its rows add to (%s)",
    async (language) => {
      const at = await checkTotals(route, language, sales(language, "400"));
      expect(lineOf(at, "400")).toBeDefined();
      expect(at.lines.filter((line) => line.sums)).toEqual([]);
      expect(at.rules).not.toContain("doesntAddUp");
      expect(await shownOn(at, language, "400")).toMatchObject({
        shown: { state: "supported" },
        lines: [WORDS[language].adds],
      });
      await at.core.close();
    },
    60_000,
  );
});

/** Types `to` over the cell of a Note that reads `from`. */
function retype(client: Checked["client"], from: string, to: string): void {
  const visit = (parent: Y.XmlFragment | Y.XmlElement): boolean =>
    parent.toArray().some((child) => {
      if (child instanceof Y.XmlText) {
        if (child.toDelta().length !== 1 || !child.toString().includes(`>${from}<`)) {
          if (child.toString() !== from) return false;
        }
        child.insert(child.length, to);
        child.delete(0, from.length);
        return true;
      }
      return child instanceof Y.XmlElement && visit(child);
    });
  expect(client.doc.transact(() => visit(client.blocks))).toBe(true);
}

describe("what a total's result says afterwards", () => {
  test("a row changed above it asks for a new check, which reads the rows again", async () => {
    const at = await checkTotals("note", "en", sales("en", "410"), all, { headed: true });
    retype(at.client, "150", "160");
    expect((await shownOn(at, "en", "410")).shown).toEqual({
      state: "needs-recheck",
      why: "context",
    });
    await at.check(all);
    expect(await shownOn(at, "en", "410")).toMatchObject({
      shown: { state: "supported" },
      lines: ["The rows above add to 410"],
    });
    await at.core.close();
  }, 60_000);

  test("a gap the AI left unsaid is asked about again once a row above it changed", async () => {
    const at = await checkTotals("note", "en", sales("en", "410"), none, { headed: true });
    expect((await shownOn(at, "en", "410")).shown).toEqual({ state: "supported" });
    retype(at.client, "150", "165");
    expect((await shownOn(at, "en", "410")).shown).toEqual({
      state: "needs-recheck",
      why: "context",
    });
    await at.core.close();
  }, 60_000);

  test("a row changed while the AI reads it is given again before its word on the total counts", async () => {
    const at = await checkTotals("note", "en", sales("en", "410"), none, { headed: true });
    retype(at.client, "150", "165");
    let asked = 0;
    await at.check((line) => {
      if (!line.sums) return [];
      asked++;
      if (asked === 1) retype(at.client, "South", "Exports");
      return all(line);
    });
    expect(asked).toBe(2);
    expect((await shownOn(at, "en", "410")).lines).toEqual([
      "The rows above add to 415; the total says 410",
    ]);
    await at.core.close();
  }, 60_000);

  test("a gap over more rows than a page can name is left unsaid, and the total checked as ever", async () => {
    const site = (at: number) =>
      `Site ${at}, ${"past the lighthouse and the old harbour wall ".repeat(4).trim()}`;
    const sites = Array.from({ length: 20 }, (_, at) => [site(at), "21"]);
    const at = await checkTotals("note", "en", [["Site", "Boats"], ...sites, ["Total", "431"]]);
    expect(lineOf(at, "431")).toBeDefined();
    expect(at.lines.filter((line) => line.sums)).toEqual([]);
    expect(await shownOn(at, "en", "431")).toMatchObject({
      shown: { state: "supported" },
      lines: [],
    });
    await at.core.close();
  }, 60_000);

  test("a total its Documents contradict says in the check record that it doesn't add up too", async () => {
    const at = await checkTotals("note", "en", sales("en", "410"), all, {
      headed: true,
      verdict: "contradicted",
    });
    const out = await createTempDataFolder();
    await at.core.setOutputLocation(out);
    const saved = await at.core.saveCheckRecord(at.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const csv = readFileSync(join(out, saved.file.name.replace(/\.(pdf|csv)$/u, ".csv")), "utf8");
    expect(csv).toContain("Doesn’t add up. The rows above add to 400; the total says 410.");
    await at.core.close();
  }, 60_000);

  test("two rows changed under a right total ask for a new check too", async () => {
    const at = await checkTotals("note", "en", sales("en", "400"), all, { headed: true });
    retype(at.client, "150", "160");
    retype(at.client, "250", "240");
    expect((await shownOn(at, "en", "400")).shown).toMatchObject({ state: "needs-recheck" });
    await at.core.close();
  }, 60_000);

  test("a wrong total reported as nothing to check still says so, and an id of no gap changes nothing", async () => {
    const verdict = "nothing to check";
    const at = await checkTotals("file", "en", sales("en", "410"), all, { verdict });
    expect((await shownOn(at, "en", "410")).head).toBe(WORDS.en.head);
    expect((await at.core.fileCorrections(at.mindId)).text.split("\n\n").slice(1)).toEqual([
      "1. Now: Total — 410\nDoesn’t add up. The rows above add to 400; the total says 410.",
    ]);
    await at.core.close();
    const other = await checkTotals("file", "en", sales("en", "410"), () => [99], { verdict });
    await expect(shownOn(other, "en", "410")).rejects.toThrow("No check on 410.");
    await other.core.close();
  }, 60_000);

  test("a total no Document holds still says it doesn't add up", async () => {
    const at = await checkTotals("file", "en", sales("en", "410"), all, { verdict: "not found" });
    expect(await shownOn(at, "en", "410")).toMatchObject({
      head: "Needs a look · Doesn’t add up",
      verdict: "unsupported",
    });
    await at.core.close();
  }, 60_000);

  test("the Figures list, the check record and the Word file's comment say it too", async () => {
    const { printed, printer } = fakePrinter();
    const at = await checkTotals("note", "en", sales("en", "410"), all, { headed: true, printer });
    const { rows } = await at.core.getFigureSchedule(at.mindId);
    expect(rows.find((row) => row.reading.chars === "410")?.footing[0]).toMatchObject({
      agrees: false,
      sum: 400,
    });

    const out = await createTempDataFolder();
    await at.core.setOutputLocation(out);
    const saved = await at.core.saveCheckRecord(at.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const csv = readFileSync(join(out, saved.file.name.replace(/\.(pdf|csv)$/u, ".csv")), "utf8");
    expect(csv).toContain("Doesn’t add up. The rows above add to 400; the total says 410.");
    // Its own table says it, so the record doesn't give it as what a Document says, or tick it.
    const [record = ""] = (printed.at(-1)?.body ?? "")
      .split('<div class="record-item">')
      .filter((item) => item.includes("The rows above add to 400; the total says 410."));
    expect(record).toContain("<b>Doesn’t add up</b>");
    expect(record).not.toContain("What it says");
    expect(record).not.toContain("m5 12.5 4.5 4.5L19 7.5");

    const exported = await at.core.exportMind(at.mindId, {
      format: "docx",
      commentFailedChecks: true,
    });
    expect(exported.sentenceChecks.comments).toBe(1);
    await at.core.close();
  }, 60_000);

  test("a figure that is no sum of its rows never reaches the AI as one", async () => {
    const at = await checkTotals("note", "en", [
      ["Region", "Growth"],
      ["North", "15%"],
      ["South", "25%"],
      ["Total", "20%"],
    ]);
    expect(at.lines.filter((line) => line.sums)).toEqual([]);
    const spans = claimSpans(readMind(at.client), null);
    expect(spans.flatMap(({ check }) => check.sums ?? [])).toEqual([]);
    await at.core.close();
  }, 60_000);
});
