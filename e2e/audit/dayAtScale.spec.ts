/**
 * A long working day on one window, with everything that merged lately used together, at realistic
 * sizes, on the scripted AI. Runs only when named (`e2e/audit/` is left out of every other run):
 *
 *   node scripts/run-specs.mjs --os linux --grep "switch off" e2e/audit/dayAtScale.spec.ts
 *
 * Each part asserts what the person would see and that nothing was lost, and the run writes a table
 * of parts, times and counts, the longest blocks of the window, memory, and the log's errors,
 * warnings and repeated lines to `day.json` in its output.
 */
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../../src/core/api";
import { openAll } from "../all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  exportFromMenu,
  firstTranscriptLine,
  forceQuit,
  frontMind,
  linkFolderFromSidebar,
  nameMind,
  newMind,
  openMeetingSheet,
  openSavedPage,
  openShareSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  savedPath,
  setWindowSize,
  stopMeeting,
  useOutputLocation,
} from "../app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { measureMemory, readSavedNoteFingerprint } from "../stress/helpers";
import { writeScaleFolder } from "../stress/libraryFixtures";
import { LATE_PDF_NAME, PDF_NAME, writeDayFiles } from "./dayFixtures";

type Row = { part: string; happened: string; measure: string; verdict: "pass" | "fail" };

type Shift = { value: number; hadRecentInput: boolean; phase: string; sources: string[] };

interface Day {
  dataDir: string;
  home: string;
  sources: string;
  linked: string;
  scenarios: string;
  output: string;
  rows: Row[];
  blocks: { ms: number; phase: string }[];
  shifts: Shift[];
  /** How late the main process ran a 50 ms timer, past 100 ms: it routes every click and key. */
  mainLags: { ms: number; phase: string; at?: string }[];
  app: ElectronApplication | null;
  started: number;
}

async function core<T, A>(
  window: Page,
  run: (bridge: CoreBridge, arg: A) => Promise<T>,
  arg: A,
): Promise<T> {
  return (await coreOf(window)).evaluate(run as never, arg as never) as Promise<T>;
}

