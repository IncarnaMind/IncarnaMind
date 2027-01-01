/**
 * A file checked from the User's AI's own app (Antigravity, Gemini CLI or Cursor, via the Check
 * button's Ask link or a copied check request) leaves its confirmed reference-list entries out of
 * the sentence check and counts them on the card, by the exact same rule as the in-app Check
 * (#4244). Through the core's public interface, with a scripted own-app MCP client.
 */

import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { AgentCheckTask, AgentReported } from "../../src/core/agents/access";
import { ANTIGRAVITY_RESULT_BYTES } from "../../src/core/agents/hostResultLimits";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { writeVerification } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { BETWEEN, ZH_BETWEEN } from "../helpers/referenceListCases";
import {
  ALDRIDGE,
  type Answer,
  BHATIA,
  COLE,
  countsOf,
  every,
  LOG,
  longSentence,
  PROSE,
  reader,
  ZH,
  ZH_PROSE,
} from "../helpers/referenceLists";
import { startReferenceServices } from "../helpers/referenceServices";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const SMITHS = [
  "Smith, J. later reported that 511 vessels called at Berth 1 in 2025.",
  "J. Smith reported that 511 vessels called at Berth 1 in 2025.",
  "J. Smith reviewed the harbour data for 2025 and found 511 calls at Berth 1.",
  "Smith, J. (2025) reported that 511 vessels called at Berth 1.",
] as const;
const ZHANG = "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。";
const UNNUMBERED = [ALDRIDGE, BHATIA].map((entry) => entry.replace(/^\[\d+\] /, ""));

interface OwnAppOptions {
  client?: "antigravity" | "gemini-cli" | "cursor";
  again?: boolean;
  /** Its answer in a whole check before this one, which then asks for every sentence again. */
  before?: Answer;
  lookUp?: boolean;
  /** Use an editable handed-over file Note so the User can edit Blocks while the model answers. */
  editableNote?: boolean;
  /** A newer version of the app takes the file over once the first report made this many writes. */
  newerAfterWrites?: number;
  /** Runs once right after the first page is drawn and before its report is sent. */
  beforeFirstReport?: (ctx: {
    mindId: string;
    edit: (change: (blocks: Y.XmlFragment) => void) => Promise<void>;
    abandon: () => void;
    /** Takes the Note's page again, reporting nothing. */
    draw: () => Promise<AgentCheckTask>;
    /** The User asks for every sentence again, and the model takes its first page alone. */
    beginAgain: () => Promise<AgentCheckTask>;
    /** The User asks for every sentence again, and the model checks them all, answering so. */
    checkAgain: (answer: Answer) => Promise<void>;
    /** Another connected AI is asked, and checks every sentence, answering so; then this one again. */
    checkByAnother: (answer: Answer) => Promise<void>;
  }) => Promise<void>;
  /** The page `beforeFirstReport` waits for, the first one unless given. */
  reportOf?: (page: AgentCheckTask) => boolean;
}

