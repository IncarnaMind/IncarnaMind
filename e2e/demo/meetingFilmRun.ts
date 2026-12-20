import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../../src/core/api";
import { HELP_SHORTCUTS } from "../../src/shared/meetingHelp";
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
import { atSurface, type Box, claudeCode, film, pointer, SURFACE, sleep } from "./agentTake";
import { connectCall, learnLines, sayLine, speech } from "./call";
import { openMind } from "./steps";
import { seedModels } from "./workspace";

interface Line {
  side: "me" | "them";
  text: string;
}

const WORDS = {
  en: {
    folder: "Northwind Retail",
    prep: "Questions for Northwind",
    questions: [
      "Where did leverage close the half?",
      "Room under the limit at year end",
      "When does the compliance certificate come?",
    ],
    voices: { them: "Daniel", me: "Samantha" },
    call: [
      {
        side: "them",
        text: "Thanks for making the time. Leverage closed the half at two point seven times, well inside the limit of three and a half.",
      },
      {
        side: "me",
        text: "The limit steps down to three and a quarter at the end of the year. How much room does that leave you?",
      },
      {
        side: "them",
        text: "On our forecast we finish the year at two point nine times. We will send you the compliance certificate by the fifteenth of January.",
      },
      {
        side: "me",
        text: "Good. I will take the renewal to the credit committee on Monday, and I need your updated forecast before then.",
      },
      { side: "them", text: "You will have the updated forecast by Friday." },
    ] as Line[],
  },
  "zh-CN": {
    folder: "Northwind Retail",
    prep: "Northwind 电话提纲",
    questions: ["上半年末的杠杆率是多少？", "年底上限下调后还有多少余量", "合规证明什么时候发来？"],
    voices: { them: "Tingting", me: "Meijia" },
    call: [
      {
        side: "them",
        text: "谢谢你抽出时间。六月底，我们的杠杆率是二点七倍，低于三点五倍的上限。",
      },
      { side: "me", text: "到今年年底，上限会降到三点二五倍。这样你们还有多少余量？" },
      {
        side: "them",
        text: "年底，我们的杠杆率预计是二点九倍。合规证明我们会在一月十五日之前发给你。",
      },
      {
        side: "me",
        text: "好的。我周一把续贷方案提交信贷委员会，在那之前我需要你们更新后的预测。",
      },
      { side: "them", text: "更新后的预测，周五之前发给你。" },
    ] as Line[],
  },
} as const;

export interface MeetingFilmOptions {
  language?: "en" | "zh-CN";
  outDir?: string;
  writer?: string;
  rehearse?: boolean;
  recordFilm?: boolean;
}

