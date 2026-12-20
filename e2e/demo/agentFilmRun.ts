import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "../app";
import {
  assertNoBuiltInChatModel,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { writeNorthwindPapers } from "./agentDocuments";
import {
  atSurface,
  type Box,
  claudeCode,
  film,
  keepStream,
  pointer,
  type StreamEvent,
  SURFACE,
  sleep,
  type Turn,
} from "./agentTake";

const SHIPPED = resolve(__dirname, "../../resources/examples");
/** The verdicts of IncarnaMind's check the film is about: a sentence the Documents don't bear out. */
const MARKED = /Overstated|Partly supported|Contradicted|夸大|部分有依据|与文档矛盾/;

const WORDS = {
  en: {
    folders: { credit: "Northwind Retail", contracts: "Contracts", reports: "Market reports" },
    request:
      "In IncarnaMind, write a credit memo on Northwind Retail for Monday's credit committee from my files, with a chart of its leverage against the covenant limit, then check it.",
  },
  "zh-CN": {
    folders: { credit: "Northwind Retail", contracts: "合同", reports: "政府工作报告" },
    request:
      "请在 IncarnaMind 里根据我的文件，为周一的信贷委员会写一份关于 Northwind Retail 的信贷备忘录，配一张杠杆率对照契约上限的图表，写完后核对一遍。",
  },
} as const;

/** What the scripted stand-in writes in the writer's place. */
const REHEARSED = {
  title: "Northwind Retail: rehearsal memo",
  wrong: "Net debt doubled over the half.",
  fixed: "Net debt rose modestly over the half.",
  memo: [
    "Northwind Retail reported its first-half results for 2026 in the summer.",
    "Net debt doubled over the half.",
    "The amendment letter of 30 June 2026 lowers the leverage limit to 3.25:1 for quarter dates on or after 31 December 2026.",
    "Management now expects full-year underlying EBITDA of £400 million to £420 million.",
    "The lender presentation gives forecasts that have not been audited.",
    "The committee should ask for the next compliance certificate before approving further exposure.",
  ],
};

export interface AgentFilmOptions {
  language?: "en" | "zh-CN";
  /** Output folder for frames, streams, and take.json when filming; omitted in dry-run proof. */
  outDir?: string;
  writer?: string;
  /** Run with the scripted stand-in instead of a live Anthropic key and real embedder. */
  rehearse?: boolean;
  /** Keep app frames and shots; false skips video capture and cinematic sleeps. */
  recordFilm?: boolean;
}

/** Runs the agent film story end to end: MCP draft + check, open Note, fix flagged sentence via the Note's own conversation. */
export async function runAgentFilm(options: AgentFilmOptions = {}): Promise<{
  outcome: string;
  marks: Record<string, number>;
}> {
  const language = options.language ?? "en";
  const outDir = options.outDir ?? "";
  const writer = options.writer ?? "claude-haiku-5-5";
  const rehearse = options.rehearse ?? true;
  const recordFilm = options.recordFilm ?? Boolean(outDir);
  const key = process.env.ANTHROPIC_API_KEY ?? "";
  if (!rehearse && !key) throw new Error("Set ANTHROPIC_API_KEY.");
  if (recordFilm && !outDir) throw new Error("Set DEMO_OUT to the folder the take goes in.");

  const words = WORDS[language];
  const request = words.request;
  if (recordFilm) await mkdir(join(outDir, "shots"), { recursive: true });
  const dataDir = await createDataFolder();
  const home = await createDataFolder();
  const papers = await createDataFolder();
  const scenarioDir = await createDataFolder();
  const started = Date.now();
  const marks: Record<string, number> = {};
  const mark = (name: string) => {
    marks[name] = (Date.now() - started) / 1000;
  };
  const rects: Record<string, Box> = {};
  const take: Record<string, unknown> = {
    language,
    writer: rehearse ? "rehearsal" : writer,
    surface: SURFACE,
    started,
    outcome: "unfinished",
  };
  const pause = (ms: number) => (recordFilm ? sleep(ms) : Promise.resolve());
  const { app, window } = await launchWithOwnAi(dataDir, {
    home,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    ...(rehearse ? {} : { real: ["embedder"], sandboxed: true }),
  });
  const shot = (name: string) =>
    recordFilm
      ? window.screenshot({ path: join(outDir, "shots", `${name}.png`) }).catch(() => undefined)
      : Promise.resolve();
  let stopFilm: (() => Promise<void>) | undefined;
  try {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    if (recordFilm) await atSurface(app, window);
    else await setWindowSize(app, window, 1280, 860);
    if (language !== "en") await setLanguage(window, language);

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
    const written =
      !rehearse && outDir ? claudeCode({ home, mcpFile, key, model: writer, out: outDir }) : null;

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
        await pause(1500);
        const reply = await calls(async (name, input) => {
          said("tool", name);
          const answer = await agent.callTool({ name, arguments: input });
          await pause(1200);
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
    await pause(600);
    const { glide, boxOf, click, leave } = await pointer(window, rects);
    const pressTarget = async (target: Parameters<typeof click>[0], label: string) => {
      if (recordFilm) await click(target, label);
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

    if (recordFilm) stopFilm = await film(window, join(outDir, "app"));
    const finish = (outcome: string) => {
      take.outcome = outcome;
      mark("end");
      return { outcome, marks };
    };
    await shot("01-library");
    await pause(rehearse ? 3000 : 3000 + (request.length / 9) * 1000);

    mark("turn-1");
    const first =
      rehearse || !written
        ? await rehearsed(request, "turn-1", async (call) => {
            const made = await call("create_mind", {
              title: REHEARSED.title,
              folderId: creditId,
              markdown: REHEARSED.memo.join("\n\n"),
            });
            const mindId = String(made.mindId);
            const asked = await call("check_mind_yourself", { mindId });
            const sentences = asked.sentences as { n: number; text: string }[];
            const wrong = sentences.find((each) => each.text === REHEARSED.wrong);
            await call("report_check", {
              mindId,
              task: asked.task,
              results: [
                {
                  n: wrong?.n,
                  verdict: "overstated",
                  explanation: "Net debt rose modestly over the half, rather than doubling.",
                },
              ],
            });
            return "The memo is written and one sentence is reported as overstated.";
          })
        : await written(request, "turn-1");
    mark("turn-1-end");
    take.turn1 = first;
    take.checkTools = first.events.filter((each) => /check/.test(each.text)).map((e) => e.text);
    await pause(2500);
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
    await pause(900);
    if (recordFilm) await leave();
    await pause(3000);
    await shot("02-note");

    const chart = window.getByTestId("chart").first();
    if ((await chart.count()) > 0 && recordFilm) {
      const found = await boxOf(chart, "chart-found");
      const bottom = found.y + Math.min(found.height, 420);
      if (bottom > 1000) {
        mark("chart-scroll");
        await glide(SURFACE.width / 2, 560);
        for (let left = bottom - 900; Math.abs(left) > 1; ) {
          const step = Math.sign(left) * Math.min(48, Math.abs(left));
          await window.mouse.wheel(0, step);
          left -= step;
          await sleep(16);
        }
        await sleep(500);
      }
      await glide(SURFACE.width - 70, 560);
      await boxOf(chart, "chart");
      mark("chart");
      await sleep(2800);
      await shot("02b-chart");
    }

    const before = await labels();
    take.labelsBefore = before;
    take.noteBefore = (await window.getByTestId("mind-editor").textContent())?.slice(0, 4000);
    const ownCheck =
      rehearse ||
      first.events.some((each) => each.kind === "tool" && each.text === "report_check");
    const marked = before.flatMap((label, index) => (MARKED.test(label) ? [index] : []));
    take.marked = marked.map((index) => before[index]);
    if (!ownCheck || marked.length === 0) {
      return finish(ownCheck ? "checked, nothing marked" : "check not run");
    }

    const flag = window.getByTestId("claim-mark").nth(marked[0] ?? 0);
    if (recordFilm) {
      const found = await boxOf(flag, "mark-found");
      const middle = found.y + found.height / 2;
      if (middle > 660 || middle < 560) {
        mark("scroll");
        await glide(SURFACE.width / 2, 560);
        for (let left = middle - 610; Math.abs(left) > 1; ) {
          const step = Math.sign(left) * Math.min(48, Math.abs(left));
          await window.mouse.wheel(0, step);
          left -= step;
          await sleep(16);
        }
        await sleep(700);
      }
    }
    mark("mark");
    await pressTarget(flag, "mark");
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await pause(400);
    if (recordFilm) await boxOf(card, "card");
    mark("card");
    take.card = (await card.textContent())?.slice(0, 1500) ?? null;
    await pause(3200);
    await shot("03-card");

    const ask = window.getByTestId("claim-ask-agent").first();
    if (!(await ask.isVisible())) {
      mark("menu");
      await pressTarget(card.getByTestId("check-menu"), "menu");
      await expect(ask).toBeVisible();
      await pause(1100);
      take.cardMenu = (await window.locator('[role="menu"]').last().textContent())?.slice(0, 400);
    }
    await shot("04-ask");

    if (rehearse) {
      // With the Note's own conversation wired to the stand-in, clicking Fix in Claude Code fixes
      // the flagged sentence directly in the Note with an Undo line.
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: [
          {
            matchText: REHEARSED.wrong,
            text: REHEARSED.fixed,
          },
        ],
        reply: "Updated the sentence to match the first-half results.",
      });
      mark("ask");
      await pressTarget(ask, "ask");
      mark("asked");
      await expect(card).toBeHidden();
      await expect(window.getByTestId("mind-editor")).toContainText(REHEARSED.fixed, {
        timeout: 60_000,
      });
      await expect(window.getByTestId("mind-editor")).not.toContainText(REHEARSED.wrong);
      await expect(window.getByTestId("applied-line")).toBeVisible({ timeout: 30_000 });
      await shot("07-fixed");
      take.labelsAfterFix = await labels();
      take.noteAfterFix = (await window.getByTestId("mind-editor").textContent())?.slice(0, 4000);
      return finish("fixed in note");
    }

    mark("ask");
    await pressTarget(ask, "ask");
    mark("asked");
    await expect
      .poll(async () => (await urlsOpened(app)).some((url) => url.startsWith("claude-cli://")))
      .toBe(true);
    const link = (await urlsOpened(app)).find((url) => url.startsWith("claude-cli://")) ?? "";
    const line = new URL(link).searchParams.get("q") ?? "";
    take.line = line;
    if (!line) throw new Error("The link to Claude Code carried no line.");
    await expect(card).toBeHidden();
    await pause(1500);
    mark("turn-2");
    if (written) take.turn2 = await written(line, "turn-2");
    mark("turn-2-end");
    await pause(3000);
    await shot("07-fixed");
    take.labelsAfterFix = await labels();
    take.noteAfterFix = (await window.getByTestId("mind-editor").textContent())?.slice(0, 4000);
    return finish(
      (take.labelsAfterFix as string[]).some((label) => MARKED.test(label))
        ? "asked to fix, marks left"
        : "asked to fix, no mark left",
    );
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
    await app.close().catch(() => undefined);
    for (const folder of [home, papers, scenarioDir]) {
      await rm(folder, { recursive: true, force: true });
    }
    await removeDataFolder(dataDir);
  }
}