/** Watches the window's long tasks and layout shifts, each named by the part running then. */
async function watchBlocks(window: Page): Promise<void> {
  await window.evaluate(() => {
    const at = globalThis as unknown as {
      dayBlocks?: { ms: number; phase: string }[];
      dayShifts?: Shift[];
      dayPhase?: string;
    };
    if (at.dayBlocks) return;
    at.dayBlocks = [];
    at.dayShifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        at.dayBlocks?.push({ ms: Math.round(entry.duration), phase: at.dayPhase ?? "" });
      }
    }).observe({ type: "longtask", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as unknown as {
          value?: number;
          hadRecentInput?: boolean;
          sources?: { node?: Element | null }[];
        };
        if (!shift.value || shift.value <= 0) continue;
        const sources = (shift.sources ?? []).slice(0, 4).map((src) => {
          const el = src.node;
          if (!el) return "detached";
          const testId = el.getAttribute?.("data-testid");
          if (testId) return `[data-testid="${testId}"]`;
          return `${el.tagName?.toLowerCase() ?? "node"}${el.className && typeof el.className === "string" ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : ""}`;
        });
        at.dayShifts?.push({
          value: Math.round(shift.value * 10_000) / 10_000,
          hadRecentInput: Boolean(shift.hadRecentInput),
          phase: at.dayPhase ?? "",
          sources,
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

async function watchMain(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const at = globalThis as unknown as {
      dayMainLags?: { ms: number; phase: string; at?: string }[];
      dayPhase?: string;
    };
    if (at.dayMainLags) return;
    at.dayMainLags = [];
    let due = Date.now() + 50;
    setInterval(() => {
      const late = Date.now() - due;
      if (late > 100)
        at.dayMainLags?.push({
          ms: late,
          phase: at.dayPhase ?? "",
          at: new Date().toISOString().slice(11, 19),
        });
      due = Date.now() + 50;
    }, 50);
  });
}

async function phase(window: Page, name: string, app: ElectronApplication | null): Promise<void> {
  await window.evaluate((value) => {
    (globalThis as unknown as { dayPhase?: string }).dayPhase = value;
  }, name);
  await app?.evaluate((_electron, value) => {
    (globalThis as unknown as { dayPhase?: string }).dayPhase = value;
  }, name);
}

type Profiling = { post(method: string, params?: object): Promise<{ profile?: unknown }> };

/** Samples the main process every 10 ms until `stopMainProfile`, to name what holds it. */
async function startMainProfile(app: ElectronApplication): Promise<void> {
  await app.evaluate(async () => {
    const inspector = (
      process as unknown as { getBuiltinModule(id: string): typeof import("node:inspector") }
    ).getBuiltinModule("node:inspector");
    const session = new inspector.Session();
    session.connect();
    const post = (method: string, params: object = {}) =>
      new Promise<{ profile?: unknown }>((done, fail) =>
        session.post(method, params, (error, result) =>
          error ? fail(error) : done(result as { profile?: unknown }),
        ),
      );
    await post("Profiler.enable");
    await post("Profiler.setSamplingInterval", { interval: 10_000 });
    await post("Profiler.start");
    (
      globalThis as unknown as { dayProfiling?: Profiling & { session: typeof session } }
    ).dayProfiling = {
      post,
      session,
    };
  });
}

async function stopMainProfile(app: ElectronApplication, path: string): Promise<void> {
  const profile = await app
    .evaluate(async () => {
      const at = globalThis as unknown as {
        dayProfiling?: Profiling & { session: { disconnect(): void } };
      };
      const running = at.dayProfiling;
      if (!running) return null;
      delete at.dayProfiling;
      const { profile } = await running.post("Profiler.stop");
      running.session.disconnect();
      return JSON.stringify(profile);
    })
    .catch(() => null);
  if (profile) {
    writeFileSync(path, profile);
    await test.info().attach("main.cpuprofile", { path, contentType: "application/json" });
  }
}

async function collectMain(app: ElectronApplication, day: Day): Promise<void> {
  const found = await app
    .evaluate(
      () =>
        (
          globalThis as unknown as { dayMainLags?: { ms: number; phase: string }[] }
        ).dayMainLags?.splice(0) ?? [],
    )
    .catch(() => []);
  day.mainLags.push(...found);
}

async function collectBlocks(window: Page, day: Day): Promise<void> {
  const found = await window
    .evaluate(() => {
      const at = globalThis as unknown as {
        dayBlocks?: { ms: number; phase: string }[];
        dayShifts?: Shift[];
      };
      return {
        blocks: at.dayBlocks?.splice(0) ?? [],
        shifts: at.dayShifts?.splice(0) ?? [],
      };
    })
    .catch(() => ({ blocks: [], shifts: [] }));
  day.blocks.push(...found.blocks);
  day.shifts.push(...found.shifts);
}

/** Verifies a visible Citation still opens its Document at its place, then closes the viewer tab. */
async function verifyCitationOpens(
  window: Page,
  scope: ReturnType<Page["locator"]>,
  label: string,
): Promise<boolean> {
  const chip = scope.getByTestId("citation").first().getByTestId("citation-chip");
  const visible = await chip
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!visible) {
    expect.soft(visible, `${label}: a Citation is visible to open`).toBe(true);
    return false;
  }
  await chip.scrollIntoViewIfNeeded().catch(() => undefined);
  await chip.hover();
  const card = window.getByTestId("citation-card");
  await expect.soft(card, `${label}: citation card opens`).toBeVisible({ timeout: 10_000 });
  const openBtn = card.getByTestId("citation-open");
  if ((await openBtn.count()) > 0 && (await openBtn.isVisible())) {
    await pointAndClick(window, openBtn);
    await expect
      .soft(window.getByTestId("viewer").first(), `${label}: viewer opens at cited place`)
      .toBeVisible({ timeout: 15_000 });
    // Close the viewer tab the way a person does so any recorded shift is one a User could see.
    const viewerGroup = window
      .getByTestId("tab-group")
      .filter({ has: window.getByTestId("viewer") })
      .first();
    const viewerTab = viewerGroup.locator('[role="tab"][aria-selected="true"]').first();
    await viewerTab.hover();
    await pointAndClick(window, viewerTab.locator("..").getByTestId("tab-close"));
    await expect(window.getByTestId("viewer"))
      .toHaveCount(0, { timeout: 10_000 })
      .catch(() => undefined);
    return true;
  }
  await window.keyboard.press("Escape").catch(() => undefined);
  return false;
}

/** Runs one part of the day; a failed assertion marks the part, and the day goes on where it can. */
const plain = (text: string) =>
  text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");

async function part(
  day: Day,
  window: () => Page,
  name: string,
  run: () => Promise<{ happened: string; measure: string }>,
): Promise<void> {
  await phase(window(), name, day.app).catch(() => undefined);
  const before = test.info().errors.length;
  const at = Date.now();
  let happened = "";
  let measure = "";
  await test.step(name, async () => {
    try {
      ({ happened, measure } = await run());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      happened = `stopped: ${plain(message).split("\n").filter(Boolean).slice(0, 4).join(" / ")}`;
      expect.soft(happened, name).toBe("");
    }
  });
  const failed = test.info().errors.length > before;
  await collectBlocks(window(), day);
  if (day.app) await collectMain(day.app, day);
  if (failed) {
    const picture = await window()
      .screenshot({ timeout: 10_000 })
      .catch(() => null);
    // A dialog or menu left open by a part that stopped would stand in the next one's way.
    for (let i = 0; i < 2; i += 1)
      await window()
        .keyboard.press("Escape")
        .catch(() => undefined);
    if (picture)
      await test.info().attach(`${name}.png`, { body: picture, contentType: "image/png" });
    const refusals = join(day.scenarios, "tool-refusals.jsonl");
    if (existsSync(refusals)) {
      const lines = readFileSync(refusals, "utf8").trim().split("\n");
      console.log(`DAY-REFUSALS ${name} ${lines.length}\n${lines.slice(0, 12).join("\n")}`);
    }
    const turns = join(day.scenarios, "turns.log");
    if (existsSync(turns))
      happened += ` [turns: ${readFileSync(turns, "utf8").trim().split("\n").slice(-6).join(", ")}]`;
  }
  const row: Row = {
    part: name,
    happened,
    measure: `${measure}${measure ? "; " : ""}${((Date.now() - at) / 1000).toFixed(1)} s`,
    verdict: failed ? "fail" : "pass",
  };
  day.rows.push(row);
  // The run log keeps each part even when the day runs out of time before its report.
  const lags = day.mainLags.filter((each) => each.phase === name).sort((x, y) => y.ms - x.ms);
  console.log(`DAY-PART ${JSON.stringify({ ...row, longestMainLags: lags.slice(0, 5) })}`);
}

const documents = (window: Page) =>
  core(window, (bridge) => bridge.listDocuments(), null as null) as Promise<
    {
      id: string;
      name: string;
      status: string;
      linkedFolderId: string | null;
      path: string;
      fileStatus: string;
      stillReading?: unknown;
    }[]
  >;

const idOf = async (window: Page, name: string) => {
  const bare = name.replace(/\.[^.]+$/, "");
  const found = (await documents(window)).find((each) => each.name === name || each.name === bare);
  if (!found) throw new Error(`No Document named ${name}.`);
  return found.id;
};

const tabOf = (window: Page, mindId: string) =>
  window.locator(`[role="tab"][data-mind-id="${mindId}"]`).first();

async function closeTab(window: Page, mindId: string): Promise<void> {
  const tab = tabOf(window, mindId);
  await tab.hover();
  await pointAndClick(window, tab.locator("..").getByTestId("tab-close"));
  await expect(tabOf(window, mindId)).toHaveCount(0);
}

const frontId = async (window: Page) =>
  (await frontMind(window).getAttribute("data-mind-id")) ?? "";

async function outsideWriter(window: Page) {
  const launch = await core(
    window,
    async (bridge) =>
      (
        await bridge.connectAgent({
          name: "Writer",
          client: "other",
          folderIds: ["all"],
          propose: true,
        })
      ).launch,
    null as null,
  );
  const client = new Client({ name: "day-writer", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  const call = async <T>(name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: unknown;
      content?: { text?: string }[];
    };
    return {
      ok: !result.isError,
      value: (result.structuredContent ?? parsed(result.content?.[0]?.text)) as T,
      text: result.content?.[0]?.text ?? "",
    };
  };
  return { client, call };
}

/** The first sentence handle of each Document, up to `limit`, as an AI cites one. */
async function handles(
  call: Awaited<ReturnType<typeof outsideWriter>>["call"],
  documentIds: string[],
  limit: number,
): Promise<string[]> {
  const found: string[] = [];
  for (const documentId of documentIds) {
    if (found.length >= limit) break;
    const read = await call<{ passages?: { text?: string }[] }>("read_passages", {
      documentId,
      cited: true,
    });
    const text = read.value?.passages?.map((each) => each.text ?? "").join(" ") ?? "";
    const handle = text.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0];
    if (handle) found.push(handle);
  }
  return found;
}

const parsed = (text: string | undefined): unknown => {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
};

/** Sends a request from the box of the Note in front, as a person types it. */
async function sendInNote(window: Page, words: string): Promise<void> {
  const input = window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]:visible')
    .first();
  const mindId = await frontId(window);
  const turns = () =>
    core(
      window,
      async (bridge, id) => {
        const conversation = await bridge.latestNoteConversation(id);
        return conversation ? (await bridge.noteConversation(conversation)).length : 0;
      },
      mindId,
    );
  const before = await turns();
  await pointAndClick(window, input);
  await input.fill(words);
  await input.press("Enter");
  await expect
    .poll(turns, { message: `the request in ${mindId} started`, timeout: 30_000 })
    .toBeGreaterThan(before);
}

