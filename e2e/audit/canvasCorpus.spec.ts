/**
 * Runs a local Canvas HTML corpus (CANVAS_CORPUS) through the real app: publishes each page via
 * `publish_canvas`, opens it in a Canvas tab, exercises visible buttons / forms (including close
 * and reopen persistence for pages with forms), and writes one JSON line per page to
 * CANVAS_CORPUS_OUT.
 */
import { appendFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { openFromAllByKey } from "../all";
import { createDataFolder, dismissChatSetup, launchApp, removeDataFolder } from "../app";
import { callTool, connectCanvasAgent, inCanvas, showCanvasTab } from "../canvases";

interface CorpusEntry {
  file: string;
  title?: string;
  form?: boolean;
  localStorage?: boolean;
}

interface PublishedResult {
  canvasId: string;
  version: number;
  errors?: string[];
  errorNote?: string;
}

interface CorpusRow {
  id: string;
  file: string;
  title: string;
  published: { errors: string[]; errorNote?: string } | null;
  openErrors: string[];
  clickErrors: string[];
  hasForm: boolean;
  formChanged: boolean | null;
  formPersisted: boolean | null;
  buttonsClicked: number;
  buttonsChanged: number;
  elapsedMs: number;
  timedOut?: boolean;
}

const CORPUS_DIR = process.env.CANVAS_CORPUS ?? "";
const OUT_FILE = process.env.CANVAS_CORPUS_OUT ?? "";
const PER_PAGE_BUDGET_MS = 2_000;
const PUBLISHES_PER_AGENT = 50;

const remainingMs = (deadline: number) => Math.max(0, deadline - Date.now());

async function installErrorRecorder(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: electronApp }) => {
    const store = new Map<string, string[]>();
    (
      globalThis as unknown as { __canvasCorpusErrors?: Map<string, string[]> }
    ).__canvasCorpusErrors = store;
    electronApp.on("web-contents-created", (_event, contents) => {
      if (contents.getType() !== "webview") return;
      contents.on("console-message", (event) => {
        if (event.level !== "error" || !/^Uncaught\b/.test(event.message)) return;
        const url = contents.getURL();
        if (!url) return;
        const list = store.get(url) ?? [];
        const cleaned = event.message.replace(/\s+/g, " ").trim().slice(0, 200);
        if (!list.includes(cleaned)) list.push(cleaned);
        store.set(url, list);
      });
    });
  });
}

async function takeErrors(app: ElectronApplication, url: string): Promise<string[]> {
  return app.evaluate((_electron, targetUrl) => {
    const store = (globalThis as unknown as { __canvasCorpusErrors?: Map<string, string[]> })
      .__canvasCorpusErrors;
    const list = store?.get(targetUrl) ?? [];
    store?.set(targetUrl, []);
    return list;
  }, url);
}

async function closeCanvasTab(window: Page, canvasId: string): Promise<void> {
  const tab = window.locator(`[data-testid="canvas-tab"][data-canvas-id="${canvasId}"]`);
  if ((await tab.count()) === 0) return;
  await tab
    .locator("..")
    .getByTestId("tab-close")
    .click({ force: true, timeout: 1_000 })
    .catch(() => {});
  await expect(tab)
    .toHaveCount(0, { timeout: 1_000 })
    .catch(() => {});
}

