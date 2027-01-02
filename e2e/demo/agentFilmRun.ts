import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  noteCheck,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "../app";
import {
  assertNoBuiltInChatModel,
  launchWithOwnAi,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { writeNorthwindPapers } from "./agentDocuments";
import {
  atSurface,
  type Box,
  claudeCode,
  FULL_SURFACE,
  film,
  HALF_SURFACE,
  keepStream,
  liveOwnAiEnv,
  pointer,
  type StreamEvent,
  seedModels,
  selectAppModel,
  sleep,
  type Turn,
} from "./agentTake";

const SHIPPED = resolve(__dirname, "../../resources/examples");
/** The verdicts of IncarnaMind's check the film is about: a sentence the Documents don't bear out. */
const MARKED = /Overstated|Partly supported|Contradicted|夸大|部分有依据|与文档矛盾/;

interface RehearsedCopy {
  title: string;
  wrong: string;
  fixed: string;
  sourceQuote: string;
  explanation: string;
  reply: string;
  fixReply: string;
  intro: string;
  introQuote: string;
  h1Quote: string;
  amendmentQuote: string;
  presentationQuote: string;
  leedsQuote: string;
  tableHeading: [string, string, string];
  rows: [[string, string, string], [string, string, string], [string, string, string]];
  chartTitle: string;
  after: string[];
}

interface FilmWords {
  folders: { credit: string; contracts: string; reports: string };
  exportFolder: string;
  request: string;
  rehearsed: RehearsedCopy;
}

const WORDS: Record<"en" | "zh-CN", FilmWords> = {
  en: {
    folders: { credit: "Northwind Retail", contracts: "Contracts", reports: "Market reports" },
    exportFolder: "Credit Committee",
    request:
      "In IncarnaMind, write a credit memo on Northwind Retail for Monday's credit committee from my files, with a chart of its leverage against the covenant limit.",
    rehearsed: {
      title: "Credit memo: Northwind Retail",
      wrong:
        "Net debt doubled in the third quarter to £1,190 million, breaching the 3.5x leverage covenant.",
      fixed:
        "Net debt rose modestly to £1,190 million on 26 September 2026 (3.1x LTM EBITDA), remaining within the 3.5x leverage covenant.",
      sourceQuote:
        "Net debt was £1,190 million on 26 September 2026, and EBITDA for the last twelve months was £384 million: net debt to EBITDA of 3.1 times, up from 2.7 times at the half year. We met the leverage covenant at the September test.",
      explanation:
        "The Q3 trading update reports net debt of £1,190m (up from £1,150m at H1, not doubled) and confirms Northwind met the 3.5x September leverage covenant at 3.1x.",
      reply:
        "I drafted the credit memo for Northwind Retail in your Northwind Retail folder with a chart comparing net debt to EBITDA against the covenant limit.",
      fixReply: "Updated the sentence to match the Q3 2026 trading update.",
      intro:
        "Northwind Retail reported Q3 2026 revenue of £1,284 million and lowered full-year underlying EBITDA guidance to £400 million–£420 million.",
      introQuote:
        "We now expect underlying EBITDA for the full year of £400 million to £420 million (July: £420 million to £440 million).",
      h1Quote:
        "Net debt was £1,150 million on 27 June 2026, and EBITDA for the last twelve months was £426 million: net debt to EBITDA of 2.7 times.",
      amendmentQuote:
        "Clause 7.1 of the Agreement is replaced as follows: the Company shall ensure that Leverage in respect of each Relevant Period ending on a Quarter Date falling on or after 31 December 2026 does not exceed 3.25:1.",
      presentationQuote: "about 2.9x",
      leedsQuote:
        "The Leeds fulfilment centre will open in the first quarter of 2027, a quarter later than planned, and we expect the online margin to recover from then.",
      tableHeading: ["Period", "Net debt to EBITDA (x)", "Covenant limit (x)"],
      rows: [
        ["H1 2026", "2.7", "3.5"],
        ["Q3 2026", "3.1", "3.5"],
        ["Q4 2026E", "2.9", "3.25"],
      ],
      chartTitle: "Net debt to EBITDA against covenant limit",
      after: [
        "The amendment letter of 30 June 2026 lowers the leverage limit to 3.25:1 for quarter dates on or after 31 December 2026.",
        "The Leeds fulfilment centre will open in Q1 2027, a quarter later than planned, and the committee should ask for the next compliance certificate before approving further exposure.",
      ],
    },
  },
  "zh-CN": {
    folders: { credit: "Northwind Retail", contracts: "合同", reports: "政府工作报告" },
    exportFolder: "信贷委员会",
    request:
      "请在 IncarnaMind 里根据我的文件，为周一的信贷委员会写一份关于 Northwind Retail 的信贷备忘录，配一张杠杆率对照契约上限的图表。",
    rehearsed: {
      title: "Northwind Retail 信贷备忘录",
      wrong: "第三季度净债务翻倍至 11.90 亿英镑，已突破 3.5 倍杠杆率上限。",
      fixed:
        "2026 年 9 月 26 日净债务小幅升至 11.90 亿英镑（过去十二个月 EBITDA 的 3.1 倍），仍在 3.5 倍杠杆率上限以内。",
      sourceQuote:
        "2026 年 9 月 26 日净债务为 11.90 亿英镑，过去十二个月 EBITDA 为 3.84 亿英镑，净债务与 EBITDA 之比为 3.1 倍，半年末为 2.7 倍。我们通过了 9 月的杠杆率测试。",
      explanation:
        "第三季度经营更新显示净债务为 11.90 亿英镑（较半年末 11.50 亿英镑小幅上升，并非翻倍），且 3.1 倍的杠杆率通过了 9 月 3.5 倍上限测试。",
      reply:
        "已在 Northwind Retail 文件夹中起草信贷备忘录，并附上净债务与 EBITDA 之比对照契约上限的图表。",
      fixReply: "已按 2026 年第三季度经营更新修改该句。",
      intro:
        "Northwind Retail 2026 年第三季度收入为 12.84 亿英镑，全年基础 EBITDA 指引下调至 4.00 亿至 4.20 亿英镑。",
      introQuote:
        "我们现在预计全年基础 EBITDA 为 4.00 亿至 4.20 亿英镑（7 月时为 4.20 亿至 4.40 亿英镑）。",
      h1Quote:
        "2026 年 6 月 27 日净债务为 11.50 亿英镑，过去十二个月 EBITDA 为 4.26 亿英镑，净债务与 EBITDA 之比为 2.7 倍。",
      amendmentQuote:
        "协议第 7.1 条修改如下：对于截止于 2026 年 12 月 31 日或之后的季度日的每一相关期间，公司应确保杠杆率不超过 3.25 倍。",
      presentationQuote: "约 2.9 倍",
      leedsQuote:
        "利兹配送中心将于 2027 年第一季度投入使用，比原计划晚一个季度，我们预计线上毛利率届时开始回升。",
      tableHeading: ["期间", "净债务 / EBITDA（倍）", "契约上限（倍）"],
      rows: [
        ["2026 上半年", "2.7", "3.5"],
        ["2026 第三季度", "3.1", "3.5"],
        ["2026 年底预测", "2.9", "3.25"],
      ],
      chartTitle: "净债务与 EBITDA 之比对照契约上限",
      after: [
        "2026 年 6 月 30 日的贷款修订函将 2026 年 12 月 31 日及之后季度日的杠杆率上限下调至 3.25 倍。",
        "利兹配送中心将推迟至 2027 年第一季度投入使用，建议信贷委员会在批准新增授信前要求提交下一期合规证明。",
      ],
    },
  },
};

interface SearchPassage {
  passageId?: string;
  document?: string;
  text?: string;
}

function buildRehearsedMarkdown(
  copy: RehearsedCopy,
  cites: {
    h1?: string;
    q3?: string;
    limit35?: string;
    limit325?: string;
    presentation?: string;
  },
): string {
  const tag = (handle?: string) => (handle ? ` ${handle}` : "");
  const [h0, h1, h2] = copy.tableHeading;
  const [r0, r1, r2] = copy.rows;
  const table = [
    `| ${h0} | ${h1} | ${h2} |`,
    "| --- | --- | --- |",
    `| ${r0[0]} | ${r0[1]}${tag(cites.h1)} | ${r0[2]}${tag(cites.limit35)} |`,
    `| ${r1[0]} | ${r1[1]}${tag(cites.q3)} | ${r1[2]}${tag(cites.limit35)} |`,
    `| ${r2[0]} | ${r2[1]}${tag(cites.presentation)} | ${r2[2]}${tag(cites.limit325)} |`,
  ];
  return [
    copy.intro,
    copy.wrong,
    table.join("\n"),
    ["```chart", JSON.stringify({ kind: "bar", title: copy.chartTitle }), "```"].join("\n"),
    ...copy.after,
  ].join("\n\n");
}

function handleForClause(passage: SearchPassage | undefined, pattern: RegExp): string | undefined {
  const text = passage?.text ?? "";
  const matches = [...text.matchAll(/(\[:\d+\.\d+[a-z]{2}\])\s*([^[]*)/gu)];
  const matched = matches.find(([, , clause]) => pattern.test(clause ?? ""));
  return matched?.[1] ?? matches[0]?.[1];
}

async function waitForAllPreviewsSettled(window: Page): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(() => {
          const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="all-item"]')];
          if (cards.length === 0) return false;
          const visible = cards.filter((card) => {
            const rect = card.getBoundingClientRect();
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              rect.top < globalThis.innerHeight &&
              rect.bottom > 0
            );
          });
          if (visible.length === 0) return false;
          const imgs = visible.flatMap((card) => [
            ...card.querySelectorAll<HTMLImageElement>("img"),
          ]);
          const allImgsLoaded = imgs.every((img) => img.complete && img.naturalWidth > 0);
          return imgs.length > 0 && allImgsLoaded;
        }),
      { timeout: 20_000, intervals: [250] },
    )
    .toBe(true)
    .catch(() => undefined);
  await sleep(600);
}