async function checkFileFromOwnApp(
  paragraphs: readonly string[],
  answer: Answer = reader,
  options: OwnAppOptions = {},
) {
  const clientKind = options.client ?? "antigravity";
  const services = options.lookUp ? await startReferenceServices({ works: [] }) : null;
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ...(services && {
        referenceLookup: { crossref: services.url, arxiv: services.url, openalex: services.url },
      }),
    },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  const [log, report] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour log.md", LOG),
    ...(options.editableNote
      ? []
      : [await writeSourceFile(sources, "Report.md", `${paragraphs.join("\n\n")}\n`)]),
  ]);
  if (!log) throw new Error("The log wasn't added.");
  await core.assignDocumentGroup(log.id, coast.id);
  if (report) await core.assignDocumentGroup(report.id, coast.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name:
      clientKind === "antigravity"
        ? "Antigravity"
        : clientKind === "cursor"
          ? "Cursor"
          : "Gemini CLI",
    client: clientKind,
    folderIds: [coast.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  let asking = { agent, pairingId: pairing.id };
  const agents = [agent];
  let editableClient: Awaited<ReturnType<typeof connectToMind>> | null = null;
  try {
    let mindId: string;
    let client: { doc: Y.Doc; blocks: Y.XmlFragment; settled: () => Promise<void> };
    if (options.editableNote) {
      const created = await core.createMind({ title: "Report", folderId: coast.id });
      mindId = created.id;
      editableClient = await connectToMind(core, mindId);
      const blocks = paragraphs.map((p) =>
        p.startsWith("#") ? heading(1, p.replace(/^#+\s*/, "")) : note(p),
      );
      writeMind(editableClient, blocks);
      editableClient.doc.transact(() => {
        writeVerification(editableClient?.doc.getMap(MIND_SETTINGS_FIELD) as Y.Map<unknown>, {
          documentId: "harbour-report",
          documentName: "Report.docx",
          pages: Object.fromEntries(blocks.map((block) => [String(block.attrs?.id), 1])),
          claims: null,
          comments: false,
        });
      });
      await editableClient.settled();
      client = editableClient;
    } else {
      if (!report) throw new Error("The report wasn't added.");
      const start = await core.checkItem({ item: { kind: "file", documentId: report.id } });
      if (start.kind !== "ask") throw new Error(`The Check wasn't handed over: ${start.kind}`);
      mindId = start.targetId;
      client = await connectToFileCheck(core, report.id);
      await client.settled();
    }
    const askForCheck = () =>
      core.askAgent({ pairingId: asking.pairingId, mindId, ask: { kind: "check" } });
    const askedReq = await askForCheck();
    if ("text" in askedReq) expect(askedReq.text).toContain("Report");
    const headings = new Set(
      paragraphs
        .filter((paragraph) => paragraph.startsWith("#"))
        .map((paragraph) => paragraph.replace(/^#+\s*/, "")),
    );

    const call = async <T>(name: string, args: Record<string, unknown>) => {
      const raw = await asking.agent.callTool({ name, arguments: args });
      const text = resultText(raw);
      if (clientKind === "antigravity" && asking.agent === agent) {
        expect(Buffer.byteLength(text, "utf8"), name).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
      }
      return {
        isError: (raw as { isError?: boolean }).isError === true,
        text,
        data: (raw as { isError?: boolean }).isError ? null : (JSON.parse(text) as T),
      };
    };

    const asked: string[] = [];
    const drawn: string[] = [];
    const pages: (AgentCheckTask | AgentReported)[] = [];
    let lastReport = null as AgentReported | null;
    let hookRan = false;
    /** Whether the page still to report is of a check a later one came after. */
    let late = false;

    let again = options.again === true;
    const drawFresh = async (task?: string) => {
      const res = await call<AgentCheckTask>("check_mind_yourself", {
        mindId,
        ...(again && { again: true }),
        ...(task && { task }),
      });
      expect(res.isError, res.text).toBe(false);
      return res.data as AgentCheckTask;
    };

    /** The next page that gives a sentence, past one of rules alone. */
    const nextPage = async () => {
      let fresh = await drawFresh();
      while (fresh.sentences.length === 0 && fresh.more) fresh = await drawFresh(fresh.task);
      return fresh;
    };

    const checkOnce = async (answer: Answer) => {
      let page: AgentCheckTask = await drawFresh();
      for (let round = 0; round < 60; round += 1) {
        pages.push(page);
        if (page.sentences.length === 0 && !page.more) break;
        if (page.sentences.length === 0) {
          page = await drawFresh(page.task);
          continue;
        }
        drawn.push(...page.sentences.map(({ text }) => text));
        asked.push(...(page.references ?? []).map(({ text }) => text));
        const references = page.references ? answer(page.references) : undefined;
        if (!hookRan && options.beforeFirstReport && (options.reportOf?.(page) ?? true)) {
          hookRan = true;
          let abandoned = false;
          await options.beforeFirstReport({
            mindId,
            edit: async (change) => {
              client.doc.transact(() => change(client.blocks));
              await client.settled();
            },
            abandon: () => {
              abandoned = true;
            },
            draw: nextPage,
            beginAgain: async () => {
              await askForCheck();
              again = true;
              const fresh = await nextPage();
              again = false;
              late = true;
              await askForCheck();
              return fresh;
            },
            checkAgain: async (other) => {
              await askForCheck();
              again = true;
              await checkOnce(other);
              again = false;
              late = true;
              await askForCheck();
            },
            checkByAnother: async (other) => {
              const own = asking;
              const connected = await core.connectAgent({
                name: "Cursor",
                client: "cursor",
                folderIds: [coast.id],
                propose: true,
              });
              const another = await connectLegacyAgent(connected.launch);
              agents.push(another);
              asking = { agent: another, pairingId: connected.pairing.id };
              await askForCheck();
              await checkOnce(other);
              asking = own;
              late = true;
              await askForCheck();
            },
          });
          if (abandoned) {
            page = await drawFresh();
            continue;
          }
        }
        if (options.newerAfterWrites !== undefined) {
          const newer = new Y.Doc();
          Y.applyUpdate(newer, Y.encodeStateAsUpdate(client.doc));
          const before = Y.encodeStateVector(newer);
          newer
            .getMap(MIND_SETTINGS_FIELD)
            .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
          const update = Y.encodeStateAsUpdate(newer, before);
          newer.destroy();
          let writes = 0;
          const off = core.on("mind.update", (event) => {
            if (event.mindId !== mindId || ++writes !== options.newerAfterWrites) return;
            off();
            void core.applyMindUpdate(mindId, update);
          });
        }
        const reportedRes = await call<AgentReported>("report_check", {
          mindId,
          task: page.task,
          results: page.sentences.map(({ n, text }) => ({
            n,
            verdict: headings.has(text) ? "nothing to check" : "not found",
            explanation: "The Documents don't say.",
          })),
          ...(references !== undefined && { references }),
        });
        if (options.newerAfterWrites !== undefined) {
          expect(reportedRes.isError, reportedRes.text).toBe(false);
          lastReport = reportedRes.data;
          break;
        }
        if (late) break;
        if (reportedRes.isError) {
          // Refused (e.g. a prose sentence changed while answering): retry with a fresh draw.
          page = await drawFresh();
          continue;
        }
        const reported = reportedRes.data as AgentReported;
        lastReport = reported;
        pages.push(reported);
        if (reported.sentences && reported.sentences.length > 0 && reported.task) {
          page = {
            ...page,
            task: reported.task,
            sentences: reported.sentences,
            references: reported.references,
            more: reported.more,
          };
          continue;
        }
        if (reported.next && !reported.counts) {
          page = await drawFresh();
          continue;
        }
        break;
      }
    };
    if (options.before) {
      await checkOnce(options.before);
      await askForCheck();
      again = true;
      for (const seen of [asked, drawn, pages]) seen.length = 0;
    }
    await checkOnce(answer);

    await client.settled();
    const { leftOut, counted, marked, withheld, toSend } = countsOf(client);
    const looked = services ? await core.checkReferences(mindId) : null;
    const judged = (texts: readonly string[]) =>
      paragraphs.filter(
        (paragraph) => !paragraph.startsWith("#") && texts.some((text) => paragraph.includes(text)),
      );
    return {
      asked,
      drawn,
      pages,
      lastReport,
      checked: judged(drawn),
      marked: judged(marked),
      leftOut,
      counted,
      withheld,
      toSend,
      lookedUp:
        looked?.kind === "checked" ? looked.references.map(({ reference }) => reference) : [],
      sent: (services?.requests ?? []).map(({ path }) =>
        decodeURIComponent(path.replace(/\+/g, " ")),
      ),
    };
  } finally {
    editableClient?.doc.destroy();
    for (const each of agents) await each.close();
    core.close();
    await services?.close();
  }
}

/** Gives the Note's paragraph that holds `said` the words `text`, as the User would. */
function rewrite(blocks: Y.XmlFragment, said: string, text: string): void {
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement) || !child.toString().includes(said)) continue;
    child.delete(0, child.length);
    child.insert(0, [new Y.XmlText(text)]);
  }
}

/** `count` entries long enough that a page of Antigravity's holds few beside its sentences. */
const longEntriesOf = (count: number) =>
  Array.from(
    { length: count },
    (_, at) =>
      `[${at + 1}] Aldridge, A., Bhatia, B. and Cole, M. (${2000 + (at % 24)}). Coastal sediment record ${at + 1} for the northern harbour berths, a survey over twenty years. Maritime Press, 14(2), 45-62.`,
  );
/** `count` entries, each three lines of a check. */
const entriesOf = (count: number) =>
  Array.from(
    { length: count },
    (_, at) =>
      `[${at + 1}] Aldridge, A. (${2001 + at}). Coastal Sediment Record ${at + 1}. Maritime Press, 14(2), 45-62.`,
  );
const berthsOf = (count: number) =>
  Array.from({ length: count }, (_, at) => `Berth ${at + 1} handled ${500 + at} vessels in 2025.`);

describe("a file checked from an AI's own app leaves its reference list out (#4244)", () => {
  test.each([
    [
      "English",
      false,
      "# References",
      PROSE,
      (n: number) => `[${n}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    ],
    [
      "Chinese",
      false,
      "# 参考文献",
      ZH_PROSE,
      (n: number) => `[${n}] 张三. 港口调查第${n}号[J]. 海洋科学, 2024, 1(2): 1-10.`,
    ],
    [
      "English without an answer",
      true,
      "# References",
      PROSE,
      (n: number) => `[${n}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    ],
    [
      "Chinese without an answer",
      true,
      "# 参考文献",
      ZH_PROSE,
      (n: number) => `[${n}] 张三. 港口调查第${n}号[J]. 海洋科学, 2024, 1(2): 1-10.`,
    ],
  ])(
    "asks once more about an empty reference answer in %s",
    async (_language, missing, heading, prose, makeEntry) => {
      const entries = Array.from({ length: 6 }, (_, at) => makeEntry(at + 1));
      const body = [
        ...prose,
        ...Array.from(
          { length: 12 },
          (_, n) =>
            `Berth ${n + 10} handled vessels ${"safely and without delays ".repeat(45)}in 2025.`,
        ),
      ];
      let answers = 0;
      const run = await checkFileFromOwnApp(
        ["# Coastal overview", ...body, heading, ...entries],
        (asked) => {
          answers++;
          return answers === 1 ? (missing ? undefined : []) : every(asked);
        },
      );
      expect(answers).toBe(2);
      expect(run.asked).toEqual([...entries, ...entries]);
      expect(run.checked).toEqual(body);
      for (const sentence of body)
        expect(run.drawn.filter((text) => text === sentence)).toHaveLength(1);
      expect(run.leftOut).toBe(entries.length);
    },
    120_000,
  );

  test("two empty reference answers leave every entry to be checked", async () => {
    const entries = Array.from(
      { length: 6 },
      (_, n) => `[${n + 1}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    );
    const body = [
      ...PROSE,
      ...Array.from(
        { length: 12 },
        (_, n) =>
          `Berth ${n + 10} handled vessels ${"safely and without delays ".repeat(45)}in 2025.`,
      ),
    ];
    let answers = 0;
    const run = await checkFileFromOwnApp(
      ["# Coastal overview", ...body, "# References", ...entries],
      () => {
        answers++;
        return [];
      },
    );
    expect(answers).toBe(2);
    expect(run.leftOut).toBe(0);
    expect(run.checked).toEqual([...body, ...entries]);
  }, 120_000);

  test("an empty answer about four entries is not asked again", async () => {
    const entries = Array.from(
      { length: 4 },
      (_, n) => `[${n + 1}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    );
    const body = [
      ...PROSE,
      ...Array.from(
        { length: 12 },
        (_, n) =>
          `Berth ${n + 10} handled vessels ${"safely and without delays ".repeat(45)}in 2025.`,
      ),
    ];
    let answers = 0;
    const run = await checkFileFromOwnApp(
      ["# Coastal overview", ...body, "# References", ...entries],
      () => {
        answers++;
        return [];
      },
    );
    expect(answers).toBe(1);
    expect(run.leftOut).toBe(0);
    expect(run.checked).toEqual([...body, ...entries]);
  }, 120_000);

  test("an unanswered list is checked when no other sentence remains", async () => {
    const entries = Array.from(
      { length: 6 },
      (_, n) => `[${n + 1}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
    );
    const run = await checkFileFromOwnApp(
      ["# Coastal overview", ...PROSE, "# References", ...entries],
      () => [],
    );
    expect(run.leftOut).toBe(0);
    expect(run.checked).toEqual([...PROSE, ...entries]);
    expect(run.asked.length).toBeLessThanOrEqual(12);
  }, 120_000);

  test.each([5, 6])(
    "%i entries in one paragraph count for the retry",
    async (count) => {
      const entries = Array.from(
        { length: count },
        (_, n) => `[${n + 1}] Smith, J. (2024). Harbour Research ${n}. Maritime Press, 1(2), 1-10.`,
      );
      const body = [
        ...PROSE,
        ...Array.from(
          { length: 12 },
          (_, n) =>
            `Berth ${n + 10} handled vessels ${"safely and without delays ".repeat(45)}in 2025.`,
        ),
      ];
      let answers = 0;
      const run = await checkFileFromOwnApp(
        ["# Coastal overview", ...body, "# References", entries.join(" ")],
        (asked) => {
          answers++;
          return answers === 1 ? [] : every(asked);
        },
      );
      expect(answers).toBe(2);
      expect(run.asked).toEqual([...entries, ...entries]);
      expect(run.checked).toEqual(body);
      expect(run.leftOut).toBe(entries.length);
    },
    120_000,
  );

  test("prose under References stays checkable after an empty answer", async () => {
    const prose = Array.from(
      { length: 6 },
      (_, n) => `Smith, J. (2025) reported that ${511 + n} vessels called at Berth 1.`,
    );
    let answers = 0;
    const run = await checkFileFromOwnApp(
      ["# Coastal overview", ...PROSE, "# References", ...prose],
      () => {
        answers++;
        return [];
      },
    );
    expect(answers).toBeLessThanOrEqual(2);
    expect(run.leftOut).toBe(0);
    expect(run.checked).toEqual([...PROSE, ...prose]);
  }, 120_000);

  // protects=a file without a reference list on the own-app route gets no references field, leaves nothing out, and checks every prose sentence; fails_when=a page carries references or the card counts left-out entries
  test("a file without a reference list asks nothing about references and leaves nothing out", async () => {
    const run = await checkFileFromOwnApp(["# Harbour report", ...PROSE]);
    expect(run.asked).toEqual([]);
    expect(run.pages.every((page) => page.references === undefined)).toBe(true);
    expect(run.checked).toEqual(PROSE);
    expect(run.marked).toEqual(PROSE);
    expect(run.leftOut).toBe(0);
    expect(run.lastReport?.counts?.needLook).toBe(PROSE.length);
  });

  // protects=a file checked via either the Ask link or a copied check request leaves confirmed entries out of sentences and counts, shows them on the card, and looks them up without sending sentences; fails_when=an entry is checked as a sentence, left uncounted on the card, or a sentence is sent to lookup
  test.each([
    ["Antigravity", { client: "antigravity" as const }],
    ["Cursor", { client: "cursor" as const }],
    ["Gemini CLI", { client: "gemini-cli" as const }],
  ])(
    "confirmed entries are left out, counted on the card, and looked up (%s)",
    async (_, opts) => {
      const run = await checkFileFromOwnApp(
        ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
        reader,
        { ...opts, lookUp: true },
      );
      expect(run.asked).toEqual([ALDRIDGE, BHATIA, COLE]);
      expect(run.checked).toEqual(PROSE);
      expect(run.marked).toEqual(PROSE);
      expect(run.leftOut).toBe(3);
      expect(run.lastReport?.counts?.needLook).toBe(PROSE.length);
      expect(run.lookedUp).toHaveLength(3);
      expect(run.sent.filter((req) => req.includes("vessels"))).toEqual([]);
    },
    60_000,
  );

  // protects=a long report with 80 prose sentences and 40 long references fits inside Antigravity's 10,000-byte bound, leaves all 40 entries out, and checks all 80 prose sentences; fails_when=full prose pages starve the reference list or any response exceeds the bound
  test("a long report with 80 prose sentences and 40 references leaves all 40 out on Antigravity", async () => {
    const prose = Array.from(
      { length: 80 },
      (_, at) => `Berth ${at + 1} handled ${500 + at} vessels during the 2025 harbour survey.`,
    );
    const entries = Array.from(
      { length: 40 },
      (_, at) =>
        `[${at + 1}] Aldridge, A., Bhatia, B. and Cole, M. (${2000 + at}). Coastal sediment transport and harbour dredging records for berth ${at + 1}, a long-run survey. Journal of Maritime Studies, ${at + 1}(2), ${10 + at}-${30 + at}. doi:10.5555/jms.${2000 + at}.${at + 1}`,
    );
    const run = await checkFileFromOwnApp([
      "# Harbour report",
      ...prose,
      "# References",
      ...entries,
    ]);
    expect(run.asked).toHaveLength(40);
    expect(run.checked).toEqual(prose);
    expect(run.leftOut).toBe(40);
    expect(run.lastReport?.counts?.needLook).toBe(80);
  }, 60_000);

  // protects=when the model omits references, gives [], invalid numbers, or a non-array, every entry is checked as sentences (fail closed); fails_when=any entry is dropped unjudged
  const invalidAnswers: readonly (readonly [string, Answer])[] = [
    ["omitted", () => undefined],
    ["empty list", () => []],
    ["unknown number", () => [999]],
    ["mixed unknown number", () => [1, 999]],
    ["non-array", () => "1"],
  ];
  test.each(invalidAnswers)(
    "an unanswered or invalid references answer (%s) checks every entry as sentences",
    async (_, answer) => {
      const run = await checkFileFromOwnApp(
        ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
        answer,
      );
      expect(run.checked).toEqual([...PROSE, ALDRIDGE, BHATIA, COLE]);
      expect(run.leftOut).toBe(0);
    },
    60_000,
  );

  // protects=an entry the model omits is handed on the next page and checked as a sentence, while named entries stay left out; fails_when=the omitted entry is dropped
  test("an entry the model omits is checked on the next page", async () => {
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      (asked) => reader(asked.filter(({ text }) => text !== BHATIA)),
    );
    expect(run.checked).toEqual([...PROSE, BHATIA]);
    expect(run.leftOut).toBe(2);
  });

  // protects=a wrapped 3-entry list counts as 3, and a Block of a wrapped entry the model omits is checked alone; fails_when=wrapped entries miscount, or the omitted Block goes unjudged
  test("wrapped reference list stays 3 entries; an omitted line is checked", async () => {
    const wrapped = [
      "Cole, M. (2019). Widgets and the tide. In: Journal of Maritime",
      "Springer,",
      "Smith, J. (2020). Harbour sediment transport. Marine Geology, 14(2), 1-10.",
      "Jones, K. (2021). Coastal currents in winter. Ocean Science. doi:10.5555/winter.2021",
    ];
    const whole = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ...wrapped],
      every,
    );
    expect(whole.checked).toEqual(PROSE);
    expect(whole.leftOut).toBe(3);

    const partial = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ...wrapped],
      (asked) => every(asked.filter(({ text }) => text !== "Springer,")),
    );
    expect(partial.checked).toEqual([...PROSE, "Springer,"]);
    expect(partial.leftOut).toBe(3);
  });

  // protects=abandoning a page before reporting forgets its asked entries so the next check_mind_yourself asks again; fails_when=abandoned entries are skipped or never re-asked
  test("a model that walks away from page 1 and draws again is asked about the list again", async () => {
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      reader,
      {
        beforeFirstReport: async ({ abandon }) => {
          abandon();
        },
      },
    );
    expect(run.asked).toEqual([ALDRIDGE, BHATIA, COLE, ALDRIDGE, BHATIA, COLE]);
    expect(run.checked).toEqual(PROSE);
    expect(run.leftOut).toBe(3);
  });

  // protects=an entry edited while the model answers is checked as a sentence on the next page, while unchanged entries stay left out; fails_when=edited words are silently left out
  test("an entry edited while the model answers is checked on the next page", async () => {
    const added = "Berth 9 handled 999 vessels in 2025.";
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      every,
      {
        editableNote: true,
        beforeFirstReport: async ({ edit }) => {
          await edit((blocks) => rewrite(blocks, "Bhatia", `${BHATIA} ${added}`));
        },
      },
    );
    expect(run.drawn.some((line) => line.includes(added))).toBe(true);
    expect(run.leftOut).toBe(2);
  });

  // protects=when a report is refused because a prose sentence changed, the retry asks about the list again; fails_when=the retry loses the list
  test("a report refused for a changed prose sentence still asks about the list on retry", async () => {
    const updated = "Berth 1 handled 512 vessels in 2025.";
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      reader,
      {
        editableNote: true,
        beforeFirstReport: async ({ edit }) => {
          await edit((blocks) => rewrite(blocks, "511 vessels", updated));
        },
      },
    );
    expect(run.drawn).toContain(updated);
    expect(run.leftOut).toBe(3);
  });

  // protects=a check with again:true on the own-app route leaves named entries out and checks omitted entries on the next page without dropping any sentence; fails_when=an omitted entry is dropped or an entry is checked twice
  test("again:true leaves named entries out and checks omitted ones", async () => {
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      (asked) => reader(asked.filter(({ text }) => text !== BHATIA)),
      { again: true },
    );
    expect(run.checked).toEqual([...PROSE, BHATIA]);
    expect(run.leftOut).toBe(2);
  });

  // protects=an entry an earlier check judged as a sentence, left out by a check of every sentence again, loses its old mark: the card's marks, its count and the report's agree; fails_when=a line is marked "not found" and counted as left out at once
  test("checking again leaves out entries an earlier check judged, their old marks gone", async () => {
    const prose = berthsOf(12);
    const entries = entriesOf(5);
    const paragraphs = ["# Harbour report", ...prose, "# References", ...entries];
    const judged = await checkFileFromOwnApp(paragraphs, () => undefined);
    expect(judged.marked).toEqual([...prose, ...entries]);
    expect(judged.leftOut).toBe(0);

    const run = await checkFileFromOwnApp(paragraphs, reader, { before: () => undefined });
    expect(run.asked).toEqual(entries);
    expect(run.checked).toEqual(prose);
    expect(run.marked).toEqual(prose);
    expect(run.counted).toEqual(prose);
    expect(run.leftOut).toBe(5);
    expect(run.lastReport?.counts?.needLook).toBe(prose.length);
  });

  // protects=of entries an earlier check judged, only those the model names lose their marks: one it omits is judged again and keeps one; fails_when=a line left unnamed ends with no mark, or a named one keeps it
  test("checking again, an entry the model omits is judged again and stays marked", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE];
    const run = await checkFileFromOwnApp(
      paragraphs,
      (asked) => reader(asked.filter(({ text }) => text !== BHATIA)),
      { before: () => undefined },
    );
    expect(run.checked).toEqual([...PROSE, BHATIA]);
    expect(run.marked).toEqual([...PROSE, BHATIA]);
    expect(run.leftOut).toBe(2);
  });

  // protects=a page with room for no entry beside its last sentence doesn't end the check: what is left of the list goes as sentences or is asked about, none stranded; fails_when=the check says it is done while entries are neither judged nor left out
  test.each([false, true])(
    "a list longer than its last sentence's page has room for: none is left undecided (again: %s)",
    async (again) => {
      const huge = longSentence(7_500);
      const entries = longEntriesOf(60);
      const run = await checkFileFromOwnApp(
        ["# References", ...entries, "# Appendix", huge],
        reader,
        { again },
      );
      expect(run.drawn).toContain(huge);
      const judged = entries.filter((entry) => run.drawn.some((line) => entry.startsWith(line)));
      expect(judged.length).toBeGreaterThan(0);
      expect(run.leftOut + judged.length).toBe(entries.length);
      expect(run.counted.filter((line) => !run.drawn.includes(line))).toEqual([]);
      expect(run.lastReport?.counts).toBeDefined();
    },
  );

  // protects=when a single sentence fills most of Antigravity's 10,000-byte bound, it is still checked and every remaining entry is either left out or checked (0 lost); fails_when=the sentence is marked too long or any entry is stranded
  test("a long sentence filling most of Antigravity's bound still goes, with zero entries lost", async () => {
    const huge = longSentence(7_500);
    const entries = Array.from(
      { length: 20 },
      (_, at) =>
        `[${at + 1}] Aldridge, A. (${2000 + at}). Coastal Sediment Record ${at + 1}. Maritime Press, 14(2), 45-62.`,
    );
    const run = await checkFileFromOwnApp([huge, "# References", ...entries], reader);
    expect(run.drawn).toContain(huge);
    const checkedEntries = entries.filter((entry) =>
      run.drawn.some((line) => entry.startsWith(line)),
    );
    expect(run.leftOut + checkedEntries.length).toBe(entries.length);
  });

  // protects=a newer version of the app taking the file over while a report lands ends the check as it does with no list: the results stand, the report says why it ends, and no entry is left out; fails_when=the report's answer about the list has it refused, or an entry counts as left out
  test.each([1, 2])(
    "a newer version taking the file over after %i of a report's writes",
    async (newerAfterWrites) => {
      const run = await checkFileFromOwnApp(
        ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
        reader,
        { newerAfterWrites, editableNote: true },
      );
      expect(run.lastReport?.next).toContain(translate("en", "error.mind.newerVersionEdit"));
      expect(run.marked).toEqual(PROSE);
      expect(run.leftOut).toBe(0);
    },
  );

  // protects=when the only sentence left beside a list still waiting is too long for any page, the entries go on, each left out or checked; fails_when=the check ends with entries neither asked about nor judged
  test("a sentence too long for any page, left alone with a waiting list, strands no entry", async () => {
    const entries = longEntriesOf(60);
    const run = await checkFileFromOwnApp(
      ["# References", ...entries, longSentence(12_000)],
      reader,
    );
    const judged = entries.filter((entry) => run.drawn.some((line) => entry.startsWith(line)));
    expect(run.asked.length).toBeGreaterThan(0);
    expect(run.leftOut + judged.length).toBe(entries.length);
    expect(run.lastReport?.counts).toBeDefined();
  }, 60_000);

  // protects=if every sentence of the body is too long for any page, the entries are still asked about beside the list's heading; fails_when=the check ends with 0 entries checked and 0 left out
  test("when every sentence of the body is too long, the entries are still asked about", async () => {
    const entries = [ALDRIDGE, BHATIA, COLE];
    const run = await checkFileFromOwnApp(
      [longSentence(12_000), "# References", ...entries],
      reader,
    );
    expect(run.asked).toEqual(entries);
    expect(run.checked).toEqual([]);
    expect(run.leftOut).toBe(3);
  });

  // protects=a sentence that grows too long for any page while a list still waits doesn't end the check: the page it leaves empty gives the entries instead, and the model is told of it; fails_when=the model is told nothing is left while entries are neither asked about nor judged, or isn't told of the sentence
  test("a sentence grown too long for any page while the list waits doesn't end the check", async () => {
    const entries = longEntriesOf(300);
    const said = "Berth 9 was dredged in May.";
    const fresh: AgentCheckTask[] = [];
    const run = await checkFileFromOwnApp(
      ["# References", ...entries, "# Appendix", said],
      reader,
      {
        client: "cursor",
        editableNote: true,
        reportOf: (page) => !page.references,
        beforeFirstReport: async ({ edit, draw }) => {
          await edit((blocks) => rewrite(blocks, said, longSentence(150_000)));
          fresh.push(await draw());
        },
      },
    );
    const judged = entries.filter((entry) => run.drawn.some((line) => entry.startsWith(line)));
    expect(run.asked.length).toBeGreaterThan(0);
    expect(run.asked.length).toBeLessThan(entries.length);
    expect(fresh[0]?.sentences.length).toBeGreaterThan(0);
    expect(fresh[0]?.more).toContain(
      translate("en", "agents.check.sentenceTooLong.one", { count: 1 }),
    );
    expect(run.leftOut + judged.length).toBe(entries.length);
  }, 60_000);

  // protects=a late report's answer about the list never undoes a later check of every sentence again: entries that one judged keep their results; fails_when=the earlier page's answer takes the later marks off and leaves the entries out
  test("a late answer about the list leaves what a later check judged as it is", async () => {
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      reader,
      { beforeFirstReport: ({ checkAgain }) => checkAgain(() => []) },
    );
    expect(run.marked).toEqual([...PROSE, ALDRIDGE, BHATIA, COLE]);
    expect(run.leftOut).toBe(0);
  });

  // protects=the same when the later check is another connected AI's: what it judged keeps its results; fails_when=only this AI's own later checks count, and the late answer takes the other's marks off
  test("a late answer about the list leaves what another AI's later check judged as it is", async () => {
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      reader,
      { beforeFirstReport: ({ checkByAnother }) => checkByAnother(() => []) },
    );
    expect(run.marked).toEqual([...PROSE, ALDRIDGE, BHATIA, COLE]);
    expect(run.leftOut).toBe(0);
  });

  // protects=a late report's answer still counts for the entries a check begun since hasn't asked about, each by the number its page gave it; fails_when=one entry asked about since makes the whole answer none, and the others are checked for it
  test("a late answer still leaves out the entries no later check asked about", async () => {
    const entries = longEntriesOf(36);
    let since: readonly string[] = [];
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ...entries],
      reader,
      {
        editableNote: true,
        beforeFirstReport: async ({ edit, beginAgain }) => {
          await edit((blocks) => {
            const added = new Y.XmlElement("paragraph");
            added.insert(0, [new Y.XmlText(longSentence(5_000))]);
            blocks.insert(0, [added]);
          });
          since = ((await beginAgain()).references ?? []).map(({ text }) => text);
        },
      },
    );
    expect(run.asked).toEqual(entries);
    expect(since.length).toBeGreaterThan(0);
    expect(since.length).toBeLessThan(entries.length);
    expect(run.leftOut).toBe(entries.length - since.length);
  });

  // protects=a late report's verdicts never mark lines a later check left out: a line is judged or left out, never both; fails_when=an entry counts as left out and carries a mark
  test("late verdicts leave what a later check left out as it is", async () => {
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      () => [],
      {
        reportOf: (page) => page.sentences.some(({ text }) => ALDRIDGE.startsWith(text)),
        beforeFirstReport: ({ checkAgain }) => checkAgain(reader),
      },
    );
    expect(run.marked).toEqual(PROSE);
    expect(run.leftOut).toBe(3);
  });

  // protects=an answer about the list counts only for the Blocks its own page showed: a page taken again after the list changed asks under a task of its own; fails_when=the first page's number leaves out the entry that has that number now
  test("an answer to an earlier page never names an entry of a later one", async () => {
    const run = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE],
      (asked) => asked.filter(({ text }) => text === ALDRIDGE).map(({ b }) => b),
      {
        editableNote: true,
        beforeFirstReport: async ({ edit, draw }) => {
          await edit((blocks) => {
            const at = blocks.toArray().findIndex((child) => child.toString().includes("Aldridge"));
            blocks.delete(at, 1);
          });
          await draw();
        },
      },
    );
    expect(run.marked).toEqual([...PROSE, BHATIA, COLE]);
    expect(run.leftOut).toBe(0);
  });

  // protects=of two identical entries only the named Block is left out, and a body copy of an entry is still checked; fails_when=a Block key leaks across identical text
  test("duplicate entries and a body copy of an entry are handled per Block", async () => {
    const dup = await checkFileFromOwnApp(
      ["# Harbour report", ...PROSE, "# References", ALDRIDGE, ALDRIDGE, COLE],
      (asked) => [
        asked.findIndex(({ text }) => text === ALDRIDGE) + 1,
        ...reader(asked.filter(({ text }) => text === COLE)),
      ],
    );
    expect(dup.leftOut).toBe(2);
    expect(dup.drawn.some((line) => ALDRIDGE.includes(line))).toBe(true);

    const bodyCopy = await checkFileFromOwnApp(
      ["# Harbour report", ALDRIDGE, ...PROSE, "# References", ALDRIDGE, BHATIA],
      every,
    );
    expect(bodyCopy.leftOut).toBe(2);
    expect(bodyCopy.drawn.some((line) => ALDRIDGE.includes(line))).toBe(true);
  });

  // protects=a sentence that is a paragraph of its own between two entries, which the model doesn't name, is checked, and the entries beside it are still left out, counted and sent without its words; fails_when=it goes unchecked with the entry before it, the card's count is off, or the entry before it is neither checked nor looked up
  test.each([
    [
      "English",
      ["# Harbour report", ...PROSE, "# References"],
      [ALDRIDGE, BHATIA],
      ["1. Recommendation: upgrade shore power at Berth 1 next year.", ...BETWEEN],
    ],
    [
      "Chinese",
      ["# 港口报告", ...ZH_PROSE, "# 参考文献"],
      [ZH[0], ZH[1]],
      ["1. 建议：明年为一号泊位升级岸电设备。", ...ZH_BETWEEN],
    ],
  ] as const)(
    "a sentence between two entries is checked (%s)",
    async (_, before, [first, second], sentences) => {
      for (const sentence of sentences) {
        const { checked, marked, leftOut, toSend } = await checkFileFromOwnApp([
          ...before,
          first,
          sentence,
          second,
        ]);
        const judged = [...before.filter((line) => !line.startsWith("#")), sentence];
        expect({ sentence, checked, marked, leftOut, toSend }).toEqual({
          sentence,
          checked: judged,
          marked: judged,
          leftOut: 2,
          toSend: [first, second],
        });
      }
    },
    180_000,
  );

  // protects=every English sentence listed in #4244's second box stays checked on the own-app route, even when the model names every Block it is asked about; fails_when=any listed sentence is left out or lost
  test.each([
    ["a careful reader", reader],
    ["a model that names every Block", every],
  ])(
    "every English sentence in #4244's second box is still checked (%s)",
    async (_, answer) => {
      const verified = "The sources below were checked against the 2025 maritime register.";
      const cases: readonly (readonly [
        heading: string,
        lines: readonly string[],
        leftOut: number,
      ])[] = [
        ["# References", [verified], 0],
        ["# References", [verified, ALDRIDGE, BHATIA], 2],
        ["# Literature", [verified], 0],
        ["# Literature", [verified, ALDRIDGE, BHATIA], 2],
        ["# Literature", [SMITHS[0], SMITHS[3].replace("Berth 1", "Berth 2")], 0],
        ...[
          "We recommend upgrading shore power at Berth 1 next year.",
          "1. Recommendation: upgrade shore power at Berth 1 next year.",
          "this result supports upgrading shore power at Berth 1 next year.",
          ...SMITHS,
          "Yes.",
          "Revenue.",
          "Conclusion",
          "ท่าเรือรับเรือ 511 ลำในปี 2025.",
          "부산항은 2025년에 511척의 선박을 받았다.",
        ].map((sentence) => ["# References", [ALDRIDGE, BHATIA, sentence], 2] as const),
        ...SMITHS.map((sentence) => ["# References", [...UNNUMBERED, sentence], 2] as const),
        ...SMITHS.map((sentence) => ["# Literature", [...UNNUMBERED, sentence], 2] as const),
      ];
      for (const [heading, lines, leftOutCount] of cases) {
        const expected = lines.filter((line) => ![ALDRIDGE, BHATIA, ...UNNUMBERED].includes(line));
        const run = await checkFileFromOwnApp(
          ["# Harbour report", ...PROSE, heading, ...lines],
          answer,
        );
        expect({ heading, lines, checked: run.checked }).toEqual({
          heading,
          lines,
          checked: [...PROSE, ...expected],
        });
        expect({ heading, lines, leftOut: run.leftOut }).toEqual({
          heading,
          lines,
          leftOut: leftOutCount,
        });
      }
    },
    180_000,
  );

  // protects=every Simplified Chinese sentence listed in #4244's second box stays checked on the own-app route, even when the model names every Block it is asked about; fails_when=any listed Chinese sentence is left out or lost
  test.each([
    ["a careful reader", reader],
    ["a model that names every Block", every],
  ])(
    "every Simplified Chinese sentence in #4244's second box is still checked (%s)",
    async (_, answer) => {
      const [first, second] = ZH;
      const zhUnnumbered = [first, second].map((entry) => entry.replace(/^\[\d+\] /, ""));
      const verified = "以下文献均已与 2025 年海事登记册核对。";
      const cases: readonly (readonly [
        heading: string,
        lines: readonly string[],
        leftOut: number,
      ])[] = [
        ["# 参考资料", [verified], 0],
        ["# 参考资料", [verified, first, second], 2],
        ["# 参考文献", [verified], 0],
        ["# 参考文献", [verified, first, second], 2],
        ...[
          "我们认为青港明年应当升级岸电设备。",
          "1. 建议：明年为一号泊位升级岸电设备。",
          "张三报告称 2025 年有 511 艘船停靠一号泊位。",
          ZHANG,
          "是。",
          "收入。",
          "结论",
        ].map((sentence) => ["# 参考文献", [first, second, sentence], 2] as const),
        ["# 参考文献", [...zhUnnumbered, ZHANG], 2],
      ];
      for (const [heading, lines, leftOutCount] of cases) {
        const expected = lines.filter((line) => ![first, second, ...zhUnnumbered].includes(line));
        const run = await checkFileFromOwnApp(
          ["# 港口报告", ...ZH_PROSE, heading, ...lines],
          answer,
        );
        expect({ heading, lines, checked: run.checked }).toEqual({
          heading,
          lines,
          checked: [...ZH_PROSE, ...expected],
        });
        expect({ heading, lines, leftOut: run.leftOut }).toEqual({
          heading,
          lines,
          leftOut: leftOutCount,
        });
      }
    },
    180_000,
  );

  // protects=paragraphs of ten Chinese entries each, as a PDF's list can come out, are asked about entry by entry and left out from an AI's own app too, every page inside Antigravity's bound (#4244); fails_when=ten entries at once don't fit a page and the whole list is checked as sentences
  test("a list of ten entries a paragraph is left out inside Antigravity's bound", async () => {
    const entry = (n: number) =>
      `[${n}] 张三, 李四. 海岸小部件与潮汐沉积物分布的长期观测研究第${n}号报告[J]. 海洋科学, 2019, 12(3): 1-10.`;
    const paragraphOf = (from: number) =>
      Array.from({ length: 10 }, (_, at) => entry(from + at)).join(" ");
    const { asked, checked, leftOut } = await checkFileFromOwnApp(
      ["# 港口报告", ...ZH_PROSE, "# 参考文献", paragraphOf(1), paragraphOf(11)],
      every,
    );
    expect(asked).toEqual(Array.from({ length: 20 }, (_, at) => entry(at + 1)));
    expect(checked).toEqual(ZH_PROSE);
    expect(leftOut).toBe(20);
  }, 60_000);
});
