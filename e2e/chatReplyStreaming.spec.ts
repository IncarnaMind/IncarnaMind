import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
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
  sidebarFolder,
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
  const folderRow = sidebarFolder(window, "Field Study").getByTestId("folder-row");
  if ((await folderRow.getAttribute("aria-expanded")) !== "true") {
    await pointAndClick(window, folderRow);
  }
  await pointAndClick(
    window,
    window.locator(`[data-testid="mind-row"][data-mind-id="${made.mindId}"]`).first(),
  );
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

    // --- English streaming turn ---
    await setScenario({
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
    });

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

    // Capture English streaming stills (light & dark) while still streaming!
    await shot(window, "pr2-streaming-en-light");
    await setTheme(window, "dark");
    await shot(window, "pr2-streaming-en-dark");
    await setTheme(window, "light");

    // Measure landing with live steps open (the default since #4123).
    const liveToggleEn = turnEn.getByTestId("note-column-live-toggle");
    await expect(liveToggleEn).toHaveAttribute("aria-expanded", "true");
    const measureEn = () =>
      turnEn.evaluate((turnEl) => {
        const stepsBox = turnEl.querySelector(".note-column-steps")?.getBoundingClientRect();
        const replyEl = turnEl.querySelector('[data-testid="note-column-reply"]');
        const box = replyEl?.getBoundingClientRect();
        const frameBox = replyEl?.querySelector(".note-ask-reply-frame")?.getBoundingClientRect();
        const footBox = replyEl?.querySelector(".note-column-reply-foot")?.getBoundingClientRect();
        const firstP = replyEl?.querySelector("p");
        const firstPBox = firstP?.getBoundingClientRect();
        const firstChipBox = replyEl
          ?.querySelector('[data-testid="citation-chip"]')
          ?.getBoundingClientRect();
        return {
          turnTop: turnEl.getBoundingClientRect().top,
          stepsHeight: stepsBox?.height ?? 0,
          replyTop: box?.top ?? 0,
          replyHeight: box?.height ?? 0,
          frameHeight: frameBox?.height ?? 0,
          footHeight: footBox?.height ?? 0,
          pTop: firstPBox?.top ?? null,
          chipTop: firstChipBox?.top ?? null,
          sameReply: replyEl?.getAttribute("data-preserved-reply") ?? null,
          sameP: firstP?.getAttribute("data-preserved-p") ?? null,
        };
      });
    await replyEn.evaluate((el) => {
      el.setAttribute("data-preserved-reply", "yes");
      el.querySelector("p")?.setAttribute("data-preserved-p", "yes");
    });
    const beforeLandEn = await measureEn();

    // Stage 2: finish the turn; live steps auto-collapse (#4123) and the reading line may appear
    // below the reply, while the reply frame and footer themselves must not jump or remount.
    await stepTo(2);
    await expect(turnEn.getByTestId("note-column-copy")).toBeVisible({ timeout: 15_000 });
    await expect(replyEn).not.toHaveAttribute("data-streaming", "");
    await expect(turnEn.getByTestId("note-column-steps-toggle")).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    const afterLandEn = await measureEn();
    const stepsCollapsedBy = beforeLandEn.stepsHeight - afterLandEn.stepsHeight;
    const replyDeltaInTurn =
      beforeLandEn.replyTop - beforeLandEn.turnTop - (afterLandEn.replyTop - afterLandEn.turnTop);
    const belowReplyAdded = afterLandEn.replyHeight - beforeLandEn.replyHeight;

    expect(afterLandEn.sameReply).toBe("yes");
    expect(afterLandEn.sameP).toBe("yes");
    expect(stepsCollapsedBy).toBeGreaterThan(0);
    expect(Math.abs(replyDeltaInTurn - stepsCollapsedBy)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(beforeLandEn.replyTop - afterLandEn.replyTop - belowReplyAdded),
    ).toBeLessThanOrEqual(1);
    expect(Math.abs(afterLandEn.frameHeight - beforeLandEn.frameHeight)).toBeLessThanOrEqual(1);
    expect(Math.abs(afterLandEn.footHeight - beforeLandEn.footHeight)).toBeLessThanOrEqual(1);
    if (beforeLandEn.pTop !== null && afterLandEn.pTop !== null) {
      expect(
        Math.abs(
          afterLandEn.pTop - afterLandEn.replyTop - (beforeLandEn.pTop - beforeLandEn.replyTop),
        ),
      ).toBeLessThanOrEqual(1);
    }
    if (beforeLandEn.chipTop !== null && afterLandEn.chipTop !== null) {
      expect(
        Math.abs(
          afterLandEn.chipTop -
            afterLandEn.replyTop -
            (beforeLandEn.chipTop - beforeLandEn.replyTop),
        ),
      ).toBeLessThanOrEqual(1);
    }

    // --- Simplified Chinese streaming turn (fresh conversation so its title and height belong to it) ---
    await pointAndClick(window, window.getByTestId("conversation-new-button").first());
    await setLanguage(window, "zh-CN");
    await setScenario({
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
    });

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

    // Capture Chinese streaming stills (light & dark) while still streaming!
    await setTheme(window, "light");
    await shot(window, "pr2-streaming-zh-light");
    await setTheme(window, "dark");
    await shot(window, "pr2-streaming-zh-dark");
    await setTheme(window, "light");

    const liveToggleZh = turnZh.getByTestId("note-column-live-toggle");
    if ((await liveToggleZh.getAttribute("aria-expanded")) === "true") {
      await pointAndClick(window, liveToggleZh);
    }
    const beforeLandZh = await replyZh.evaluate((el) => ({
      replyTop: el.getBoundingClientRect().top,
      pTop: el.querySelector("p")?.getBoundingClientRect().top ?? null,
    }));

    await stepTo(2);
    await expect(turnZh.getByTestId("note-column-copy")).toBeVisible({ timeout: 15_000 });
    await expect(replyZh).not.toHaveAttribute("data-streaming", "");

    const afterLandZh = await replyZh.evaluate((el) => ({
      replyTop: el.getBoundingClientRect().top,
      pTop: el.querySelector("p")?.getBoundingClientRect().top ?? null,
    }));

    expect(Math.abs(afterLandZh.replyTop - beforeLandZh.replyTop)).toBeLessThanOrEqual(1);
    if (beforeLandZh.pTop !== null && afterLandZh.pTop !== null) {
      expect(Math.abs(afterLandZh.pTop - beforeLandZh.pTop)).toBeLessThanOrEqual(1);
    }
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

    await setScenario({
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
    });

    await sendMessage(window, "Build the full 500-row excursion table.");
    await openConversationView(window);

    const turn = window.getByTestId("note-column-turn").last();
    const reply = turn.getByTestId("note-column-reply");
    await expect(reply.locator("tbody tr")).toHaveCount(101, { timeout: 20_000 });
    await expect(reply).toHaveAttribute("data-streaming", "");
    await expect(reply).toContainText("[cite:deadbeef]");
    await expect(reply).toContainText("Sample [cite:deadbeef] in fence");

    // Mark the first body row DOM element and install a rAF interval recorder while rows 101..500 stream in.
    await reply.evaluate((el) => {
      const rows = el.querySelectorAll("tbody tr");
      const first = rows[1];
      if (first) first.setAttribute("data-preserved-row", "yes");
      const intervals: number[] = [];
      let last = performance.now();
      let active = true;
      const tick = (now: number) => {
        if (!active) return;
        intervals.push(now - last);
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      (window as unknown as Record<string, unknown>).__streamFrames = {
        stop: () => {
          active = false;
          return intervals;
        },
      };
    });

    await stepTo(1);
    await expect(reply.locator("tbody tr")).toHaveCount(501, { timeout: 30_000 });

    const stats = await reply.evaluate((el) => {
      const api = (window as unknown as { __streamFrames?: { stop: () => number[] } })
        .__streamFrames;
      const intervals = (api?.stop() ?? []).filter((n) => n > 0);
      intervals.sort((a, b) => a - b);
      const p95 =
        intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * 0.95))] ?? 0;
      const firstRowStillSame = el
        .querySelectorAll("tbody tr")[1]
        ?.getAttribute("data-preserved-row");
      const textLen = (el.textContent ?? "").length;
      return {
        count: intervals.length,
        p95,
        max: intervals.at(-1) ?? 0,
        firstRowStillSame,
        textLen,
      };
    });

    expect(stats.count).toBeGreaterThan(0);
    expect(stats.p95).toBeLessThan(50);
    expect(stats.firstRowStillSame).toBe("yes");
    expect(stats.textLen).toBeGreaterThan(25_000);

    await stepTo(2);
    await expect(turn.getByTestId("note-column-copy")).toBeVisible({ timeout: 15_000 });
    await expect(reply).not.toHaveAttribute("data-streaming", "");

    const afterLandSame = await reply.evaluate((el) =>
      el.querySelectorAll("tbody tr")[1]?.getAttribute("data-preserved-row"),
    );
    expect(afterLandSame).toBe("yes");
    await expect(reply).toContainText("[cite:deadbeef]");
    await expect(reply).toContainText("Sample [cite:deadbeef] in fence");
  } finally {
    await app.close();
  }
});