async function waitForCanvasBody(
  app: ElectronApplication,
  url: string,
  deadline: number,
): Promise<boolean> {
  while (Date.now() < deadline) {
    const ready = await inCanvas(
      app,
      url,
      "document.readyState === 'complete' && Boolean(document.body)",
    ).catch(() => false);
    if (ready === true) return true;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return false;
}

const FILL_AND_SUBMIT_SCRIPT = (marker: string) => `(() => {
  const form = document.querySelector("form");
  if (!form) return { hasForm: false, beforeText: "", afterText: "", beforeLs: "", afterLs: "" };
  const beforeText = document.body?.innerText ?? "";
  const beforeLs = JSON.stringify(localStorage);
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const fields = form.querySelectorAll("input, select, textarea");
  for (const field of fields) {
    if (field.disabled || field.type === "hidden" || field.type === "submit" || field.type === "button" || field.type === "reset") continue;
    if (field.tagName === "SELECT") {
      if (field.options.length > 0 && !field.value) {
        const pick = [...field.options].find((o) => !o.disabled && o.value !== "") ?? field.options[0];
        if (pick) field.value = pick.value;
      }
    } else if (field.type === "checkbox" || field.type === "radio") {
      field.checked = true;
    } else if (
      field.type === "number" ||
      field.type === "range" ||
      field.inputMode === "decimal" ||
      field.inputMode === "numeric"
    ) {
      field.value = "42";
    } else if (field.type === "date") {
      if (!field.value) field.value = today;
    } else if (field.type === "month") {
      if (!field.value) field.value = month;
    } else if (field.type === "time") {
      if (!field.value) field.value = "09:30";
    } else if (field.type === "email") {
      field.value = "corpus@example.com";
    } else if (field.type === "url") {
      field.value = "https://example.com";
    } else if (field.type === "tel") {
      field.value = "5550100";
    } else {
      field.value = ${JSON.stringify(marker)};
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const submitBtn = form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
  if (submitBtn && typeof submitBtn.click === "function") {
    submitBtn.click();
  } else if (typeof form.requestSubmit === "function") {
    form.requestSubmit();
  } else {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  }
  return {
    hasForm: true,
    beforeText,
    afterText: document.body?.innerText ?? "",
    beforeLs,
    afterLs: JSON.stringify(localStorage),
  };
})()`;

const CLICK_BUTTONS_SCRIPT = `(() => {
  const buttons = [...document.querySelectorAll("button")].filter((btn) => {
    if (btn.disabled) return false;
    const rect = btn.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(btn).visibility !== "hidden";
  });
  let clicked = 0;
  let changed = 0;
  for (const btn of buttons.slice(0, 6)) {
    const before = document.body?.innerHTML ?? "";
    try { btn.click(); } catch (_e) {}
    clicked += 1;
    if ((document.body?.innerHTML ?? "") !== before) changed += 1;
  }
  return { clicked, changed };
})()`;

test("audit every Canvas corpus page in the real app", async () => {
  test.skip(!CORPUS_DIR || !OUT_FILE, "Set CANVAS_CORPUS and CANVAS_CORPUS_OUT to run this audit.");
  test.setTimeout(360_000);

  const index = JSON.parse(await readFile(join(CORPUS_DIR, "index.json"), "utf8")) as CorpusEntry[];
  await mkdir(dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, "", "utf8");

  const dataDir = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(dataDir, { home, sandboxed: true });
  const agents: Client[] = [];
  try {
    await dismissChatSetup(window);
    await installErrorRecorder(app);

    let agent: Client | null = null;
    let publishedOnAgent = 0;
    const getAgent = async (): Promise<Client> => {
      if (agent && publishedOnAgent < PUBLISHES_PER_AGENT) return agent;
      agent = await connectCanvasAgent(window, `Corpus ${agents.length + 1}`);
      agents.push(agent);
      publishedOnAgent = 0;
      return agent;
    };

    for (let i = 0; i < index.length; i += 1) {
      const entry = index[i];
      if (!entry) continue;
      const html = await readFile(join(CORPUS_DIR, entry.file), "utf8");
      const title = (entry.title || entry.file).slice(0, 180);
      const startedAt = Date.now();
      const deadline = startedAt + PER_PAGE_BUDGET_MS;

      const currentAgent = await getAgent();
      const publishedResult = await callTool<PublishedResult>(currentAgent, "publish_canvas", {
        title,
        html,
      });
      publishedOnAgent += 1;
      const canvasId = publishedResult.canvasId;
      const published = publishedResult.errors?.length
        ? {
            errors: publishedResult.errors,
            ...(publishedResult.errorNote ? { errorNote: publishedResult.errorNote } : {}),
          }
        : null;

      let openErrors: string[] = [];
      let clickErrors: string[] = [];
      let hasForm = entry.form === true;
      let formChanged: boolean | null = null;
      let formPersisted: boolean | null = null;
      let buttonsClicked = 0;
      let buttonsChanged = 0;
      let timedOut = false;

      try {
        const url = await showCanvasTab(window, canvasId);
        await waitForCanvasBody(app, url, Math.min(deadline, Date.now() + 500));
        await window.waitForTimeout(Math.min(120, remainingMs(deadline)));
        openErrors = await takeErrors(app, url);

        const detectedForm = await inCanvas(
          app,
          url,
          "document.querySelector('form') !== null",
        ).catch(() => false);
        hasForm = detectedForm === true;

        if (hasForm && remainingMs(deadline) > 150) {
          const marker = `corpus-entry-${i}`;
          const submitted = (await inCanvas(app, url, FILL_AND_SUBMIT_SCRIPT(marker)).catch(
            () => null,
          )) as {
            hasForm: boolean;
            beforeText: string;
            afterText: string;
            beforeLs: string;
            afterLs: string;
          } | null;
          await window.waitForTimeout(Math.min(100, remainingMs(deadline)));
          if (submitted?.hasForm) {
            const settledText = ((await inCanvas(app, url, "document.body?.innerText ?? ''").catch(
              () => submitted.afterText,
            )) ?? "") as string;
            const settledLs = ((await inCanvas(app, url, "JSON.stringify(localStorage)").catch(
              () => submitted.afterLs,
            )) ?? "") as string;
            formChanged = settledText !== submitted.beforeText || settledLs !== submitted.beforeLs;
          } else {
            formChanged = false;
          }
          clickErrors = await takeErrors(app, url);

          // Close tab at once and reopen to check persistence.
          await closeCanvasTab(window, canvasId);
          if (remainingMs(deadline) > 150) {
            const reopened = await window
              .evaluate(async (id) => {
                const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                await bridge.changeLayout("main", {
                  type: "open",
                  item: { kind: "canvas", canvasId: id },
                });
                return true;
              }, canvasId)
              .catch(() => false);
            if (!reopened) await openFromAllByKey(window, `canvas:${canvasId}`);
            const reopenedUrl = await showCanvasTab(window, canvasId);
            await waitForCanvasBody(app, reopenedUrl, Math.min(deadline, Date.now() + 450));
            await window.waitForTimeout(Math.min(100, remainingMs(deadline)));
            const check = (await inCanvas(
              app,
              reopenedUrl,
              `(() => ({ text: document.body?.innerText ?? "", ls: JSON.stringify(localStorage), keys: Object.keys(localStorage).length }))()`,
            ).catch(() => null)) as { text: string; ls: string; keys: number } | null;
            formPersisted = Boolean(
              check &&
                (check.text.includes(marker) ||
                  check.text.includes("42") ||
                  check.ls.includes(marker) ||
                  check.ls.includes("42") ||
                  check.keys > 0),
            );
          } else {
            timedOut = true;
          }
        } else if (remainingMs(deadline) > 100) {
          const clicked = (await inCanvas(app, url, CLICK_BUTTONS_SCRIPT).catch(() => null)) as {
            clicked: number;
            changed: number;
          } | null;
          buttonsClicked = clicked?.clicked ?? 0;
          buttonsChanged = clicked?.changed ?? 0;
          await window.waitForTimeout(Math.min(80, remainingMs(deadline)));
          clickErrors = await takeErrors(app, url);
        } else {
          timedOut = true;
        }
      } finally {
        await closeCanvasTab(window, canvasId);
      }

      const row: CorpusRow = {
        id: canvasId,
        file: entry.file,
        title,
        published,
        openErrors,
        clickErrors,
        hasForm,
        formChanged,
        formPersisted,
        buttonsClicked,
        buttonsChanged,
        elapsedMs: Date.now() - startedAt,
        ...(timedOut ? { timedOut: true } : {}),
      };
      await appendFile(OUT_FILE, `${JSON.stringify(row)}\n`, "utf8");
    }
  } finally {
    for (const a of agents) await a.close().catch(() => {});
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(home);
  }
});