/**
 * Starts a new conversation in the Note in front when its box would go on with one from before,
 * which may be another Note's and still running: returns whether it had to.
 */
async function freshConversation(window: Page): Promise<boolean> {
  const group = window.locator('[data-testid="tab-group"][data-focused]');
  const panel = group.getByTestId("note-ask-panel");
  if (!(await panel.isVisible()))
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
  const button = panel.getByTestId("conversation-new-button");
  if (!(await button.isVisible()) || !(await button.isEnabled())) return false;
  await pointAndClick(window, button);
  return true;
}

/** Opens a Note by its name from the search, as a person does in a Library too long to scroll. */
async function openNote(window: Page, name: string): Promise<void> {
  const mindId = await core(
    window,
    async (bridge, wanted) =>
      (await bridge.listMinds()).find((each) => each.title === wanted)?.id ?? "",
    name,
  );
  await pointAndClick(window, window.getByTestId("sidebar-search"));
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(name);
  const item = window
    .getByTestId("palette")
    .locator(`[data-key="note:${mindId}"], [data-key="mind:${mindId}"]`)
    .first();
  const shown = await item
    .waitFor({ timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) {
    const listed = await window
      .getByTestId("palette")
      .locator("[data-key]")
      .evaluateAll((rows) => rows.slice(0, 8).map((row) => row.getAttribute("data-key")));
    await window.keyboard.press("Escape");
    throw new Error(
      `The search for "${name}" doesn't list the Note; it lists ${listed.join(", ")}`,
    );
  }
  await pointAndClick(window, item);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

const DRAFT_PARAGRAPH = (n: number, handle: string) =>
  `Section ${n} of the day report covers the berths, the tide windows and the crane rosters that the operations meetings went over this week, with the figures the survey gives for each quay and the open questions the team still has to settle before the next sailing season ${handle}. The dispatch desk asked for the totals by Friday, so this part lists them as they stand now and marks the ones still being read.`;

async function runDay(conversationFiles: boolean): Promise<void> {
  const day: Day = {
    dataDir: await createDataFolder(),
    home: await createDataFolder(),
    sources: await createDataFolder(),
    linked: join(await createDataFolder(), "Harbour archive"),
    scenarios: await createDataFolder(),
    output: test.info().outputPath(),
    rows: [],
    blocks: [],
    shifts: [],
    mainLags: [],
    app: null,
    started: Date.now(),
  };
  mkdirSync(day.output, { recursive: true });
  const files = await writeDayFiles(day.sources);
  writeScaleFolder(day.linked, 2000);

  const launch = () =>
    launchWithOwnAi(day.dataDir, {
      home: day.home,
      scans: files.scans,
      scansAtOnce: 1,
      extraEnv: {
        INCARNAMIND_STRESS_SCENARIO_DIR: day.scenarios,
        ...(conversationFiles && { INCARNAMIND_CONVERSATION_FILES: "1" }),
      },
    });
  let running = await launch();
  let app: ElectronApplication = running.app;
  let window: Page = running.window;
  const w = () => window;
  const memory: Record<string, unknown> = {};
  let readingAtEnd: string[] = [];
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await connectOwnAiStandIn(window, [ALL_SHARED_ID]);
    await watchBlocks(window);
    day.app = app;
    await watchMain(app);
    memory.start = await measureMemory(app);

    // 1. Everything at once; a question about the PDF while it reads; the Linked folder changes.
    let askId = "";
    await part(day, w, "1 add everything, ask while it reads", async () => {
      const at = Date.now();
      // Add everything without waiting for all files to finish reading, then link the 2,000-doc folder.
      await window
        .getByTestId("add-documents-input")
        .setInputFiles([...files.transcripts, files.pdf, files.workbook, files.bigText]);
      await linkFolderFromSidebar(app, window, day.linked);
      await expect
        .poll(async () => idOf(window, PDF_NAME).catch(() => ""), { timeout: 60_000 })
        .not.toBe("");
      const pdfId = await idOf(window, PDF_NAME);
      await expect
        .poll(async () => (await documents(window)).find((each) => each.id === pdfId)?.status, {
          timeout: 180_000,
        })
        .toMatch(/ready|embedding/);
      const stillReading = (await documents(window)).filter(
        (each) => each.status !== "ready" || Boolean(each.stillReading),
      ).length;
      await newMind(window, { title: true });
      await nameMind(window, "Survey questions");
      askId = await frontId(window);
      await writeOwnAiScenario(
        day.scenarios,
        { mode: "question-cited", docIds: [pdfId], quoteMatch: "north quay" },
        askId,
      );
      const added = ["Added note A.md", "Added note B.md", "Added note C.md"];
      for (const name of added)
        writeFileSync(join(day.linked, name), `# ${name}\n\nThe ferry ${name} runs at dawn.\n`);
      const linkedBefore = (await documents(window)).filter((each) => each.linkedFolderId !== null);
      const removed = linkedBefore.slice(10, 13);
      await askNoteOwnAi(window, "What does the harbour survey say about the north quay?", {
        openReply: true,
      });
      const reply = window.getByTestId("note-column-reply").last();
      await expect.soft(reply).toContainText("Rotterdam terminal");
      let openedCite = true;
      if (!conversationFiles) {
        await expect.soft(reply.getByTestId("citation").first()).toBeVisible();
        openedCite = await verifyCitationOpens(window, reply, "part 1 reply");
      }
      for (const each of removed) unlinkSync(each.path);
      await expect
        .poll(
          async () => {
            const now = await documents(window);
            const names = new Set(now.map((each) => each.name));
            // A file deleted on disk stays listed, as missing (ADR-0010).
            const state = new Map(now.map((each) => [each.id, each.fileStatus]));
            return [
              ...added
                .filter((name) => !names.has(name.replace(/\.md$/, "")))
                .map((name) => `not added: ${name}`),
              ...removed
                .filter((each) => state.get(each.id) !== "missing")
                .map((each) => `${each.name}: ${state.get(each.id) ?? "gone"}`),
            ];
          },
          { timeout: 300_000 },
        )
        .toEqual([]);
      // The day goes on while scans are read; what is still being read is told at its end.
      const reading = (list: Awaited<ReturnType<typeof documents>>) =>
        list.filter(
          (each) =>
            each.fileStatus !== "missing" &&
            each.status !== "ready" &&
            each.status !== "failed" &&
            each.status !== "no-text",
        );
      await expect
        .poll(async () => reading(await documents(window)).length, {
          timeout: 240_000,
          intervals: [5_000],
        })
        .toBeLessThanOrEqual(3)
        .catch(() => undefined);
      const all = await documents(window);
      const left = reading(all).map((each) => `${each.name} (${each.status})`);
      const failed = all.filter((each) => each.status === "failed").map((each) => each.name);
      expect.soft(failed, "no Document failed").toEqual([]);
      expect.soft(all.filter((each) => each.linkedFolderId !== null).length).toBe(2003);
      return {
        happened: `${all.length} Documents; ${stillReading} were still reading when the question was asked; it landed with a Citation (${openedCite ? "opened its place" : "could not open"}); 3 added in the Linked folder showed up and 3 deleted showed as missing${left.length > 0 ? `; still reading: ${left.join(", ")}` : ""}`,
        measure: `${((Date.now() - at) / 1000).toFixed(0)} s`,
      };
    });

    // 2. A long draft by the AI while the person types, in English and in Chinese with a cancelled composition.
    let reportId = "";
    const typed: string[] = [];
    let citationsSent = 0;
    await part(day, w, "2 long draft while typing; accept, reject, undo, redo", async () => {
      await newMind(window, { title: true });
      await nameMind(window, "Day report");
      reportId = await frontId(window);
      await enterContent(window);
      const own = [
        "Opening note from the harbour office.",
        "Questions for the dispatch desk.",
        "Last line before the draft.",
      ];
      for (const [index, line] of own.entries()) {
        await window.keyboard.insertText(line);
        if (index < own.length - 1) await window.keyboard.press("Enter");
      }
      typed.push(...own);
      const { client, call } = await outsideWriter(window);
      try {
        const linked = (await documents(window))
          .filter((each) => each.linkedFolderId !== null)
          .map((each) => each.id);
        const cites = await handles(call, linked, 150);
        citationsSent = cites.length;
        expect.soft(cites.length, "150 Citations to write").toBe(150);
        let refused = 0;
        const paragraphs = Array.from({ length: 300 }, (_, i) =>
          DRAFT_PARAGRAPH(i + 1, i % 2 === 0 ? (cites[i / 2] ?? "") : ""),
        );
        const writes = (async () => {
          for (let at = 0; at < paragraphs.length; at += 10) {
            for (let attempt = 0; attempt < 5; attempt += 1) {
              const read = await call<{ version: string }>("read_mind", {
                mindId: reportId,
                named: true,
              });
              const sent = await call<{ status: string }>("propose_changes", {
                mindId: reportId,
                version: read.value.version,
                changes: [{ paragraph: "¶end+", text: paragraphs.slice(at, at + 10).join("\n\n") }],
              });
              if (sent.ok) break;
              refused += 1;
            }
          }
        })();
        const second = frontMind(window)
          .getByTestId("mind-editor")
          .locator(":scope > p", { hasText: own[1] ?? "" });
        await pointAndClick(window, second);
        await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
        const words = " Typed while the draft came in.";
        await window.keyboard.type(words, { delay: 25 });
        typed.push(words.trim());
        await expect
          .poll(async () => (await readSavedNoteFingerprint(window, reportId)).blocks.length, {
            timeout: 120_000,
          })
          .toBeGreaterThan(40);
        const last = frontMind(window).getByTestId("mind-editor").locator(":scope > p").last();
        await pointAndClick(window, last);
        await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
        const inBlock = " Words typed in the Block being written.";
        await window.keyboard.type(inBlock, { delay: 25 });
        const cdp = await window.context().newCDPSession(window);
        await cdp.send("Input.imeSetComposition", {
          text: "港口",
          selectionStart: 2,
          selectionEnd: 2,
        });
        await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
        await cdp.detach();
        await writes;
        const saved = await readSavedNoteFingerprint(window, reportId);
        expect.soft(saved.fullText).toContain(inBlock.trim());
        expect.soft(saved.fullText, "the cancelled composition left nothing").not.toContain("港口");
        for (const line of typed) expect.soft(saved.fullText).toContain(line);
        expect
          .soft(saved.citations.length, "every Citation sent is in the Note")
          .toBe(citationsSent);
        typed.push(inBlock.trim());

        // Rewrite >50% of the person's own words so the changes wait as cards to accept/reject (#3839).
        const rewrites = [
          "Tuesday summary brief for vessel movements.",
          "Checklist items awaiting berth confirmation.",
          "Closing reminder ahead of Friday sailings.",
        ];
        const read = await call<{ version: string; markdown: string }>("read_mind", {
          mindId: reportId,
          named: true,
        });
        const proposed = await call<{ status: string }>("propose_changes", {
          mindId: reportId,
          version: read.value.version,
          changes: [
            { paragraph: "¶0", text: rewrites[0] },
            { paragraph: "¶1", text: rewrites[1] },
            { paragraph: "¶2", text: rewrites[2] },
          ],
        });
        const cards = window.getByTestId("change-card");
        await cards
          .first()
          .waitFor({ timeout: 10_000 })
          .catch(() => undefined);
        const cardCount = proposed.ok ? await cards.count() : 0;
        const pending = cardCount > 0;
        expect
          .soft(cardCount, "rewriting most of the person's text held as change cards")
          .toBeGreaterThanOrEqual(2);
        if (pending) {
          await pointAndClick(window, cards.first().getByTestId("change-accept"));
          while ((await window.getByTestId("change-card").count()) > 0) {
            await pointAndClick(
              window,
              window.getByTestId("change-card").first().getByTestId("change-reject"),
            );
          }
        }
        // What the Note should hold from here on: the person's lines as the AI's accepted changes left them.
        const accepted = pending ? rewrites.slice(0, 1) : proposed.ok ? rewrites : [];
        for (const [index, text] of accepted.entries()) {
          const at = typed.indexOf(own[index] ?? "");
          if (at >= 0) typed[at] = text;
        }
        const before = (await readSavedNoteFingerprint(window, reportId)).fullText;
        await pointAndClick(
          window,
          frontMind(window).getByTestId("mind-editor").locator(":scope > p").first(),
        );
        for (let i = 0; i < 4; i += 1) await window.keyboard.press("ControlOrMeta+z");
        const undone = (await readSavedNoteFingerprint(window, reportId)).fullText;
        for (let i = 0; i < 4; i += 1) await window.keyboard.press("ControlOrMeta+Shift+z");
        const redone = (await readSavedNoteFingerprint(window, reportId)).fullText;
        expect.soft(redone, "redo brings back what undo took").toBe(before);
        // A Note opened again starts a history of its own (#3115): closing the tab keeps the text.
        await closeTab(window, reportId);
        await openNote(window, "Day report");
        const end = await readSavedNoteFingerprint(window, reportId);
        expect.soft(end.fullText, "closing the tab and opening it again lost nothing").toBe(redone);
        expect.soft(end.citations.length).toBe(citationsSent);
        const openedCite = await verifyCitationOpens(
          window,
          frontMind(window).getByTestId("mind-editor"),
          "part 2 Day report",
        );
        return {
          happened: `300 paragraphs streamed in 30 writes (${refused} refused for the person's typing and written again); typed in another paragraph and in the Block being written; cancelled composition left nothing; changes ${pending ? `shown as ${cardCount} cards: first accepted, rest rejected` : `applied without cards (${proposed.ok ? (proposed.value?.status ?? "applied") : proposed.text})`}; undo ${undone === before ? "changed nothing" : "took text back"}, redo ${redone === before ? "brought it back" : "did not bring it back"}; tab closed and reopened ${end.fullText === redone ? "kept the text" : "changed the text"}; Citation ${openedCite ? "opened its place" : "did not open"}`,
          measure: `${end.blocks.length} Blocks, ${end.wordCount} words, ${end.citations.length} Citations`,
        };
      } finally {
        await client.close();
      }
    });

    // 3. Check while a PDF's scans are still read; cards from the list; stop one, start another; fix and check again.
    await part(day, w, "3 check while scans are read; stop, start, fix", async () => {
      await writeOwnAiCheckConfig(day.scenarios, {
        mode: "normal",
        batchDelayMs: 0,
        truth: [
          {
            match: "Last line before the draft",
            verdict: "not found",
            explanation: "No Document says so.",
          },
        ],
      });
      // Added as a person adds it, without waiting for its scans to be read.
      await window.getByTestId("add-documents-input").setInputFiles([files.latePdf]);
      await expect
        .poll(async () => idOf(window, LATE_PDF_NAME).catch(() => ""), { timeout: 30_000 })
        .not.toBe("");
      const lateId = await idOf(window, LATE_PDF_NAME);
      await openNote(window, "Day report");
      const editor = frontMind(window).getByTestId("mind-editor");
      const checkBadge = window.getByTestId("note-head-badge");
      const check = checkBadge.getByTestId("note-check");
      const progress = async () =>
        (await check.textContent())?.match(/([\d,]+) of ([\d,]+)/)?.[0] ?? "no count";
      const startCheck = async () => {
        const state = await check.getAttribute("data-state");
        if (state === "checking") return;
        await pointAndClick(window, check);
        // Once a Check has run, pressing the button opens its card where Check again lives.
        if (state !== "check") {
          const again = window.getByTestId("check-card-again");
          const shown = await again
            .waitFor({ state: "visible", timeout: 15_000 })
            .then(() => true)
            .catch(() => false);
          if (shown) await pointAndClick(window, again);
        }
        await expect(check).toHaveAttribute("data-state", "checking", { timeout: 30_000 });
      };
      const stopCheck = async () => {
        const at = Date.now();
        const stop = checkBadge.getByTestId("note-check-stop");
        if ((await check.getAttribute("data-state")) !== "checking" || (await stop.count()) === 0) {
          return `it had ended by itself (${(await check.getAttribute("title")) ?? "no title"})`;
        }
        // Use a bounded click directly so a Check finishing mid-click never leaves a retrying helper behind.
        const clicked = await stop
          .click({ timeout: 30_000 })
          .then(() => true)
          .catch(() => false);
        if (!clicked) {
          const state = await check.getAttribute("data-state");
          if (state !== "checking") return `it ended while aiming (${state ?? "none"})`;
          return `the stop could not be pressed in 30 s (${state})`;
        }
        await expect(check).not.toHaveAttribute("data-state", "checking", { timeout: 60_000 });
        return `stopped in ${Date.now() - at} ms`;
      };
      // As a person types: from the first key until the words show in the Note.
      const typeTimed = async (paragraph: string, words: string) => {
        await pointAndClick(window, editor.locator(":scope > p", { hasText: paragraph }));
        await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
        const at = Date.now();
        await window.keyboard.type(words);
        await expect(editor.locator(":scope > p", { hasText: words.trim() })).toHaveCount(1, {
          timeout: 120_000,
        });
        typed.push(words.trim());
        return Date.now() - at;
      };
      const idleTypingMs = await typeTimed("Questions for the dispatch desk", " Noted.");
      await startMainProfile(app).catch((error) =>
        console.log(`DAY-PROFILE not started: ${error}`),
      );
      try {
        await startCheck();
        const scansReading =
          (await documents(window)).find((each) => each.id === lateId)?.status !== "ready";
        await window.waitForTimeout(15_000);
        const firstAt = await progress();
        const firstStopMs = await stopCheck();

        await startCheck();
        const checkingTypingMs = await typeTimed("Last line before the draft", " Fixed by hand.");
        await window.waitForTimeout(120_000);
        const secondAt = await progress();
        const secondStopMs = await stopCheck();

        // Open the Check card and open a sentence card from its Need a look row.
        if (
          !(await window
            .getByTestId("check-card")
            .isVisible()
            .catch(() => false))
        ) {
          await pointAndClick(window, check);
        }
        const rows = window.getByTestId("health-look");
        const opened = await rows
          .first()
          .waitFor({ state: "visible", timeout: 10_000 })
          .then(() => true)
          .catch(() => false);
        if (opened) {
          await pointAndClick(window, rows.first());
          await expect.soft(window.getByTestId("claim-card")).toBeVisible({ timeout: 10_000 });
          await window.keyboard.press("Escape");
        } else {
          await window.keyboard.press("Escape").catch(() => undefined);
        }

        await writeOwnAiCheckConfig(day.scenarios, { mode: "normal", batchDelayMs: 0 });
        await startCheck();
        await window.waitForTimeout(30_000);
        const thirdAt = await progress();
        await stopCheck();
        const saved = await readSavedNoteFingerprint(window, reportId);
        for (const line of typed) expect.soft(saved.fullText).toContain(line);
        expect.soft(saved.citations.length).toBe(citationsSent);
        const openedCite = await verifyCitationOpens(window, editor, "part 3 Day report");
        expect
          .soft(
            checkingTypingMs,
            "typing while the Check runs shows as soon as at rest, within 1 s",
          )
          .toBeLessThan(Math.max(1_000, idleTypingMs * 2));
        return {
          happened: `checked while "${LATE_PDF_NAME}" was ${scansReading ? "still reading its scans" : "already read"}; ${firstAt} after 15 s, ${firstStopMs}; started again, ${secondAt} after 2 min, ${secondStopMs}; ${opened ? "a card opened from the Checks list" : "no row in Need a look to open"}; fixed a sentence and checked again: ${thirdAt} after 30 s; Citation ${openedCite ? "opened its place" : "did not open"}`,
          measure: `typing 7 letters at rest ${idleTypingMs} ms, 15 letters while checking ${checkingTypingMs} ms; ${saved.citations.length} Citations kept`,
        };
      } finally {
        await stopMainProfile(app, join(day.output, "part3-main.cpuprofile"));
      }
    });

    // 4. Notes for a meeting twice with two templates; the second undone.
    await part(day, w, "4 meeting notes twice, undo the second", async () => {
      await core(
        window,
        async (bridge) => {
          const made = await bridge.createSkill({
            name: "day-second",
            description: "Second template.",
            steps: "## Sections\n\n- Open commitments",
            meetingTemplate: true,
          });
          if (!made.ok) throw new Error("Couldn't make the template.");
        },
        null as null,
      );
      await recordMeeting(window);
      await firstTranscriptLine(window);
      await stopMeeting(window);
      const meetingId = await core(
        window,
        async (bridge) => (await bridge.listMeetings())[0]?.mindId ?? "",
        null as null,
      );
      await pointAndClick(window, window.getByTestId("meeting-write-notes"));
      const editor = window.locator('[data-testid="mind-editor"]:visible');
      await expect(editor).toContainText("Meeting notes", { timeout: 60_000 });
      const sheet = await openMeetingSheet(window);
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
      await pointAndClick(window, window.getByTestId("meeting-writeup-day-second"));
      await window.keyboard.press("Escape");
      await expect(editor).toContainText("Open commitments", { timeout: 60_000 });
      const card = window.getByTestId("applied-change-card");
      const undoButton = card.getByTestId("applied-card-undo");
      await expect(undoButton).toBeVisible({ timeout: 20_000 });
      await pointAndClick(window, undoButton);
      await expect.soft(editor).not.toContainText("Open commitments");
      await expect.soft(editor).toContainText("Meeting notes");
      const saved = await readSavedNoteFingerprint(window, meetingId);
      expect.soft(saved.fullText).not.toContain("Open commitments");
      return {
        happened: "two write-ups landed; Undo took back only the second",
        measure: `${saved.blocks.length} Blocks left`,
      };
    });

    // 5. Two Notes ask at once; one's tab closed; its sign when it comes back.
    await part(day, w, "5 two Notes ask at once, one tab closed", async () => {
      const ids: string[] = [];
      const carried: string[] = [];
      for (const name of ["Ask A", "Ask B"]) {
        await newMind(window, { title: true });
        await nameMind(window, name);
        const id = await frontId(window);
        ids.push(id);
        await writeOwnAiScenario(
          day.scenarios,
          {
            mode: "concurrent-note",
            key: name.replace(" ", ""),
            marker: `MARK-${name.replace(" ", "")}`,
            gated: true,
          },
          id,
        );
        await writeFile(join(day.scenarios, `step.${name.replace(" ", "")}`), "0");
        // The box at a new Note's foot may go on with the conversation of the Note before it; a
        // person who wants this Note asked on its own starts a new one.
        if (await freshConversation(window)) carried.push(name);
        await sendInNote(window, `Write the ${name} line.`);
      }
      const [a, b] = ids as [string, string];
      for (const key of ["AskA", "AskB"]) {
        await expect
          .poll(() => readFile(join(day.scenarios, `stage.${key}`), "utf8").catch(() => ""), {
            timeout: 30_000,
          })
          .toContain("running");
      }
      await closeTab(window, a);
      await writeFile(join(day.scenarios, "step.AskA"), "1");
      await writeFile(join(day.scenarios, "step.AskB"), "1");
      await expect
        .poll(async () => (await readSavedNoteFingerprint(window, b)).fullText, { timeout: 60_000 })
        .toContain("MARK-AskB");
      await expect
        .poll(async () => (await readSavedNoteFingerprint(window, a)).fullText, { timeout: 60_000 })
        .toContain("MARK-AskA");
      expect.soft((await readSavedNoteFingerprint(window, a)).fullText).not.toContain("MARK-AskB");
      expect.soft((await readSavedNoteFingerprint(window, b)).fullText).not.toContain("MARK-AskA");
      // Before reopening Ask A, check its finished sign in the sidebar or on Ask B's foot.
      const askARow = window
        .getByTestId("sidebar-conversation")
        .filter({ hasText: "Ask A" })
        .first();
      const sidebarSign = await askARow
        .getByTestId("conversation-ended-dot")
        .getAttribute("data-state")
        .catch(() => null);
      const otherNoteSign = await window
        .getByTestId("note-ask-other-note")
        .filter({ hasText: "Ask A" })
        .first()
        .getAttribute("data-state")
        .catch(() => null);
      const signFound = sidebarSign ?? otherNoteSign;
      expect.soft(signFound, "Ask A showed a finished sign while its tab was closed").toBeTruthy();
      if ((await askARow.count()) > 0 && (await askARow.isVisible())) {
        await pointAndClick(window, askARow.getByTestId("sidebar-conversation-open"));
        await expect(frontMind(window)).toHaveAttribute("data-mind-id", a);
      } else {
        await openNote(window, "Ask A");
      }
      await expect.soft(frontMind(window).getByTestId("mind-editor")).toContainText("MARK-AskA");
      // The AI only added a paragraph: its card says so, not that it took one out.
      const cards: string[] = [];
      for (const name of ["Ask A", "Ask B"]) {
        await openNote(window, name);
        for (const text of await window
          .locator('[data-testid="tab-group"][data-focused] [data-testid="applied-card-summary"]')
          .allInnerTexts())
          cards.push(`${name}: ${text}`);
      }
      expect
        .soft(
          cards.filter((text) => /: Remove/.test(text)),
          "a card for an added paragraph",
        )
        .toEqual([]);
      return {
        happened: `${cards.length > 0 ? `cards ${JSON.stringify(cards)}; ` : ""}${carried.length > 0 ? `the box in ${carried.join(" and ")} went on with the conversation before it, so a new one was started; ` : ""}both landed in their own Note; Ask A's sign before return: sidebar=${sidebarSign ?? "none"}, foot=${otherNoteSign ?? "none"}`,
        measure: "",
      };
    });

    // 6. Word, a page to share with a Chart, and All filtered by a Folder.
    await part(day, w, "6 Word, shared page with a Chart, All filtered", async () => {
      const out = join(day.output, "exports");
      mkdirSync(out, { recursive: true });
      await useOutputLocation(window, out);
      await openNote(window, "Ask B");
      // A Note already open keeps the focus where it was, as in its box: click into its text.
      await pointAndClick(window, frontMind(window).getByTestId("mind-editor"));
      await window.keyboard.press("ControlOrMeta+End");
      await window.keyboard.press("Enter");
      // Pasted from a spreadsheet, as a person brings a table in.
      await window.evaluate((html) => {
        const data = new DataTransfer();
        data.setData("text/html", html);
        data.setData("text/plain", "table");
        const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true });
        (document.activeElement ?? document.body).dispatchEvent(event);
      }, "<table><tr><th>Quay</th><th>Berths</th></tr><tr><td>North</td><td>14</td></tr><tr><td>South</td><td>9</td></tr></table>");
      const table = frontMind(window).locator("table").first();
      const madeTable = await table
        .waitFor({ timeout: 10_000 })
        .then(() => true)
        .catch(() => false);
      let chart = false;
      if (madeTable) {
        const cell = table.locator("td").filter({ hasText: /^North$/ });
        await pointAndClick(window, cell);
        await pointAndClick(window, cell, { button: "right" });
        await pointAndClick(
          window,
          window.getByTestId("block-actions").getByTestId("chart.fromTable"),
        );
        chart = await frontMind(window)
          .getByTestId("chart")
          .waitFor({ timeout: 10_000 })
          .then(() => true)
          .catch(() => false);
      }
      await exportFromMenu(window, "docx");
      const word = await savedPath(window, "Ask B.docx");
      const wordSize = existsSync(word) ? statSync(word).size : 0;
      expect.soft(wordSize, "the Word file was written").toBeGreaterThan(0);
      await openShareSheet(window);
      await pointAndClick(window, window.getByTestId("share-save"));
      const page = await savedPath(window, "Ask B.html");
      const shared = await openSavedPage(app, page);
      await expect.soft(shared.locator("body")).toContainText("MARK-AskB");
      const sharedChart =
        (await shared
          .locator('svg, canvas, figure, img[alt*="chart" i], img[src^="data:image/"]')
          .count()) > 0;
      expect.soft(sharedChart, "shared page shows the Chart").toBe(true);
      await shared.close();

      // Filter All by a Folder (Tags are no longer in the interface, #4677).
      const filed = await core(
        window,
        async (bridge) => {
          const folder = await bridge.createLibraryGroup({ name: "Survey", description: "" });
          const docs = await bridge.listDocuments();
          const chosen = docs
            .filter((each) => each.linkedFolderId === null && (each.meetingMindId ?? null) === null)
            .map((each) => each.id);
          await bridge.moveToFolder({ folderId: folder.id, documentIds: chosen });
          return { folder: folder.id, moved: chosen.length };
        },
        null as null,
      );
      await openAll(window);
      const existingFolderClear = window.getByTestId("all-folder-clear");
      if (await existingFolderClear.isVisible().catch(() => false)) {
        await pointAndClick(window, existingFolderClear);
      }
      await pointAndClick(window, window.getByTestId("all-filter-button"));
      const menu = window.getByTestId("all-filter-menu");
      await expect(menu).toBeVisible({ timeout: 10_000 });
      const clearFilters = menu.getByTestId("all-filter-clear");
      if (await clearFilters.isVisible().catch(() => false)) {
        await pointAndClick(window, clearFilters);
      }
      await pointAndClick(
        window,
        menu.getByTestId("all-filter-folder").filter({ hasText: "Survey" }).first(),
      );
      await window.keyboard.press("Escape");
      await expect.soft(window.getByTestId("all-folder-line")).toContainText("Survey");
      await expect
        .poll(() => window.getByTestId("all-open").count(), { timeout: 10_000 })
        .toBe(filed.moved)
        .catch(() => undefined);
      const shown = await window.getByTestId("all-open").count();
      expect.soft(shown, "All filtered by Folder shows its Documents").toBe(filed.moved);
      return {
        happened: `Word ${wordSize} bytes; table ${madeTable ? "pasted" : "not pasted"}, Chart ${chart ? "made" : "not made"}; shared page opened (Chart ${sharedChart ? "shown" : "missing"}); All filtered by Folder "Survey"`,
        measure: `${shown} rows shown for ${filed.moved} filed Documents`,
      };
    });

    // 7. Quit in the middle of a request, start again, go on.
    await part(day, w, "7 quit mid-request, start again", async () => {
      const before = await readSavedNoteFingerprint(window, reportId);
      await newMind(window, { title: true });
      await nameMind(window, "Quit midway");
      const quitId = await frontId(window);
      await writeOwnAiScenario(day.scenarios, { mode: "gate-mid-write", key: "quit" }, quitId);
      await writeFile(join(day.scenarios, "step.quit"), "0");
      await freshConversation(window);
      await sendInNote(window, "Draft two paragraphs about the quay.");
      await expect
        .poll(() => readFile(join(day.scenarios, "stage.quit"), "utf8").catch(() => ""), {
          timeout: 30_000,
        })
        .toMatch(/\S/);
      await collectBlocks(window, day);
      await collectMain(app, day);
      const quitDone = await Promise.race([
        forceQuit(app).then(() => "closed" as const),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 15_000)),
      ]);
      if (quitDone === "timeout") {
        // An orphaned stand-in blocked on waitGate can keep a pipe open after SIGKILL on Linux.
        const pidFile = join(day.scenarios, "pid.quit");
        const standInPid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
        if (standInPid > 0) {
          try {
            process.kill(standInPid, "SIGKILL");
          } catch {
            // already gone
          }
        }
        await Promise.race([
          new Promise<void>((resolve) => app.once("close", () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
        ]);
      }
      running = await launch();
      app = running.app;
      day.app = app;
      window = running.window;
      await watchBlocks(window);
      await watchMain(app);
      await phase(window, "7 quit mid-request, start again", app);
      const after = await readSavedNoteFingerprint(window, reportId);
      expect.soft(after.fullText, "the report is whole after the quit").toBe(before.fullText);
      expect.soft(after.citations.length).toBe(before.citations.length);
      await openNote(window, "Day report");
      const openedCite = await verifyCitationOpens(
        window,
        frontMind(window).getByTestId("mind-editor"),
        "part 7 Day report after restart",
      );
      const quit = await readSavedNoteFingerprint(window, quitId);
      expect.soft(quit.fullText, "no half-written draft").not.toContain("streamed draft paragraph");
      const outcome = await core(
        window,
        async (bridge, id) => {
          const conversation = await bridge.latestNoteConversation(id);
          return conversation
            ? ((await bridge.noteConversation(conversation)).at(-1)?.outcome ?? "none")
            : "none";
        },
        quitId,
      );
      expect
        .soft(outcome, "the cut request isn't left running")
        .not.toMatch(/running|writing|sending/);
      await openNote(window, "Quit midway");
      await writeOwnAiScenario(
        day.scenarios,
        {
          mode: "question-cited",
          docIds: [await idOf(window, PDF_NAME)],
          quoteMatch: "north quay",
        },
        quitId,
      );
      await askNoteOwnAi(window, "Which quay has fourteen berths?");
      return {
        happened: `forceQuit ${quitDone}; after the restart the report was whole (Citation ${openedCite ? "opened" : "did not open"}), the cut request ended "${outcome}", and a new request landed`,
        measure: `${after.citations.length} Citations`,
      };
    });

    memory.end = await measureMemory(app);
    readingAtEnd = (await documents(window))
      .filter(
        (each) =>
          each.fileStatus !== "missing" && !["ready", "failed", "no-text"].includes(each.status),
      )
      .map((each) => `${each.name} (${each.status})`);
    await collectBlocks(window, day);
    await collectMain(app, day);
  } finally {
    await app.close().catch(() => undefined);
    const log = readLog(day.dataDir);
    const report = {
      arm: conversationFiles ? "conversation files on" : "conversation files off",
      rows: day.rows,
      longestBlocks: day.blocks.sort((x, y) => y.ms - x.ms).slice(0, 8),
      blocksOver100ms: day.blocks.filter((each) => each.ms > 100).length,
      unexpectedShifts: day.shifts.filter((each) => !each.hadRecentInput && each.value > 0.001)
        .length,
      totalCls:
        Math.round(
          day.shifts
            .filter((each) => !each.hadRecentInput)
            .reduce((sum, each) => sum + each.value, 0) * 10_000,
        ) / 10_000,
      largestShifts: [...day.shifts]
        .filter((each) => !each.hadRecentInput)
        .sort((x, y) => y.value - x.value)
        .slice(0, 8),
      readingAtEnd,
      longestMainLags: [...day.mainLags].sort((x, y) => y.ms - x.ms).slice(0, 8),
      mainLagsOver100ms: day.mainLags.length,
      mainLagMsByPart: Object.fromEntries(
        [...new Set(day.mainLags.map((each) => each.phase))].map((name) => [
          name,
          day.mainLags
            .filter((each) => each.phase === name)
            .reduce((sum, each) => sum + each.ms, 0),
        ]),
      ),
      memory,
      log,
      toolRefusals: existsSync(join(day.scenarios, "tool-refusals.jsonl"))
        ? readFileSync(join(day.scenarios, "tool-refusals.jsonl"), "utf8")
            .trim()
            .split("\n")
            .slice(0, 20)
        : [],
      minutes: ((Date.now() - day.started) / 60_000).toFixed(1),
    };
    writeFileSync(join(day.output, "day.json"), JSON.stringify(report, null, 2));
    await test.info().attach("day.json", {
      body: JSON.stringify(report, null, 2),
      contentType: "application/json",
    });
    console.log(`DAY ${JSON.stringify(report)}`);
    for (const dir of [day.dataDir, day.home, day.sources, day.scenarios])
      await removeDataFolder(dir).catch(() => undefined);
  }
}

