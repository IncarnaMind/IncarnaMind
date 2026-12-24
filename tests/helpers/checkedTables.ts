/**
 * A table checked through the core's public interface, as the Check button, the AI's own app and a
 * Note check do it, by a scripted AI that says which of its figures add up (#2994, #5150).
 */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import * as Y from "yjs";
import type { Core, Printer } from "../../src/core";
import type { GivenSums } from "../../src/core/answers/checks/tableTotals";
import type { Language } from "../../src/core/language";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { sumLines } from "../../src/shared/checkedSums";
import { claimHeadStateKey } from "../../src/shared/claimReason";
import { translate } from "../../src/shared/i18n";
import { connectLegacyAgent, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToFileCheck } from "./fileChecks";
import { WorkbookBuilder } from "./financeWorkbooks";
import { connectToMind, type MindClient } from "./mindClient";
import { note, readMind, writeMind } from "./minds";
import { type Agent, called, mindIdOf, runner } from "./ownRunShared";
import { paragraph, table, wordFile } from "./word";

export type Rows = readonly (readonly string[])[];
export type Route = "file" | "own-app" | "note" | "workbook";
export type Drawn = GivenSums & { n: number; text: string; rowText?: string };
/** What the AI says of a line's figures: the ids of those that don't add up, or of each kind. */
export type Told = number[] | { doesntAddUp?: number[]; worksOut?: number[] };
export type Flags = (line: Drawn) => Told;
interface Page {
  task?: string;
  how?: string;
  more?: boolean;
  sentences?: Drawn[];
  passages?: { text: string }[];
}

const LOG =
  "# Sales log\n\nNorth sold 150. South sold 250. The total is 400.\n\n华北 150，华南 250，合计 400。\n";
export const sales = (language: Language, total: string): Rows =>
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

/** A workbook whose figures are typed, but for a cell given as "924 =B2*C2". */
function typedBook(rows: Rows) {
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Report");
  for (const [r, cells] of rows.entries()) {
    for (const [c, written] of cells.entries()) {
      const [text = "", formula] = written.split(" =");
      const ref = `${"ABCDEFGH"[c]}${r + 1}`;
      const value = Number(text.replaceAll(",", ""));
      if (formula) sheet.formula(ref, formula, value);
      else if (text !== "" && Number.isFinite(value)) sheet.number(ref, value);
      else if (text) sheet.text(ref, text);
    }
  }
  return book.xlsx();
}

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
  flags: Flags,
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
        const said = flags(line);
        const { doesntAddUp = [], worksOut = [] } = Array.isArray(said)
          ? { doesntAddUp: said }
          : said;
        return {
          n: line.n,
          verdict,
          cites: cite ? [cite] : [],
          ...(doesntAddUp.length > 0 && { doesntAddUp }),
          ...(worksOut.length > 0 && { worksOut }),
        };
      }),
    });
  }
  return { lines, rules };
}

export const all = (line: Drawn) => (line.sums ?? []).map(({ id }) => id);
export const none = () => [];

export interface Checked {
  /** The file checked; none for a Note. */
  documentId?: string;
  core: Core;
  mindId: string;
  folderId: string;
  client: Pick<MindClient, "doc" | "blocks" | "settled">;
  lines: Drawn[];
  rules: string;
  check(flags: Flags): Promise<void>;
}

export async function checkTotals(
  route: Route,
  language: Language,
  rows: Rows,
  flags: Flags = all,
  {
    headed = false,
    verdict = "supported",
    printer,
    after = [],
  }: { headed?: boolean; verdict?: string; printer?: Printer; after?: readonly string[] } = {},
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
    writeMind(mind, [note(intro), noteTable(rows, headed), ...after.map((each) => note(each))]);
    await mind.settled();
    const check = async (next: Flags) => {
      told = next;
      const before = ended;
      await core.checkItem({ item: { kind: "note", mindId: id } });
      await finished(before);
      await mind.settled();
    };
    await check(flags);
    return { core, mindId: id, folderId: folder.id, client: mind, ...seen, check };
  }

  const path = join(sources, route === "workbook" ? "Report.xlsx" : "Report.docx");
  await writeFile(
    path,
    route === "workbook"
      ? typedBook(rows)
      : wordFile({
          body: paragraph(intro) + table(rows) + after.map((each) => paragraph(each)).join(""),
        }),
  );
  const [report] = await addAndProcess(core, [path]);
  if (!report) throw new Error("The report wasn't added.");
  await core.assignDocumentGroup(report.id, folder.id);
  const start = await core.checkItem({ item: { kind: "file", documentId: report.id } });
  if (start.kind === "refused") throw new Error(`The Check was refused: ${JSON.stringify(start)}`);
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
    documentId: report.id,
    client: file,
    ...seen,
    check: () => Promise.reject(new Error("A file is checked once here.")),
  };
}

/** The check on the line that holds the total, as its card and its mark show it. */
export async function shownOn(
  at: Pick<Checked, "core" | "mindId" | "folderId" | "client">,
  language: Language,
  total: string,
  row = language === "en" ? "Total" : "合计",
) {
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
  const claim =
    claims.find(({ sentence }) => sentence.text.includes(total)) ??
    claims.find(({ sentence }) => sentence.text === row);
  if (!claim || claim.kind === "chart") throw new Error(`No check on ${total}.`);
  const t = (
    ...args: Parameters<typeof translate> extends [Language, ...infer Rest] ? Rest : never
  ) => translate(language, ...args);
  return {
    shown: claim.shown,
    head: t(claimHeadStateKey(claim.shown, claim.check, 0)),
    lines: sumLines(t, claim.check),
    verdict: claim.check.state,
    onWrongRow: claim.onWrongRow === true,
  };
}

export const lineOf = (at: Checked, total: string) =>
  at.lines.find((line) => line.text.includes(total));

/** Types `to` over the cell of a Note that reads `from`. */
export function retype(client: Checked["client"], from: string, to: string): void {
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
