import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../../src/core/api";
import { HELP_SHORTCUTS } from "../../src/shared/meetingHelp";
import {
  checkCard,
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
  FULL_SURFACE,
  film,
  liveOwnAiEnv,
  pointer,
  seedModels,
  selectAppModel,
  sleep,
} from "./agentTake";
import { connectCall, learnLines, sayLine, speech } from "./call";
import { openMind } from "./steps";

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

/**
 * Runs the meeting film story end to end at full 16:9 app-alone framing: record call, show live
 * transcript, stop, write cited meeting notes via the User's own AI, and open a transcript quote.
 */
export async function runMeetingFilm(options: MeetingFilmOptions = {}): Promise<{
  outcome: string;
  marks: Record<string, number>;
}> {
  const language = options.language ?? "en";
  const outDir = options.outDir ?? "";
  const rehearse = options.rehearse ?? true;
  const writer = options.writer;
  const recordFilm = options.recordFilm ?? Boolean(outDir);
  if (recordFilm && !outDir) throw new Error("Set DEMO_OUT to the folder the take goes in.");

  const words = WORDS[language];
  if (recordFilm) await mkdir(join(outDir, "shots"), { recursive: true });
  const dataDir = await createDataFolder();
  const home = await createDataFolder();
  const papers = await createDataFolder();
  const scenarioDir = await createDataFolder();
  const audioDir = await createDataFolder();
  const started = Date.now();
  const marks: Record<string, number> = {};
  const mark = (name: string) => {
    marks[name] = (Date.now() - started) / 1000;
  };
  const rects: Record<string, Box> = {};
  const take: Record<string, unknown> = {
    language,
    part: "meeting",
    ...(rehearse ? { mode: "rehearsal" } : {}),
    surface: FULL_SURFACE,
    started,
    outcome: "unfinished",
  };
  const pause = (ms: number) => (recordFilm ? sleep(ms) : Promise.resolve());
  const myLines = words.call.filter((line) => line.side === "me").map((line) => line.text);
  const theirLines = words.call.filter((line) => line.side === "them").map((line) => line.text);

  let app: Awaited<ReturnType<typeof launchApp>>["app"] | undefined;
  let stopFilm: (() => Promise<void>) | undefined;
  let cancelCall = false;
  let spokenCall: Promise<void> | undefined;
  let spokenError: unknown = null;
  try {
    let liveAudio: number[][] = [];
    if (!rehearse) {
      const seeded = await seedModels(dataDir);
      if (!seeded) {
        throw new Error(
          "Live meeting takes need local speech models: set INCARNAMIND_MODEL_CACHE to the folder holding models/.",
        );
      }
      for (let i = 0; i < words.call.length; i++) {
        const line = words.call[i];
        if (!line) continue;
        liveAudio.push(await speech(audioDir, `line-${i}`, words.voices[line.side], line.text));
      }
    }

    const launched = rehearse
      ? await launchWithOwnAi(dataDir, {
          home,
          extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
          transcriber: { lines: myLines, theirLines },
        })
      : await launchApp(dataDir, {
          home,
          fakeChat: false,
          real: ["embedder", "transcriber"],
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
    if (recordFilm) await atSurface(app, window, FULL_SURFACE);
    else await setWindowSize(app, window, 1280, 860);
    if (!rehearse) {
      await connectCall(app);
      await learnLines(app, liveAudio);
      liveAudio = [];
    }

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
    await pause(1200);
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
    if (!rehearse) {
      const appModel = await selectAppModel(window, writer ?? "");
      if (appModel) take.appModel = appModel;
    }
    await pause(600);

    const ptr = await pointer(window, rects, FULL_SURFACE);
    const pressTarget = async (target: Parameters<typeof ptr.click>[0], label: string) => {
      if (recordFilm) await ptr.click(target, label);
      else await target.click();
    };

    if (recordFilm) stopFilm = await film(window, join(outDir, "app"), FULL_SURFACE);
    const finish = (outcome: string) => {
      take.outcome = outcome;
      mark("end");
      return { outcome, marks };
    };
    await pause(1200);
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
    if (recordFilm) {
      await ptr.boxOf(control, "control");
      await ptr.leave();
    }
    await pause(800);
    await shot("03-recording");

    const liveApp = app;
    spokenCall = rehearse
      ? Promise.resolve()
      : (async () => {
          await sleep(1200);
          for (let i = 0; i < words.call.length; i++) {
            if (cancelCall) return;
            const line = words.call[i];
            if (!line) continue;
            await sayLine(liveApp, line.side === "me" ? "microphone" : "system", i);
            if (cancelCall) return;
            await sleep(700);
          }
        })().catch((err: unknown) => {
          spokenError = err;
        });

    await pause(1200);
    mark("to-transcript");
    await pressTarget(control.getByTestId("meeting-foot-transcript"), "view-transcript");
    const sheet = window.getByTestId("meeting-sheet");
    await expect(sheet).toBeVisible();
    mark("transcript");
    if (recordFilm) await ptr.leave();
    const lines = sheet.getByTestId("transcript-line");
    await expect
      .poll(() => (spokenError ? -1 : lines.count()), { timeout: 120_000 })
      .not.toBe(0)
      .catch(() => undefined);
    await spokenCall;
    if (spokenError) throw spokenError;
    mark("transcript-shown");
    await pause(2400);
    take.heardLive = await lines.allInnerTexts().catch(() => []);
    await shot("04-transcript");
    if ((await lines.count()) === 0) return finish("no transcript line");

    mark("to-notes");
    await pressTarget(sheet.getByTestId("meeting-sheet-hide"), "view-notes");
    await expect(sheet).toBeHidden();
    mark("notes");
    await pause(600);
    mark("to-stop");
    await pressTarget(control.getByTestId("meeting-foot-stop"), "stop");
    mark("stop");
    if (recordFilm) await ptr.leave();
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
    if (recordFilm) await ptr.boxOf(ready, "ready");
    take.readyLine = await ready.textContent();
    await pause(1200);

    if (rehearse) {
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: words.call.map((line) => ({
          match: line.text.slice(0, 24),
          verdict: "supported",
          sourceQuote: line.text,
        })),
      });
      await writeOwnAiScenario(scenarioDir, { mode: "meeting-fill" });
    }
    mark("ask");
    await pressTarget(ready, "ask");
    mark("asked");
    if (recordFilm) await ptr.leave();
    await expect(window.getByTestId("note-ask-undo")).toBeVisible({ timeout: 180_000 });

    // Wait for automatic Check to finish and add found Transcript citations if not already inline.
    const checkBtn = noteCheck(window);
    await expect
      .poll(async () => (await checkBtn.getAttribute("data-state")) ?? "", {
        timeout: 180_000,
        intervals: [400],
      })
      .toMatch(/^(checked|look)$/);
    if ((await editor.getByTestId("citation").count()) === 0) {
      const card = await checkCard(window);
      const addAll = card.getByTestId("found-passages-add");
      if ((await addAll.count()) > 0) {
        await addAll.click();
        await expect(card.getByTestId("health-notYetCited")).toHaveCount(0, { timeout: 30_000 });
      }
      await window.keyboard.press("Escape");
      await expect(checkBtn).toBeVisible();
    }
    await expect
      .poll(() => editor.getByTestId("citation").count(), { timeout: 30_000 })
      .toBeGreaterThan(0);
    const keepApplied = window.getByTestId("applied-card-dismiss").first();
    if ((await keepApplied.count()) > 0 && (await keepApplied.isVisible())) {
      await keepApplied.click();
      await pause(300);
    }
    // Scroll so the "Meeting notes" heading sits cleanly below the top edge (not clipped).
    await window.evaluate(() => {
      const editorEl = document.querySelector('[data-testid="mind-editor"]');
      if (!editorEl) return;
      const heading = [...editorEl.querySelectorAll("h1, h2, h3")].find((el) =>
        /Meeting notes|会议纪要/i.test(el.textContent ?? ""),
      );
      if (heading) heading.scrollIntoView({ block: "start" });
      const scroller = editorEl.closest(".overflow-y-auto, [data-testid='mind-scroll']");
      if (scroller && scroller.scrollTop > 24)
        scroller.scrollTop = Math.max(0, scroller.scrollTop - 28);
    });
    await pause(400);
    mark("cited");
    await pause(1000);
    await shot("08-notes");
    take.note = (await editor.textContent())?.slice(0, 4000);

    const quotes = editor.getByTestId("citation");
    if ((await quotes.count()) === 0) return finish("notes written, no quote");
    // Pick the Citation on the forecast (2.9x) or compliance certificate (15 January) sentence, never the opening greeting.
    const preferred = /2\.9|二点九|15\s*Jan|fifteenth|January|certificate|合规证明|一月十五|预计/i;
    const greeting = /Thanks for making the time|谢谢你抽出时间/i;
    let quote = quotes.last();
    const allQuotes = await quotes.all();
    let foundPreferred = false;
    for (const each of allQuotes) {
      const text = await each.evaluate(
        (el) => el.closest("li, p")?.textContent ?? el.parentElement?.textContent ?? "",
      );
      if (preferred.test(text)) {
        quote = each;
        foundPreferred = true;
        break;
      }
    }
    if (!foundPreferred) {
      for (const each of allQuotes) {
        const text = await each.evaluate(
          (el) => el.closest("li, p")?.textContent ?? el.parentElement?.textContent ?? "",
        );
        if (!greeting.test(text)) {
          quote = each;
          break;
        }
      }
    }
    await quote.scrollIntoViewIfNeeded();
    // Re-ensure "Meeting notes" heading stays unclipped if still near the top.
    await window.evaluate(() => {
      const editorEl = document.querySelector('[data-testid="mind-editor"]');
      const heading = [...(editorEl?.querySelectorAll("h1, h2, h3") ?? [])].find((el) =>
        /Meeting notes|会议纪要/i.test(el.textContent ?? ""),
      );
      const rect = heading?.getBoundingClientRect();
      if (heading && rect && rect.top < 72 && rect.top > -40) {
        heading.scrollIntoView({ block: "start" });
      }
    });
    await pause(300);
    mark("quote");
    await pressTarget(quote, "quote");
    const card = window.getByTestId("citation-card");
    await expect(card).toBeVisible();
    if (recordFilm) {
      await ptr.boxOf(card, "quote-card");
      await ptr.leave();
    }
    take.quoteCard = (await card.textContent())?.slice(0, 800);
    mark("quote-card");
    await pause(2800);
    await shot("09-quote");
    return finish("notes written, quote opened");
  } finally {
    cancelCall = true;
    await spokenCall?.catch(() => undefined);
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
    for (const folder of [home, papers, scenarioDir, audioDir]) {
      await rm(folder, { recursive: true, force: true });
    }
    await removeDataFolder(dataDir);
  }
}
