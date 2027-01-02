import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  pointAndClick,
  removeDataFolder,
} from "./app";
import { callTool, inCanvas, pointInCanvas, showCanvasTab } from "./canvases";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const FIXTURES = join(__dirname, "fixtures", "canvases");

let dataDir: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
});

interface PublishedCanvasResult {
  canvasId: string;
  version: number;
  errors?: string[];
  errorNote?: string;
}

test("real AI-made Canvas pages work: pomodoro counts, ledger form saves across tab close, restart and AI update, and load errors reach the AI", async () => {
  test.setTimeout(180_000);
  const pomodoroHtml = await readFile(join(FIXTURES, "pomodoro-02.html"), "utf8");
  const ledgerHtml = await readFile(join(FIXTURES, "ledger-01.html"), "utf8");
  const chartErrorHtml = await readFile(join(FIXTURES, "chart-04.html"), "utf8");

  let ledgerId = "";
  let folderId = "";
  {
    const { app, window } = await launchApp(dataDir, { home, sandboxed: true });
    try {
      await dismissChatSetup(window);
      folderId = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.createLibraryGroup({ name: "Tools", description: "Canvas tools" })).id;
      });
      await acceptPlainTextKeys(window);
      const launch = await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.setAgentsEnabled(true);
        return (await bridge.connectAgent({ name: "Claude Code", folderIds: [id], propose: true }))
          .launch;
      }, folderId);
      const agent = new Client({ name: "test-agent", version: "1.0.0" });
      await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));

      // 1. Pomodoro (dead on main from localStorage SecurityError): start the timer and see it count.
      const pomodoroPublished = await callTool<PublishedCanvasResult>(agent, "publish_canvas", {
        title: "番茄钟",
        html: pomodoroHtml,
        folderId,
      });
      expect(pomodoroPublished.errors).toBeUndefined();
      const pomodoroUrl = await showCanvasTab(window, pomodoroPublished.canvasId);
      await expect
        .poll(() => inCanvas(app, pomodoroUrl, "document.getElementById('timer')?.textContent"))
        .toBe("25:00");
      expect(await inCanvas(app, pomodoroUrl, "document.compatMode")).toBe("CSS1Compat");
      const startBtn = await pointInCanvas(
        app,
        window,
        pomodoroPublished.canvasId,
        pomodoroUrl,
        "#startBtn",
      );
      await window.mouse.click(startBtn.x, startBtn.y);
      await expect
        .poll(() => inCanvas(app, pomodoroUrl, "document.getElementById('timer')?.textContent"), {
          timeout: 5_000,
        })
        .toMatch(/^24:5\d$/);

      // 2. Ledger (form submit + localStorage): add two records, close the tab at once, reopen and see both.
      const ledgerPublished = await callTool<PublishedCanvasResult>(agent, "publish_canvas", {
        title: "记账小工具",
        html: ledgerHtml,
        folderId,
      });
      expect(ledgerPublished.errors).toBeUndefined();
      ledgerId = ledgerPublished.canvasId;
      const ledgerUrl = await showCanvasTab(window, ledgerId);
      await expect
        .poll(() => inCanvas(app, ledgerUrl, "document.getElementById('addForm') !== null"))
        .toBe(true);

      const addRecord = async (url: string, amount: string, note: string) => {
        await inCanvas(
          app,
          url,
          `(() => {
            document.getElementById("amount").value = ${JSON.stringify(amount)};
            document.getElementById("note").value = ${JSON.stringify(note)};
          })()`,
        );
        const submit = await pointInCanvas(
          app,
          window,
          ledgerId,
          url,
          "#addForm button[type=submit]",
        );
        await window.mouse.click(submit.x, submit.y);
      };

      await addRecord(ledgerUrl, "28.50", "午饭");
      await expect
        .poll(() => inCanvas(app, ledgerUrl, "document.querySelectorAll('#list tr').length"))
        .toBe(1);
      await addRecord(ledgerUrl, "15.00", "地铁卡");
      await expect
        .poll(() => inCanvas(app, ledgerUrl, "document.querySelectorAll('#list tr').length"))
        .toBe(2);

      // Close the tab at once after the second record is added.
      const ledgerTab = window.locator(`[data-testid="canvas-tab"][data-canvas-id="${ledgerId}"]`);
      await ledgerTab.hover();
      await pointAndClick(window, ledgerTab.locator("..").getByTestId("tab-close"));
      await expect(ledgerTab).toHaveCount(0);

      // Reopen the Canvas tab and verify both records survived.
      await openFromAllByKey(window, `canvas:${ledgerId}`);
      const reopenedUrl = await showCanvasTab(window, ledgerId);
      await expect
        .poll(() => inCanvas(app, reopenedUrl, "document.getElementById('list')?.innerText ?? ''"))
        .toContain("午饭");
      await expect
        .poll(() => inCanvas(app, reopenedUrl, "document.getElementById('list')?.innerText ?? ''"))
        .toContain("地铁卡");

      // 3. Real broken chart from corpus + two-line error page: AI hears the uncaught error and fixes it;
      //    nothing written to localStorage during the unseen probe is kept.
      const brokenChart = await callTool<PublishedCanvasResult>(agent, "publish_canvas", {
        title: "奥斯陆气温",
        html: chartErrorHtml,
        folderId,
      });
      expect(brokenChart.errors?.[0]).toContain("Identifier 'top' has already been declared");
      expect(brokenChart.errorNote).toContain("update_canvas");

      const fixedChart = await callTool<PublishedCanvasResult>(agent, "update_canvas", {
        canvasId: brokenChart.canvasId,
        version: 1,
        html: chartErrorHtml
          .replace(
            "const left = 60, right = 700, top = 30, bottom = 360;",
            "const left = 60, right = 700, padTop = 30, bottom = 360;",
          )
          .replace(
            "const y = v => top + (vMax - v) / (vMax - vMin) * (bottom - top);",
            "const y = v => padTop + (vMax - v) / (vMax - vMin) * (bottom - padTop);",
          ),
      });
      expect(fixedChart.errors).toBeUndefined();
      expect(fixedChart.errorNote).toBeUndefined();

      const twoLineBroken = await callTool<PublishedCanvasResult>(agent, "publish_canvas", {
        title: "Two-line error",
        html: '<!doctype html><meta charset="utf-8"><p>Hi</p>\n<script>const n = Number(localStorage.getItem("runs") || "0") + 1; localStorage.setItem("runs", String(n)); window.runsOnOpen = n; throw new Error("two-line-fault");</script>',
        folderId,
      });
      expect(twoLineBroken.errors?.[0]).toContain("two-line-fault");
      expect(twoLineBroken.errorNote).toContain("update_canvas");
      const probeCheckUrl = await showCanvasTab(window, twoLineBroken.canvasId);
      await expect.poll(() => inCanvas(app, probeCheckUrl, "window.runsOnOpen ?? null")).toBe(1);

      await agent.close();
    } finally {
      await app.close();
    }
  }

  // 4. Restart the app and verify both ledger records survive restart AND survive an AI update.
  {
    const { app, window } = await launchApp(dataDir, { home, sandboxed: true });
    try {
      await dismissChatSetup(window);
      await openFromAllByKey(window, `canvas:${ledgerId}`);
      const afterRestartUrl = await showCanvasTab(window, ledgerId);
      await expect
        .poll(() =>
          inCanvas(app, afterRestartUrl, "document.getElementById('list')?.innerText ?? ''"),
        )
        .toContain("午饭");
      await expect
        .poll(() =>
          inCanvas(app, afterRestartUrl, "document.getElementById('list')?.innerText ?? ''"),
        )
        .toContain("地铁卡");

      // Have the AI update the Canvas HTML and verify both saved records are still there.
      const launch = await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (
          await bridge.connectAgent({ name: "Claude Code 2", folderIds: [id], propose: true })
        ).launch;
      }, folderId);
      const agent = new Client({ name: "test-agent-2", version: "1.0.0" });
      await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
      const updated = await callTool<PublishedCanvasResult>(agent, "update_canvas", {
        canvasId: ledgerId,
        version: 1,
        html: ledgerHtml.replace("<h1>记账小工具</h1>", "<h1>记账小工具 v2</h1>"),
      });
      expect(updated.version).toBe(2);
      expect(updated.errors).toBeUndefined();

      await expect(
        window.locator(`[data-testid="canvas-view"][data-canvas-id="${ledgerId}"]`),
      ).toHaveAttribute("data-canvas-version", "2", { timeout: 15_000 });
      const updatedUrl = await showCanvasTab(window, ledgerId);
      await expect
        .poll(() => inCanvas(app, updatedUrl, "document.querySelector('h1')?.textContent"))
        .toBe("记账小工具 v2");
      await expect
        .poll(() => inCanvas(app, updatedUrl, "document.getElementById('list')?.innerText ?? ''"))
        .toContain("午饭");
      await expect
        .poll(() => inCanvas(app, updatedUrl, "document.getElementById('list')?.innerText ?? ''"))
        .toContain("地铁卡");

      // 5. Close the agent first, then add two records back-to-back so the second sits inside the
      //    300 ms gather window and quit the app immediately via app.quit() (Cmd+Q path).
      await agent.close();
      const addQuick = async (amount: string, note: string) => {
        await inCanvas(
          app,
          updatedUrl,
          `(() => {
            document.getElementById("amount").value = ${JSON.stringify(amount)};
            document.getElementById("note").value = ${JSON.stringify(note)};
          })()`,
        );
        const submit = await pointInCanvas(
          app,
          window,
          ledgerId,
          updatedUrl,
          "#addForm button[type=submit]",
        );
        await window.mouse.click(submit.x, submit.y);
      };
      await addQuick("9.00", "早餐");
      await addQuick("18.00", "咖啡");
      await expect
        .poll(() => inCanvas(app, updatedUrl, "document.querySelectorAll('#list tr').length"))
        .toBe(4);

      const exited = new Promise<void>((resolve) => {
        app.process().once("exit", () => resolve());
      });
      await app.evaluate(({ app: electronApp }) => {
        electronApp.quit();
      });
      await exited;
    } finally {
      await app.close().catch(() => {});
    }
  }

  // 6. Relaunch after app.quit() and verify the record entered right before quitting survived.
  {
    const { app, window } = await launchApp(dataDir, { home, sandboxed: true });
    try {
      await dismissChatSetup(window);
      await openFromAllByKey(window, `canvas:${ledgerId}`);
      const afterQuitUrl = await showCanvasTab(window, ledgerId);
      for (const note of ["午饭", "地铁卡", "早餐", "咖啡"]) {
        await expect
          .poll(() =>
            inCanvas(app, afterQuitUrl, "document.getElementById('list')?.innerText ?? ''"),
          )
          .toContain(note);
      }
      await window.screenshot({ path: test.info().outputPath("ledger-persisted.png") });
    } finally {
      await app.close();
    }
  }
});
