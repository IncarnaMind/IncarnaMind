import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeStreamingReply.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const scenarioPath = () => join(bin, "scenario.json");
const stepTo = (n: number) => writeFile(`${scenarioPath()}.step`, String(n));
const setScenario = async (scenario: Record<string, unknown>) => {
  await stepTo(0);
  await writeFile(scenarioPath(), JSON.stringify(scenario));
};

async function setTheme(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (appearance) => {
    document.documentElement.dataset.theme = appearance;
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, theme);
  const expectedBg = theme === "dark" ? "rgb(30, 32, 36)" : "rgb(255, 255, 255)";
  await expect
    .poll(() => window.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe(expectedBg);
}

async function shot(window: Page, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await window.waitForTimeout(150);
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

async function setupWorkspace(window: Page): Promise<{ mindId: string }> {
  const enDoc = join(sources, "Harborview depot 2025.md");
  const zhDoc = join(sources, "青湾冷库运维访谈.md");
  await writeFile(
    enDoc,
    "# Harborview Coastal Depot\n\nHarborview Coastal Depot logged 19 cold-room temperature excursions between January and October 2025. Unplanned compressor downtime reached 148.5 hours and electricity costs rose 21.4% year over year.\n",
  );
  await writeFile(
    zhDoc,
    "# 青湾保税冷库运维访谈\n\n青湾保税冷库一至十月累计发生27次温控偏差，非计划压缩机停机时间达214.0小时。夏季高峰电价使全年电费同比上升28.7%至964.0万元。\n",
  );
  const made = await window.evaluate(
    async ({ paths }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Field Study", description: "" });
      await bridge.addDocuments(paths, { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const mind = await bridge.createMind({
        title: "Cold-chain comparison",
        folderId: folder.id,
      });
      return { mindId: mind.id };
    },
    { paths: [enDoc, zhDoc] },
  );
  await expectReadyDocuments(window, 2);
  await openFromAllByKey(window, `mind:${made.mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", made.mindId);
  return made;
}

async function openConversationView(window: Page): Promise<void> {
  const body = window.getByTestId("note-conversation-body");
  if (await body.isVisible().catch(() => false)) return;
  const toggle = window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-handle-toggle"]')
    .first();
  await expect(toggle).toBeVisible({ timeout: 15_000 });
  await pointAndClick(window, toggle);
  await expect(body).toBeVisible({ timeout: 15_000 });
}

async function sendMessage(window: Page, text: string): Promise<void> {
  const input = window
    .locator(
      '[data-testid="note-column"] [data-testid="note-ask-input"], [data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]',
    )
    .first();
  await pointAndClick(window, input);
  await window.keyboard.insertText(text);
  await window.keyboard.press("Enter");
  const allow = window.getByTestId("consent-allow").first();
  if (await allow.isVisible({ timeout: 1500 }).catch(() => false)) {
    await pointAndClick(window, allow);
  }
}

test("streams chat replies in English and Chinese with verified-only Citation chips and zero jump on finalize", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_STREAM_REPLY_FILE: scenarioPath() },
  });
  await acceptPlainTextKeys(window);

  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1360, 860);
    await setTheme(window, "light");
    await setLanguage(window, "en");
    await setupWorkspace(window);

    const measureTurn = (turn: ReturnType<Page["getByTestId"]>) =>
      turn.evaluate((turnEl) => {
        const replyEl = turnEl.querySelector('[data-testid="note-column-reply"]');
        const box = replyEl?.getBoundingClientRect();
        const firstP = replyEl?.querySelector("p");
        const firstPBox = firstP?.getBoundingClientRect();
        const firstChipBox = replyEl
          ?.querySelector('[data-testid="citation-chip"]')
          ?.getBoundingClientRect();
        const order = Array.from(
          turnEl.querySelectorAll(
            '[data-testid="note-column-steps-toggle"], [data-testid="note-column-reading"], [data-testid="note-column-reply"]',
          ),
        ).map((el) => el.getAttribute("data-testid"));
        return {
          replyTop: box?.top ?? 0,
          replyBottom: box?.bottom ?? 0,
          pTop: firstPBox?.top ?? null,
          chipTop: firstChipBox?.top ?? null,
          sameReply: replyEl?.getAttribute("data-preserved-reply") ?? null,
          sameP: firstP?.getAttribute("data-preserved-p") ?? null,
          order,
        };
      });

    const assertZeroJumpLanding = async (
      turn: ReturnType<Page["getByTestId"]>,
      reply: ReturnType<Page["getByTestId"]>,
      mode: "open" | "folded",
    ) => {
      const liveToggle = turn.getByTestId("note-column-live-toggle");
      await expect(liveToggle).toHaveAttribute("aria-expanded", "true");
      if (mode === "folded") {
        await pointAndClick(window, liveToggle);
        await expect(liveToggle).toHaveAttribute("aria-expanded", "false");
        await window.mouse.move(20, 20);
        await expect(window.locator('[data-testid="note-ask-panel"][data-held]')).toHaveCount(0, {
          timeout: 5_000,
        });
      }
      await reply.evaluate((el) => {
        el.setAttribute("data-preserved-reply", "yes");
        el.querySelector("p")?.setAttribute("data-preserved-p", "yes");
      });
      const before = await measureTurn(turn);

      await stepTo(2);
      await expect(turn.getByTestId("note-column-copy")).toBeVisible({ timeout: 15_000 });
      await expect(reply).not.toHaveAttribute("data-streaming", "");
      await expect(turn.getByTestId("note-column-steps-toggle")).toHaveAttribute(
        "aria-expanded",
        "false",
      );

      const after = await measureTurn(turn);
      expect(after.sameReply).toBe("yes");
      expect(after.sameP).toBe("yes");
      expect(after.order).toEqual([
        "note-column-steps-toggle",
        "note-column-reading",
        "note-column-reply",
      ]);
      expect(Math.abs(after.replyTop - before.replyTop)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.replyBottom - before.replyBottom)).toBeLessThanOrEqual(1);
      if (before.pTop !== null && after.pTop !== null) {
        expect(Math.abs(after.pTop - before.pTop)).toBeLessThanOrEqual(1);
      }
      if (before.chipTop !== null && after.chipTop !== null) {
        expect(Math.abs(after.chipTop - before.chipTop)).toBeLessThanOrEqual(1);
      }
    };

    const enScenario = {
      query: "Harborview temperature excursions",
      stages: [
        {
          chunks: [
            "Harborview Coastal Depot recorded **19 cold-room temperature excursions** between January and October 2025 ",
            "{{H1_HEAD}}",
          ],
        },
        {
          waitStep: 1,
          chunks: [
            "{{H1_TAIL}}. ",
            "Unplanned compressor downtime reached 148.5 hours and electricity bills rose 21.4% year over year [:999.99zz]{{H2}}.\n\n",
            "Compared with earlier quarters, coastal humidity and summer peak tariffs compounded operating costs",
          ],
        },
      ],
      finishStep: 2,
    };

    // --- English streaming turn (live steps open by default) ---
    await setScenario(enScenario);

    await sendMessage(window, "Compare Harborview cold-room excursions and electricity costs.");
    await openConversationView(window);
    await window.mouse.move(20, 20);

    const turnEn = window.getByTestId("note-column-turn").last();
    const replyEn = turnEn.getByTestId("note-column-reply");

    // Stage 0: visible text appears while still working; unfinished handle is held back cleanly.
    await expect(replyEn).toBeVisible({ timeout: 20_000 });
    await expect(window.getByTestId("conversation-name").first()).toContainText(
      "Compare Harborview cold-room excursions and electricity costs.",
    );
    await expect(replyEn).toHaveAttribute("data-streaming", "");
    await expect(turnEn.getByTestId("note-column-live")).toBeVisible();
    await expect(replyEn).toContainText(
      "Harborview Coastal Depot recorded 19 cold-room temperature excursions",
    );
    expect(await replyEn.innerText()).not.toContain("[:");
    await expect(replyEn.locator('[data-testid="citation-chip"]')).toHaveCount(0);
    const bodyEn = window.getByTestId("note-conversation-body");
    const heightStage0En = await bodyEn.evaluate((el) => el.getBoundingClientRect().height);

    // Stage 1: complete verified handles turn into Citation chips mid-stream; bogus handle stripped.
    await stepTo(1);
    await expect(replyEn.locator('[data-testid="citation-chip"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(replyEn).toContainText("coastal humidity and summer peak tariffs");
    await expect(replyEn).toHaveAttribute("data-streaming", "");
    expect(await replyEn.innerText()).not.toContain("[:");
    expect(await replyEn.innerText()).not.toContain("999.99");
    await expect
      .poll(() => bodyEn.evaluate((el) => el.getBoundingClientRect().height))
      .toBeGreaterThan(heightStage0En);
    const enFit = await bodyEn.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(enFit).toBeLessThanOrEqual(2);

    // Stage 2: finish the turn with live steps open and assert 0 px reply movement.
    await assertZeroJumpLanding(turnEn, replyEn, "open");

    // Capture finished English stills (light & dark) with the reading line above the reply.
    await setTheme(window, "light");
    await shot(window, "pr4193-finished-en-light");
    await setTheme(window, "dark");
    await shot(window, "pr4193-finished-en-dark");
    await setTheme(window, "light");

    // Close and reopen the conversation panel to verify the same order persists.
    await pointAndClick(window, window.getByTestId("conversation-name").first());
    await pointAndClick(window, window.getByTestId("note-ask-fold").first());
    await expect(bodyEn).toHaveCount(0);
    await openConversationView(window);
    await expect(bodyEn).toBeVisible();
    expect((await measureTurn(window.getByTestId("note-column-turn").last())).order).toEqual([
      "note-column-steps-toggle",
      "note-column-reading",
      "note-column-reply",
    ]);

    // --- English turn with live steps folded by hand before landing ---
    await pointAndClick(window, window.getByTestId("conversation-new-button").first());
    await setScenario(enScenario);
    await sendMessage(window, "Check Harborview cold-room excursions with steps folded.");
    await openConversationView(window);
    await window.mouse.move(20, 20);
    const turnEnFolded = window.getByTestId("note-column-turn").last();
    const replyEnFolded = turnEnFolded.getByTestId("note-column-reply");
    await expect(replyEnFolded).toBeVisible({ timeout: 20_000 });
    await stepTo(1);
    await expect(replyEnFolded).toContainText("coastal humidity and summer peak tariffs", {
      timeout: 15_000,
    });
    await assertZeroJumpLanding(turnEnFolded, replyEnFolded, "folded");

    // --- Simplified Chinese streaming turn (live steps open by default) ---
    const zhScenario = {
      query: "青湾保税冷库",
      stages: [
        {
          chunks: ["青湾保税冷库一至十月累计发生**27次温控偏差**", "{{H1_HEAD}}"],
        },
        {
          waitStep: 1,
          chunks: [
            "{{H1_TAIL}}，非计划压缩机停机时间达214.0小时，夏季高峰电价使全年电费同比上升28.7%至964.0万元[:888.88zz]{{H2}}。\n\n",
            "上述两项指标均显著高于港湾冷库的同期水平，建议优先排查压缩机冗余配置",
          ],
        },
      ],
      finishStep: 2,
    };

    await pointAndClick(window, window.getByTestId("conversation-new-button").first());
    await setLanguage(window, "zh-CN");
    await setScenario(zhScenario);

    await sendMessage(window, "总结青湾保税冷库的温控偏差与电费变化。");
    await openConversationView(window);
    await window.mouse.move(20, 20);

    const turnZh = window.getByTestId("note-column-turn").last();
    const replyZh = turnZh.getByTestId("note-column-reply");

    await expect(replyZh).toBeVisible({ timeout: 20_000 });
    await expect(window.getByTestId("conversation-name").first()).toContainText(
      "总结青湾保税冷库的温控偏差与电费变化。",
    );
    await expect(replyZh).toHaveAttribute("data-streaming", "");
    await expect(replyZh).toContainText("青湾保税冷库一至十月累计发生27次温控偏差");
    expect(await replyZh.innerText()).not.toContain("[:");
    await expect(replyZh.locator('[data-testid="citation-chip"]')).toHaveCount(0);
    const bodyZh = window.getByTestId("note-conversation-body");
    const heightStage0Zh = await bodyZh.evaluate((el) => el.getBoundingClientRect().height);

    await stepTo(1);
    await expect(replyZh.locator('[data-testid="citation-chip"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(replyZh).toContainText("建议优先排查压缩机冗余配置");
    expect(await replyZh.innerText()).not.toContain("[:");
    expect(await replyZh.innerText()).not.toContain("888.88");
    await expect
      .poll(() => bodyZh.evaluate((el) => el.getBoundingClientRect().height))
      .toBeGreaterThan(heightStage0Zh);
    const zhFit = await bodyZh.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(zhFit).toBeLessThanOrEqual(2);

    await assertZeroJumpLanding(turnZh, replyZh, "open");

    // Capture finished Chinese stills (light & dark) with the reading line above the reply.
    await setTheme(window, "light");
    await shot(window, "pr4193-finished-zh-light");
    await setTheme(window, "dark");
    await shot(window, "pr4193-finished-zh-dark");
    await setTheme(window, "light");

    // --- Simplified Chinese turn with live steps folded by hand before landing ---
    await pointAndClick(window, window.getByTestId("conversation-new-button").first());
    await setScenario(zhScenario);
    await sendMessage(window, "折叠步骤后总结青湾保税冷库的温控偏差。");
    await openConversationView(window);
    await window.mouse.move(20, 20);
    const turnZhFolded = window.getByTestId("note-column-turn").last();
    const replyZhFolded = turnZhFolded.getByTestId("note-column-reply");
    await expect(replyZhFolded).toBeVisible({ timeout: 20_000 });
    await stepTo(1);
    await expect(replyZhFolded).toContainText("建议优先排查压缩机冗余配置", { timeout: 15_000 });
    await assertZeroJumpLanding(turnZhFolded, replyZhFolded, "folded");
  } finally {
    await app.close();
  }
});

test("streams a 30,000-character reply with a 500-row table smoothly and keeps literal [cite:...] in code intact", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_STREAM_REPLY_FILE: scenarioPath() },
  });
  await acceptPlainTextKeys(window);

  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1360, 860);
    await setTheme(window, "light");
    await setLanguage(window, "en");
    await setupWorkspace(window);

    const rowChunks: string[] = [];
    for (let i = 1; i <= 500; i += 10) {
      let batch = "";
      for (let r = i; r < i + 10 && r <= 500; r++) {
        batch += `| ${r} | Harborview ${r} | North Bay ${r} | Cold-room sensor log entry ${r} |\n`;
      }
      rowChunks.push(batch);
    }

    const scenario = {
      query: "Harborview temperature excursions",
      stages: [
        {
          chunks: [
            "Harborview Coastal Depot logged 19 excursions {{H1}}. Literal `[cite:deadbeef]` stays visible.\n\n",
            "```txt\nSample [cite:deadbeef] in fence\n```\n\n",
            "| # | Depot | Region | Detail |\n| --- | --- | --- | --- |\n",
            ...rowChunks.slice(0, 10),
          ],
          delayMs: 15,
        },
        {
          waitStep: 1,
          chunks: rowChunks.slice(10),
          delayMs: 15,
        },
      ],
      finishStep: 2,
    };

    const p95LagSamples: number[] = [];
    const tbtSamples: number[] = [];
    const maxLongTaskSamples: number[] = [];
    const rafP95Samples: number[] = [];
    for (let sample = 0; sample < 3; sample += 1) {
      if (sample > 0) {
        await pointAndClick(window, window.getByTestId("conversation-new-button").first());
      }
      await setScenario(scenario);
      await sendMessage(window, `Build the full 500-row excursion table (${sample + 1}).`);
      await openConversationView(window);

      const turn = window.getByTestId("note-column-turn").last();
      const reply = turn.getByTestId("note-column-reply");
      await expect(reply.locator("tbody tr")).toHaveCount(101, { timeout: 20_000 });
      await expect(reply).toHaveAttribute("data-streaming", "");
      await expect(reply).toContainText("[cite:deadbeef]");
      await expect(reply).toContainText("Sample [cite:deadbeef] in fence");

      // Mark the first body row DOM element and install main-thread responsiveness recorders
      // (event-loop timer lag + W3C longtask observer + rAF) while rows 101..500 stream in.
      await reply.evaluate((el) => {
        const rows = el.querySelectorAll("tbody tr");
        const first = rows[1];
        if (first) first.setAttribute("data-preserved-row", "yes");

        const rafIntervals: number[] = [];
        let lastRaf = performance.now();
        let active = true;
        const tickRaf = (now: number) => {
          if (!active) return;
          rafIntervals.push(now - lastRaf);
          lastRaf = now;
          requestAnimationFrame(tickRaf);
        };
        requestAnimationFrame(tickRaf);

        const STEP_MS = 10;
        const timerLags: number[] = [];
        let expected = performance.now() + STEP_MS;
        let timerId: number | null = null;
        const tickTimer = () => {
          if (!active) return;
          const now = performance.now();
          timerLags.push(Math.max(0, now - expected));
          expected = now + STEP_MS;
          timerId = window.setTimeout(tickTimer, STEP_MS);
        };
        timerId = window.setTimeout(tickTimer, STEP_MS);

        const longTasks: number[] = [];
        let observer: PerformanceObserver | null = null;
        try {
          observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              longTasks.push(entry.duration);
            }
          });
          observer.observe({ type: "longtask", buffered: false });
        } catch {
          observer = null;
        }

        const startedAt = performance.now();
        (window as unknown as Record<string, unknown>).__streamMetrics = {
          stop: () => {
            active = false;
            if (timerId !== null) clearTimeout(timerId);
            observer?.disconnect();
            return {
              elapsedMs: performance.now() - startedAt,
              rafIntervals,
              timerLags,
              longTasks,
            };
          },
        };
      });

      await stepTo(1);
      await expect(reply.locator("tbody tr")).toHaveCount(501, { timeout: 30_000 });

      const stats = await reply.evaluate((el) => {
        const api = (
          window as unknown as {
            __streamMetrics?: {
              stop: () => {
                elapsedMs: number;
                rafIntervals: number[];
                timerLags: number[];
                longTasks: number[];
              };
            };
          }
        ).__streamMetrics;
        const raw = api?.stop() ?? {
          elapsedMs: 0,
          rafIntervals: [],
          timerLags: [],
          longTasks: [],
        };
        const percentile = (values: number[], p: number) => {
          if (values.length === 0) return 0;
          const sorted = [...values].sort((a, b) => a - b);
          return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
        };
        const positiveRaf = raw.rafIntervals.filter((n) => n > 0);
        const tbtMs = raw.longTasks.reduce((sum, dur) => sum + Math.max(0, dur - 50), 0);
        const maxLongTaskMs = raw.longTasks.reduce((m, dur) => Math.max(m, dur), 0);
        const firstRowStillSame = el
          .querySelectorAll("tbody tr")[1]
          ?.getAttribute("data-preserved-row");
        const textLen = (el.textContent ?? "").length;
        return {
          elapsedMs: raw.elapsedMs,
          rafCount: positiveRaf.length,
          rafP95: percentile(positiveRaf, 0.95),
          lagCount: raw.timerLags.length,
          p50Lag: percentile(raw.timerLags, 0.5),
          p95Lag: percentile(raw.timerLags, 0.95),
          maxLag: percentile(raw.timerLags, 1),
          longTaskCount: raw.longTasks.length,
          tbtMs,
          maxLongTaskMs,
          firstRowStillSame,
          textLen,
        };
      });

      console.log(
        `[chatReplyStreaming sample=${sample + 1}] elapsed=${stats.elapsedMs.toFixed(1)}ms lagCount=${stats.lagCount} p50Lag=${stats.p50Lag.toFixed(1)}ms p95Lag=${stats.p95Lag.toFixed(1)}ms maxLag=${stats.maxLag.toFixed(1)}ms longTasks=${stats.longTaskCount} tbt=${stats.tbtMs.toFixed(1)}ms maxLT=${stats.maxLongTaskMs.toFixed(1)}ms rafP95=${stats.rafP95.toFixed(1)}ms`,
      );

      expect(stats.lagCount).toBeGreaterThan(0);
      expect(stats.firstRowStillSame).toBe("yes");
      expect(stats.textLen).toBeGreaterThan(25_000);
      p95LagSamples.push(stats.p95Lag);
      tbtSamples.push(stats.tbtMs);
      maxLongTaskSamples.push(stats.maxLongTaskMs);
      rafP95Samples.push(stats.rafP95);

      await stepTo(2);
      await expect(turn.getByTestId("note-column-copy")).toBeVisible({ timeout: 15_000 });
      await expect(reply).not.toHaveAttribute("data-streaming", "");

      const afterLandSame = await reply.evaluate((el) =>
        el.querySelectorAll("tbody tr")[1]?.getAttribute("data-preserved-row"),
      );
      expect(afterLandSame).toBe("yes");
      await expect(reply).toContainText("[cite:deadbeef]");
      await expect(reply).toContainText("Sample [cite:deadbeef] in fence");
    }

    const medianOf = (values: number[]) =>
      [...values].sort((a, b) => a - b)[1] ?? Number.POSITIVE_INFINITY;
    const medianP95Lag = medianOf(p95LagSamples);
    const medianTbt = medianOf(tbtSamples);
    const medianMaxLongTask = medianOf(maxLongTaskSamples);
    console.log(
      `[chatReplyStreaming summary] medianP95Lag=${medianP95Lag.toFixed(1)}ms medianTbt=${medianTbt.toFixed(1)}ms medianMaxLT=${medianMaxLongTask.toFixed(1)}ms rafP95s=[${rafP95Samples.map((v) => v.toFixed(1)).join(",")}]`,
    );
    expect(medianP95Lag).toBeLessThan(60);
  } finally {
    await app.close();
  }
});
