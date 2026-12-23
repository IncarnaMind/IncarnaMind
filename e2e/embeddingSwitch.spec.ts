import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type Page as Window } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Settings › AI › Document search during a live model switch (#2879): shows rebuild progress
 * ("done of total"), which model still answers searches, and a button to keep the previous model
 * without re-embedding, in English and Simplified Chinese at 1440px and 900px wide.
 */

type Page = typeof globalThis & { incarnamind: CoreBridge };

interface HeldEmbeddingServer {
  baseUrl: string;
  waitForRequests(count: number): Promise<void>;
  release(count?: number): void;
  close(): Promise<void>;
}

async function startHeldEmbeddingServer(): Promise<HeldEmbeddingServer> {
  let held = true;
  let totalRequests = 0;
  const pending: (() => void)[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];

  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i];
      if (waiter && totalRequests >= waiter.count) {
        waiters.splice(i, 1);
        waiter.resolve();
      }
    }
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        input: string | string[];
      };
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      totalRequests++;
      notify();
      const respond = () => {
        const data = inputs.map((_, index) => ({
          object: "embedding",
          index,
          embedding: Array.from({ length: 64 }, (__, d) => (d === index % 64 ? 1 : 0.01)),
        }));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data,
            model: "mock-embed",
            usage: { prompt_tokens: 4, total_tokens: 4 },
          }),
        );
      };
      if (held) pending.push(respond);
      else respond();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    waitForRequests: (count) =>
      totalRequests >= count
        ? Promise.resolve()
        : new Promise((resolve) => waiters.push({ count, resolve })),
    release(count?: number) {
      if (count === undefined) {
        held = false;
        while (pending.length > 0) pending.shift()?.();
        return;
      }
      for (let i = 0; i < count && pending.length > 0; i++) pending.shift()?.();
    },
    close: () =>
      new Promise<void>((resolve) => {
        held = false;
        while (pending.length > 0) pending.shift()?.();
        server.close(() => resolve());
      }),
  };
}

let dataDir: string;
let sources: string;
let server: HeldEmbeddingServer | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});

test.afterEach(async () => {
  if (server) {
    await server.close();
    server = null;
  }
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const captureStill = async (window: Window, name: string) => {
  const dir = process.env.CAPTURE_STILLS_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const row = window.getByTestId("ai-document-search");
  await row.scrollIntoViewIfNeeded();
  await row.screenshot({ path: join(dir, `${name}.png`) });
};

test("Settings › AI shows live rebuild progress and lets the User keep the previous model, in English and Chinese at 1440 and 900 wide", async () => {
  const plants = join(sources, "Plants.txt");
  const markets = join(sources, "Markets.txt");
  await writeFile(plants, "Photosynthesis converts light energy into chemical energy.\n");
  await writeFile(markets, "Central banks raise interest rates to fight inflation.\n");

  server = await startHeldEmbeddingServer();
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await addDocuments(window, [plants, markets]);

  // Turn on the built-in model and wait for both Documents to be searchable by meaning.
  const settings = await openSettings(window, "ai");
  const row = settings.getByTestId("ai-document-search");
  await row.getByTestId("embedding-change").click();
  await window.getByTestId("embedding-confirm").getByTestId("embedding-confirm-switch").click();
  await expect(row.getByTestId("embedding-model")).toHaveValue("built-in");
  await expect
    .poll(() =>
      window.evaluate(async () => {
        const hits = await (globalThis as Page).incarnamind.searchPassages("interest rates", {
          mode: "vector",
        });
        return hits.length;
      }),
    )
    .toBeGreaterThan(0);

  // Capture steady-state "before" stills when requested.
  for (const [language, width] of [
    ["en", 1440],
    ["en", 900],
    ["zh-CN", 1440],
    ["zh-CN", 900],
  ] as const) {
    await setWindowSize(app, window, width, 900);
    await setLanguage(window, language);
    await captureStill(window, `before-${language}-${width}`);
  }
  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);

  // Start switching to the held local server, let 1 of 2 finish, hold the 2nd.
  await window.evaluate(
    (baseUrl) =>
      (globalThis as Page).incarnamind.saveEmbeddingProvider({
        kind: "openai-compatible",
        baseUrl,
        modelId: "mock-embed",
      }),
    server.baseUrl,
  );
  await server.waitForRequests(1);
  server.release(1);
  await server.waitForRequests(2);

  // Documents stay ready and the old built-in model still answers vector search during the rebuild.
  expect(
    await window.evaluate(async () => {
      const docs = await (globalThis as Page).incarnamind.listDocuments();
      return docs.map((d) => d.status);
    }),
  ).toEqual(["ready", "ready"]);
  expect(
    await window.evaluate(async () => {
      const hits = await (globalThis as Page).incarnamind.searchPassages("interest rates", {
        mode: "vector",
        limit: 1,
      });
      return hits[0]?.documentName ?? null;
    }),
  ).toBe("Markets");

  // Check both languages at 1440px and 900px wide: progress, previous model line, revert button, no overflow.
  for (const [language, width] of [
    ["en", 1440],
    ["en", 900],
    ["zh-CN", 1440],
    ["zh-CN", 900],
  ] as const) {
    await setWindowSize(app, window, width, 900);
    await setLanguage(window, language);
    const expected =
      language === "en"
        ? {
            progress: "Reading Documents for search: 1 of 2",
            using: "Still searching with Built-in model until then.",
            revert: "Keep Built-in model",
          }
        : {
            progress: "正在为搜索读取文档：1 / 2 个",
            using: "完成前仍由内置模型负责搜索。",
            revert: "继续使用内置模型",
          };
    await expect(row.getByTestId("embedding-rebuild")).toHaveText(expected.progress);
    await expect(row.getByTestId("embedding-rebuild-using")).toHaveText(expected.using);
    await expect(row.getByTestId("embedding-rebuild-revert")).toHaveText(expected.revert);
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await captureStill(window, `during-${language}-${width}`);
  }

  // Click Keep Built-in model (in Chinese here: 继续使用 内置模型): instant revert, no confirm dialog.
  await row.getByTestId("embedding-rebuild-revert").click();
  await expect(window.getByTestId("embedding-confirm")).toBeHidden();
  await expect(row.getByTestId("embedding-rebuild")).toHaveCount(0);
  await expect(row.getByTestId("embedding-rebuild-using")).toHaveCount(0);
  await expect(row.getByTestId("embedding-rebuild-revert")).toHaveCount(0);
  await expect(row.getByTestId("embedding-model")).toHaveValue("built-in");

  // Built-in search still works immediately after going back.
  expect(
    await window.evaluate(async () => {
      const hits = await (globalThis as Page).incarnamind.searchPassages("photosynthesis", {
        mode: "vector",
        limit: 1,
      });
      return hits[0]?.documentName ?? null;
    }),
  ).toBe("Plants");

  await app.close();
});