/** The log's errors and warnings by event, and the lines repeated most. */
function readLog(dataDir: string) {
  const path = join(dataDir, "logs", "incarnamind.log");
  if (!existsSync(path)) return { missing: true };
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const count = (level: string) => {
    const by = new Map<string, number>();
    for (const line of lines) {
      const [, found, event] = line.match(/^\S+\s+(\S+)\s+(\S+)/) ?? [];
      if (found === level && event) by.set(event, (by.get(event) ?? 0) + 1);
    }
    return Object.fromEntries([...by].sort((x, y) => y[1] - x[1]));
  };
  const events = new Map<string, number>();
  for (const line of lines) {
    const event = line.match(/^\S+\s+\S+\s+(\S+)/)?.[1];
    if (event) events.set(event, (events.get(event) ?? 0) + 1);
  }
  return {
    lines: lines.length,
    errors: count("ERROR"),
    warnings: count("WARN"),
    mostRepeated: [...events].sort((x, y) => y[1] - x[1]).slice(0, 10),
    warningLines: lines
      .filter((line) => /^\S+\s+(WARN|ERROR)\s/.test(line))
      .slice(0, 30)
      .map((line) => line.slice(0, 400)),
  };
}

test.describe("a long day at scale", () => {
  test.describe.configure({ mode: "serial" });
  for (const conversationFiles of [false, true]) {
    test(`the day, with the conversation-files switch ${conversationFiles ? "on" : "off"}`, async () => {
      test.setTimeout(42 * 60_000);
      await runDay(conversationFiles);
    });
  }
});