async function scrollSmoothly(window: Page, deltaY: number): Promise<void> {
  for (let left = deltaY; Math.abs(left) > 1; ) {
    const step = Math.sign(left) * Math.min(44, Math.abs(left));
    await window.mouse.wheel(0, step);
    left -= step;
    await sleep(16);
  }
  await sleep(500);
}

export interface AgentFilmOptions {
  language?: "en" | "zh-CN";
  /** Output folder for frames, streams, and take.json when filming; omitted in dry-run proof. */
  outDir?: string;
  writer?: string;
  /** Run with the scripted stand-in instead of a live Claude Code CLI. */
  rehearse?: boolean;
  /** Keep app frames and shots; false skips video capture and cinematic sleeps. */
  recordFilm?: boolean;
}

/**
 * Runs the agent film story end to end:
 * (a) Side by side: Claude Code writes the Northwind credit memo with a leverage chart into the app.
 * (b) App alone: press Check in the Note, inspect the flagged mark, open the source at its place,
 *     return to the Note, and have the sentence corrected so the mark clears.
 * (c) Save the memo as a Word file and show where it was saved.
 */
export async function runAgentFilm(options: AgentFilmOptions = {}): Promise<{
  outcome: string;
  marks: Record<string, number>;
}> {
  const language = options.language ?? "en";
  const outDir = options.outDir ?? "";
  const rehearse = options.rehearse ?? true;
  const writer = options.writer ?? "claude-haiku-5-5";
  const recordFilm = options.recordFilm ?? Boolean(outDir);
  if (recordFilm && !outDir) throw new Error("Set DEMO_OUT to the folder the take goes in.");

  const words = WORDS[language];
  const request = words.request;
  if (recordFilm) await mkdir(join(outDir, "shots"), { recursive: true });
  const dataDir = await createDataFolder();
  const home = await createDataFolder();
  const papers = await createDataFolder();
  const scenarioDir = await createDataFolder();
  const exportBase = await createDataFolder();
  const exportDir = join(exportBase, words.exportFolder);
  await mkdir(exportDir, { recursive: true });

  const started = Date.now();
  const marks: Record<string, number> = {};
  const mark = (name: string) => {
    marks[name] = (Date.now() - started) / 1000;
  };
  const rects: Record<string, Box> = {};
  const take: Record<string, unknown> = {
    language,
    writer: rehearse ? "rehearsal" : writer,
    sideSurface: HALF_SURFACE,
    mainSurface: FULL_SURFACE,
    started,
    outcome: "unfinished",
  };
  const pause = (ms: number) => (recordFilm ? sleep(ms) : Promise.resolve());

  let app: Awaited<ReturnType<typeof launchApp>>["app"] | undefined;
  let stopFilm: (() => Promise<void>) | undefined;
  try {
    let hasLocalModels = false;
    if (!rehearse) {
      hasLocalModels = await seedModels(dataDir);
    }
    const launched = rehearse
      ? await launchWithOwnAi(dataDir, {
          home,
          extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
        })
      : await launchApp(dataDir, {
          home,
          fakeChat: false,
          real: hasLocalModels ? ["embedder"] : [],
          sandboxed: true,
          ownAi: process.env.DEMO_CLAUDE_BIN || "claude",
          extraEnv: liveOwnAiEnv(),
        });
    app = launched.app;
    const { window } = launched;

    const shot = (name: string) =>
      recordFilm
        ? window.screenshot({ path: join(outDir, "shots", `${name}.png`) }).catch(() => undefined)
        : Promise.resolve();
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    if (language !== "en") await setLanguage(window, language);
    if (recordFilm) await atSurface(app, window, HALF_SURFACE);
    else await setWindowSize(app, window, 1280, 860);
    await window.evaluate(async (path) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.setOutputLocation(path);
    }, exportDir);

    const shipped = async (name: string) => {
      const folder = join(SHIPPED, name, language);
      return (await readdir(folder)).sort().map((each) => join(folder, each));
    };
    const agreement = (await shipped("credit")).filter((path) =>
      /facilities agreement|贷款协议/.test(path),
    );
    const library = {
      credit: [...(await writeNorthwindPapers(papers, language, app)), ...agreement],
      contracts: await shipped("contracts"),
      reports: await shipped("reports"),
    };
    take.papers = library.credit.map((path) => path.split("/").at(-1));
    const creditId = await window.evaluate(
      async ({ names, paths }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const make = async (name: string, inside: string[]) => {
          const made = await core.createLibraryGroup({ name, description: "" });
          await core.addDocuments(inside, { groupId: made.id });
          return made.id;
        };
        const credit = await make(names.credit, paths.credit);
        await make(names.contracts, paths.contracts);
        await make(names.reports, paths.reports);
        return credit;
      },
      { names: words.folders, paths: library },
    );
    const total = library.credit.length + library.contracts.length + library.reports.length;
    await expect
      .poll(
        () =>
          window.evaluate(async (expected) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const documents = await core.listDocuments();
            const found = await core.searchDocumentText("Northwind");
            const ready =
              documents.length === expected && documents.every((each) => each.status === "ready");
            return ready ? new Set(found.map((match) => match.documentId)).size : -1;
          }, total),
        { timeout: 300_000, intervals: [500] },
      )
      .toBeGreaterThanOrEqual(4);

    const launch: AgentLaunch = await window.evaluate(async (folderId) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const secrets = await core.getSecretStorage();
      if (secrets.protection === "plain-text" && !secrets.plainTextAccepted) {
        await core.acceptPlainTextSecretStorage();
      }
      await core.setAgentsEnabled(true);
      const connected = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folderId],
        propose: true,
      });
      return connected.launch;
    }, creditId);
    const mcpFile = join(home, "mcp.json");
    await writeFile(mcpFile, JSON.stringify({ mcpServers: { incarnamind: launch } }), {
      mode: 0o600,
    });

    type Call = (name: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
    const rehearsed = async (
      prompt: string,
      label: string,
      calls: (call: Call) => Promise<string>,
    ): Promise<Turn> => {
      const began = Date.now();
      const result: Turn = {
        prompt,
        started: began,
        events: [],
        checks: [],
        cost: 0,
        turns: null,
        seconds: 0,
        refused: [],
        stderr: "",
      };
      const kept: string[] = [];
      const times: number[] = [];
      const said = (kind: StreamEvent["kind"], text: string) => {
        const at = (Date.now() - began) / 1000;
        result.events.push({ at, kind, text });
        times.push(at);
        const part =
          kind === "tool"
            ? { type: "tool_use", name: `mcp__incarnamind__${text}` }
            : { type: "text", text };
        kept.push(JSON.stringify({ type: "assistant", message: { content: [part] } }));
      };
      const agent = new Client({ name: "rehearsal", version: "1.0.0" });
      await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
      try {
        await pause(1200);
        const reply = await calls(async (name, input) => {
          said("tool", name);
          const answer = await agent.callTool({ name, arguments: input });
          await pause(900);
          return (answer.structuredContent ?? {}) as Record<string, unknown>;
        });
        said("text", reply);
      } finally {
        await agent.close();
      }
      result.seconds = (Date.now() - began) / 1000;
      if (recordFilm && outDir) await keepStream(outDir, label, kept, times);
      return result;
    };

    await expect
      .poll(async () => ((await window.getByTestId("sidebar-status").textContent()) ?? "").trim(), {
        timeout: 120_000,
        intervals: [500],
      })
      .toBe("");
    await window.getByTestId("sidebar-all").click();
    await window.getByTestId("sidebar-toggle").first().click();
    if (recordFilm) await waitForAllPreviewsSettled(window);
    await pause(800);

    const ptr = await pointer(window, rects, HALF_SURFACE);
    const pressTarget = async (target: Parameters<typeof ptr.click>[0], label: string) => {
      if (recordFilm) await ptr.click(target, label);
      else await target.click();
    };
    const labels = () =>
      window
        .getByTestId("claim-mark")
        .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label") ?? ""));
    const minds = () =>
      window.evaluate(async () =>
        (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).map(
          (each) => ({ id: each.id, title: each.title || each.autoTitle }),
        ),
      );
    const finish = (outcome: string) => {
      take.outcome = outcome;
      mark("end");
      return { outcome, marks };
    };

    // --- Stretch (a): Side by side (Claude Code + All view) ---
    if (recordFilm) stopFilm = await film(window, join(outDir, "app-side"), HALF_SURFACE);
    await shot("01-all");
    await pause(2000);

    mark("turn-1");
    const first = rehearse
      ? await rehearsed(request, "turn-1", async (call) => {
          const ebitda = await call("search", { query: "EBITDA", cited: true });
          const covenant = await call("search", { query: "3.25", cited: true });
          const passages: SearchPassage[] = [
            ...((ebitda.passages as SearchPassage[] | undefined) ?? []),
            ...((covenant.passages as SearchPassage[] | undefined) ?? []),
          ];
          const findPassage = (pattern: RegExp) =>
            passages.find((each) => pattern.test(`${each.document ?? ""} ${each.text ?? ""}`));
          const matched = {
            h1: findPassage(/H1 2026|上半年业绩/),
            q3: findPassage(/Q3 2026|第三季度经营更新/),
            amendment: findPassage(/Amendment|修订函/),
            presentation: findPassage(/Lender presentation|贷款人沟通材料/),
          };
          const toRead = Object.values(matched)
            .map((p) => p?.passageId)
            .filter((id): id is string => Boolean(id));
          if (toRead.length > 0) {
            await call("read_passages", { passageIds: toRead.slice(0, 3), cited: true });
          }
          const cites = {
            h1: handleForClause(matched.h1, /2\.7|2\.7\s*times|2\.7\s*倍/),
            q3: handleForClause(matched.q3, /3\.1|3\.1\s*times|3\.1\s*倍/),
            limit35: handleForClause(matched.amendment, /3\.5/),
            limit325: handleForClause(matched.amendment, /3\.25/),
            presentation: handleForClause(matched.presentation, /2\.9/),
          };
          await call("create_mind", {
            title: words.rehearsed.title,
            folderId: creditId,
            markdown: buildRehearsedMarkdown(words.rehearsed, cites),
          });
          return words.rehearsed.reply;
        })
      : await claudeCode({
          home,
          mcpFile,
          key: process.env.ANTHROPIC_API_KEY,
          model: writer,
          out: recordFilm ? outDir : "",
        })(request, "turn-1");
    mark("turn-1-end");
    if (!rehearse && first.model) take.writer = first.model;
    take.turn1 = first;
    await pause(1600);
    take.minds = await minds();
    const note = (await minds()).at(-1);
    if (!note) return finish("no note");

    mark("reach");
    await pressTarget(
      window.locator(`[data-testid="mind-tab"][data-mind-id="${note.id}"]`).first(),
      "tab",
    );
    mark("opened");
    await expect(window.getByTestId("mind-editor")).toBeVisible();
    await expect(window.getByTestId("chart").first()).toBeVisible({ timeout: 30_000 });
    await pause(600);
    if (recordFilm) await ptr.leave();
    await pause(1800);
    await shot("02-note-side");
    mark("side-end");

    // --- Stretch (b): The app alone (Check -> mark -> source -> return -> fix -> recheck) ---
    if (!rehearse) {
      const appModel = await selectAppModel(window, writer);
      if (appModel) take.appModel = appModel;
    }
    if (recordFilm) {
      await stopFilm?.();
      stopFilm = undefined;
      await atSurface(app, window, FULL_SURFACE);
      await ptr.setSurface(FULL_SURFACE);
      await pause(500);
      stopFilm = await film(window, join(outDir, "app-main"), FULL_SURFACE);
    }
    mark("main-start");
    await pause(1000);
    await shot("03-note-full");

    if (rehearse) {
      const r = words.rehearsed;
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: [
          { match: r.title, verdict: "nothing to check" },
          { match: r.intro, verdict: "supported", sourceQuote: r.introQuote },
          { match: "2.7", verdict: "supported", sourceQuote: r.h1Quote },
          { match: "3.1", verdict: "supported", sourceQuote: r.sourceQuote },
          { match: "2.9", verdict: "supported", sourceQuote: r.presentationQuote },
          { match: "3.5", verdict: "supported", sourceQuote: r.amendmentQuote },
          { match: "3.25", verdict: "supported", sourceQuote: r.amendmentQuote },
          { match: r.rows[0][0], verdict: "nothing to check" },
          { match: r.rows[1][0], verdict: "nothing to check" },
          { match: r.rows[2][0], verdict: "nothing to check" },
          {
            match: r.wrong,
            verdict: "contradicted",
            sourceQuote: r.sourceQuote,
            explanation: r.explanation,
          },
          { match: r.after[0] ?? "", verdict: "supported", sourceQuote: r.amendmentQuote },
          { match: r.after[1] ?? "", verdict: "supported", sourceQuote: r.leedsQuote },
        ],
      });
    }

    const checkBtn = noteCheck(window);
    await expect(checkBtn).toBeVisible({ timeout: 30_000 });
    mark("check-reach");
    await pressTarget(checkBtn, "note-check");
    mark("check-click");
    if (recordFilm) await ptr.leave();
    mark("check-wait");

    await expect
      .poll(async () => (await checkBtn.getAttribute("data-state")) ?? "", {
        timeout: 180_000,
        intervals: [400],
      })
      .toMatch(/^(checked|look)$/);
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
    mark("check-done");
    await pause(1200);
    await shot("04-checked");

    const before = await labels();
    take.labelsBefore = before;
    take.noteBefore = (await window.getByTestId("mind-editor").textContent())?.slice(0, 4000);
    const marked = before.flatMap((label, index) => (MARKED.test(label) ? [index] : []));
    take.marked = marked.map((index) => before[index]);
    if (marked.length === 0) return finish("checked, nothing marked");

    const flag = window.getByTestId("claim-mark").nth(marked[0] ?? 0);
    const bringMarkIntoView = async (target: typeof flag, label: string) => {
      if (!recordFilm) return;
      const found = await ptr.boxOf(target, label);
      const middle = found.y + found.height / 2;
      const ideal = Math.round(FULL_SURFACE.height * 0.28);
      if (middle > FULL_SURFACE.height * 0.42 || middle < 110) {
        mark("scroll");
        await ptr.glide(FULL_SURFACE.width / 2, FULL_SURFACE.height / 2);
        await scrollSmoothly(window, middle - ideal);
      }
    };
    await bringMarkIntoView(flag, "mark-found");
    mark("mark-reach");
    await pressTarget(flag, "mark");
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    mark("mark-click");
    if (recordFilm) {
      await ptr.boxOf(card, "card");
      await ptr.leave();
    }
    mark("card-open");
    take.card = (await card.textContent())?.slice(0, 1500) ?? null;
    await pause(2500);
    await shot("05-card");

    // Open the source Document at its quoted place.
    const openQuote = card.getByTestId("claim-open-quote").first();
    const openPlace = card.getByTestId("claim-open-place").first();
    const sourceTarget = (await openQuote.count()) > 0 ? openQuote : openPlace;
    await expect(sourceTarget).toBeVisible({ timeout: 10_000 });
    await sourceTarget.scrollIntoViewIfNeeded();
    mark("source-reach");
    await pressTarget(sourceTarget, "open-source");
    mark("source-click");
    if (recordFilm) await ptr.leave();
    await expect(window.getByTestId("viewer")).toBeVisible({ timeout: 30_000 });
    // Wait for the PDF page canvas to finish rendering so "Opening the Document..." never shows.
    await expect
      .poll(
        () =>
          window.evaluate(() => {
            const viewer = document.querySelector('[data-testid="viewer"]');
            if (!viewer) return false;
            const text = viewer.textContent ?? "";
            if (/Opening the Document|正在打开文档/.test(text)) return false;
            const canvases = [...viewer.querySelectorAll("canvas")];
            return canvases.some((c) => c.width > 0 && c.height > 0);
          }),
        { timeout: 20_000, intervals: [150] },
      )
      .toBe(true)
      .catch(() => undefined);
    await pause(350);
    mark("source-ready");
    mark("source-open");
    await pause(2400);
    await shot("06-source");

    // Return to the Note by closing the opened Document tab.
    mark("return-reach");
    const documentTab = window.getByTestId("document-tab").first();
    if ((await documentTab.count()) > 0) {
      await pressTarget(documentTab.locator("..").getByTestId("tab-close"), "close-source");
    } else {
      await pressTarget(
        window.locator(`[data-testid="mind-tab"][data-mind-id="${note.id}"]`).first(),
        "return-note",
      );
    }
    await expect(window.getByTestId("viewer")).toBeHidden({ timeout: 15_000 });
    await pause(500);
    mark("returned");

    // Reopen the mark's card if closing/opening the source closed it, then have the AI fix it.
    if (!(await card.isVisible())) {
      const currentMark = window.getByTestId("claim-mark").nth(marked[0] ?? 0);
      await bringMarkIntoView(currentMark, "reopen-mark-found");
      await pressTarget(currentMark, "reopen-mark");
      await expect(card).toBeVisible({ timeout: 10_000 });
      await pause(400);
    }
    const ask = window.getByTestId("claim-ask-agent").first();
    if (!(await ask.isVisible())) {
      const menuBtn = card.getByTestId("check-menu");
      await menuBtn.scrollIntoViewIfNeeded();
      await pressTarget(menuBtn, "check-menu");
      await expect(ask).toBeVisible();
      await pause(500);
    }
    await ask.scrollIntoViewIfNeeded();
    if (rehearse) {
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: [{ matchText: words.rehearsed.wrong, text: words.rehearsed.fixed }],
        reply: words.rehearsed.fixReply,
      });
    }
    mark("fix-reach");
    await pressTarget(ask, "fix");
    mark("fix-click");
    if (recordFilm) await ptr.leave();
    mark("fix-wait");

    await expect(card).toBeHidden({ timeout: 30_000 });
    if (rehearse) {
      await expect(window.getByTestId("mind-editor")).toContainText(words.rehearsed.fixed, {
        timeout: 60_000,
      });
      await expect(window.getByTestId("mind-editor")).not.toContainText(words.rehearsed.wrong);
    }
    await expect(window.getByTestId("applied-line")).toBeVisible({ timeout: 120_000 });
    await expect
      .poll(async () => (await labels()).filter((label) => MARKED.test(label)).length, {
        timeout: 30_000,
      })
      .toBeLessThan(marked.length);
    mark("fixed");
    await pause(1200);
    await shot("07-fixed");
    take.labelsAfterFix = await labels();
    take.noteAfterFix = (await window.getByTestId("mind-editor").textContent())?.slice(0, 4000);

    // Press Check again after the fix and wait for "Checked" before saving as Word.
    if (rehearse) {
      const r = words.rehearsed;
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: [
          { match: r.title, verdict: "nothing to check" },
          { match: r.intro, verdict: "supported", sourceQuote: r.introQuote },
          { match: r.fixed, verdict: "supported", sourceQuote: r.sourceQuote },
          { match: "2.7", verdict: "supported", sourceQuote: r.h1Quote },
          { match: "3.1", verdict: "supported", sourceQuote: r.sourceQuote },
          { match: "2.9", verdict: "supported", sourceQuote: r.presentationQuote },
          { match: "3.5", verdict: "supported", sourceQuote: r.amendmentQuote },
          { match: "3.25", verdict: "supported", sourceQuote: r.amendmentQuote },
          { match: r.rows[0][0], verdict: "nothing to check" },
          { match: r.rows[1][0], verdict: "nothing to check" },
          { match: r.rows[2][0], verdict: "nothing to check" },
          { match: r.after[0] ?? "", verdict: "supported", sourceQuote: r.amendmentQuote },
          { match: r.after[1] ?? "", verdict: "supported", sourceQuote: r.leedsQuote },
        ],
      });
    }
    mark("recheck-reach");
    await pressTarget(checkBtn, "recheck");
    mark("recheck-click");
    if (recordFilm) await ptr.leave();
    mark("recheck-wait");
    await expect(checkBtn).toHaveAttribute("data-state", "checked", { timeout: 180_000 });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
    mark("recheck-done");
    await pause(1200);
    await shot("07b-rechecked");

    // --- Stretch (c): Save as Word and show where it is ---
    mark("export-reach");
    await pressTarget(window.getByTestId("export-mind"), "export-mind");
    const menu = window.getByTestId("export-menu");
    await expect(menu).toBeVisible();
    mark("export-menu");
    await pause(900);
    await shot("08-export-menu");

    mark("export-docx");
    await pressTarget(menu.getByTestId("export-as-docx"), "export-docx");
    if (recordFilm) await ptr.leave();
    const done = window.getByTestId("export-result").getByTestId("export-done");
    await expect(done).toBeVisible({ timeout: 30_000 });
    take.exportLine = (await done.textContent())?.trim() ?? "";
    mark("exported");
    await pause(2400);
    await shot("09-exported");

    return finish("exported");
  } finally {
    if (marks.end === undefined) mark("end");
    await stopFilm?.().catch(() => undefined);
    take.marks = marks;
    take.rects = rects;
    if (recordFilm && outDir) {
      await writeFile(join(outDir, "take.json"), JSON.stringify(take, null, 2));
      await cp(join(dataDir, "logs", "incarnamind.log"), join(outDir, "app.log")).catch(
        () => undefined,
      );
    }
    await app?.close().catch(() => undefined);
    for (const folder of [home, papers, scenarioDir, exportBase]) {
      await rm(folder, { recursive: true, force: true });
    }
    await removeDataFolder(dataDir);
  }
}