/** Runs the meeting film story end to end: record call, view transcript, stop, write notes via User's own AI, open quote card. */
export async function runMeetingFilm(options: MeetingFilmOptions = {}): Promise<{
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
    part: "meeting",
    writer: rehearse ? "rehearsal" : writer,
    surface: SURFACE,
    started,
    outcome: "unfinished",
  };
  const pause = (ms: number) => (recordFilm ? sleep(ms) : Promise.resolve());
  if (!rehearse) await seedModels(dataDir);
  const myLines = words.call.filter((line) => line.side === "me").map((line) => line.text);
  const theirLines = words.call.filter((line) => line.side === "them").map((line) => line.text);
  const { app, window } = await launchWithOwnAi(dataDir, {
    home,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    ...(rehearse
      ? { transcriber: { lines: myLines, theirLines } }
      : { real: ["embedder", "transcriber"], sandboxed: true }),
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

    const credit = await writeNorthwindPapers(papers, language, app);
    const { folderId, launch } = await window.evaluate(
      async ({ name, paths, prep, keys }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const secrets = await core.getSecretStorage();
        if (secrets.protection === "plain-text" && !secrets.plainTextAccepted) {
          await core.acceptPlainTextSecretStorage();
        }
        await core.updateSettings({
          device: {
            meetingNoticeAccepted: true,
            transcriptionRoute: "local",
            meetingPanel: false,
            meetingHelpKeys: Object.fromEntries(keys.map((each) => [each, ""])),
          },
        });
        const folder = await core.createLibraryGroup({ name, description: "" });
        await core.addDocuments(paths, { groupId: folder.id });
        await core.createMind({ title: prep, headed: true, folderId: folder.id });
        await core.setAgentsEnabled(true);
        const connected = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        return { folderId: folder.id, launch: connected.launch as AgentLaunch };
      },
      { name: words.folder, paths: credit, prep: words.prep, keys: [...HELP_SHORTCUTS] },
    );
    take.folderId = folderId;
    await expect
      .poll(
        () =>
          window.evaluate(async (expected) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const documents = await core.listDocuments();
            return documents.length === expected && documents.every((d) => d.status === "ready");
          }, credit.length),
        { timeout: 300_000, intervals: [500] },
      )
      .toBe(true);
    const mcpFile = join(home, "mcp.json");
    await writeFile(mcpFile, JSON.stringify({ mcpServers: { incarnamind: launch } }), {
      mode: 0o600,
    });
    const written =
      !rehearse && outDir ? claudeCode({ home, mcpFile, key, model: writer, out: outDir }) : null;

    if (!rehearse) {
      const voices = join(papers, "voices");
      const spoken: number[][] = [];
      for (const [index, line] of words.call.entries()) {
        spoken.push(await speech(voices, `line-${index}`, words.voices[line.side], line.text));
      }
      await connectCall(app);
      await learnLines(app, spoken);
    }
    take.call = words.call;

    await expect
      .poll(async () => ((await window.getByTestId("sidebar-status").textContent()) ?? "").trim(), {
        timeout: 120_000,
        intervals: [500],
      })
      .toBe("");
    await openMind(window, words.prep);
    const editor = window.getByTestId("mind-editor");
    await expect(editor).toContainText(words.prep);
    await pause(1500);
    await editor.click();
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    for (const question of words.questions) {
      await window.keyboard.press("Enter");
      await window.keyboard.type(question);
    }
    await expect(editor.locator("h1")).toHaveText([words.prep]);
    await expect(editor.locator(":scope > p").filter({ hasText: /\S/ })).toHaveText(
      words.questions,
    );
    await pause(600);
    const { glide, boxOf, click, leave } = await pointer(window, rects);
    const pressTarget = async (target: Parameters<typeof click>[0], label: string) => {
      if (recordFilm) await click(target, label);
      else await target.click();
    };

    if (recordFilm) stopFilm = await film(window, join(outDir, "app"));
    const finish = (outcome: string) => {
      take.outcome = outcome;
      mark("end");
      return { outcome, marks };
    };
    await pause(1500);
    await shot("01-prep");

    mark("plus");
    await pressTarget(window.getByTestId("plus-menu"), "plus");
    const record = window.getByTestId("plus-record-meeting");
    await expect(record).toBeVisible();
    await pause(500);
    await shot("02-menu");
    await pressTarget(record, "record");
    mark("record");
    const control = window.getByTestId("meeting-foot");
    await expect(control).toHaveAttribute("data-status", "recording", { timeout: 60_000 });
    mark("recording");
    if (recordFilm) await boxOf(control, "control");
    await pause(900);
    await shot("03-recording");

    const talk = rehearse
      ? Promise.resolve()
      : (async () => {
          for (const [index, line] of words.call.entries()) {
            mark(`say-${index}`);
            await sayLine(app, line.side === "me" ? "microphone" : "system", index);
            await sleep(700);
          }
          mark("said");
        })();
    await pause(2500);
    mark("to-transcript");
    await pressTarget(control.getByTestId("meeting-foot-transcript"), "view-transcript");
    const sheet = window.getByTestId("meeting-sheet");
    await expect(sheet).toBeVisible();
    mark("transcript");
    if (recordFilm) await leave();
    await talk;
    const lines = sheet.getByTestId("transcript-line");
    await expect
      .poll(() => lines.count(), { timeout: 120_000 })
      .toBeGreaterThan(0)
      .catch(() => undefined);
    await pause(3000);
    take.heardLive = await lines.allInnerTexts().catch(() => []);
    await shot("04-transcript");
    if ((await lines.count()) === 0) return finish("no transcript line");

    mark("to-notes");
    await pressTarget(sheet.getByTestId("meeting-sheet-hide"), "view-notes");
    await expect(sheet).toBeHidden();
    mark("notes");
    await pause(900);
    mark("to-stop");
    await pressTarget(control.getByTestId("meeting-foot-stop"), "stop");
    mark("stop");
    if (recordFilm) await leave();
    const ready = window.getByTestId("meeting-write-notes");
    const offered = await ready
      .waitFor({ timeout: 120_000 })
      .then(() => true)
      .catch(() => false);
    await shot("05-stopped");
    take.meeting = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const [meeting] = await core.listMeetings();
      return meeting
        ? { status: meeting.status, fill: meeting.fill, transcript: meeting.transcript }
        : null;
    });
    if (!offered) {
      take.afterStop = (await window.locator("body").textContent())?.slice(0, 3000);
      return finish("hand-over not offered");
    }
    mark("ready");
    if (recordFilm) await boxOf(ready, "ready");
    take.readyLine = await ready.textContent();
    await pause(1800);

    if (rehearse) {
      // With the User's own AI stand-in wired, Write notes runs directly in the Note's own
      // conversation and writes cited notes straight into the Note with an Undo line.
      await writeOwnAiScenario(scenarioDir, { mode: "meeting-fill" });
      mark("ask");
      await pressTarget(ready, "ask");
      mark("asked");
      await expect(window.getByTestId("note-ask-undo")).toBeVisible({ timeout: 120_000 });
      await shot("08-notes");
      take.note = (await editor.textContent())?.slice(0, 4000);
    } else {
      mark("ask");
      await pressTarget(ready, "ask");
      mark("asked");
      await expect
        .poll(async () => (await urlsOpened(app)).some((url) => url.startsWith("claude-cli://")))
        .toBe(true);
      const link = (await urlsOpened(app)).find((url) => url.startsWith("claude-cli://")) ?? "";
      const line = new URL(link).searchParams.get("q") ?? "";
      take.line = line;
      if (!line) throw new Error("The link to Claude Code carried no line.");
      await pause(1200);
      if (recordFilm) await leave();
      await shot("06-asked");

      mark("turn-1");
      if (written) take.turn1 = await written(line, "turn-1");
      mark("turn-1-end");
      await pause(2500);
      await shot("07-proposed");
      take.noteProposed = (await editor.textContent())?.slice(0, 4000);
      const accept = window.getByTestId("proposals-accept-all");
      if (!(await accept.isVisible().catch(() => false))) {
        take.afterTurn = (await window.locator("body").textContent())?.slice(0, 4000);
        return finish("no proposal to accept");
      }
      if (recordFilm) await boxOf(window.getByTestId("proposals-bar"), "proposals");
      take.proposals = await window.getByTestId("proposals-bar").textContent();
      await pause(1500);
      mark("accept");
      await pressTarget(accept, "accept");
      mark("accepted");
      await expect(accept).toBeHidden({ timeout: 30_000 });
      if (recordFilm) await leave();
      await pause(2500);
      await shot("08-notes");
      take.note = (await editor.textContent())?.slice(0, 4000);
    }

    const quotes = editor.getByTestId("citation");
    if ((await quotes.count()) === 0) return finish("notes written, no quote");
    let quote = quotes.first();
    for (const each of await quotes.all()) {
      const box = await each.boundingBox();
      if (box && box.y > 300 && box.y < 620) {
        quote = each;
        break;
      }
    }
    mark("quote");
    await pressTarget(quote, "quote");
    const card = window.getByTestId("citation-card");
    await expect(card).toBeVisible();
    if (recordFilm) await boxOf(card, "quote-card");
    take.quoteCard = (await card.textContent())?.slice(0, 800);
    mark("quote-card");
    if (recordFilm) await glide(SURFACE.width - 70, 560);
    await pause(3000);
    await shot("09-quote");
    return finish("notes written, quote opened");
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
