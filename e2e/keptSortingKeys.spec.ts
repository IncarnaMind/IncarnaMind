import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import {
  acceptPlainTextKeys,
  createDataFolder,
  launchApp,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useLocalChatModel as setLocalChatModel,
  setWindowSize,
} from "./app";

/*
 * Keys kept from sorting (#4672): nothing in the interface sorts any more, so a TypeSafe Jev key,
 * a decision model host's own key and Alibaba's workspace saved by an earlier version are said as
 * no longer used in Settings › AI's Accounts and keys, where each can only be removed. One
 * stand-in plays TypeSafe and every other host: a host checks its key as it is saved.
 */

const KEY = "kept-smoke-key";
const QWEN = {
  en: "Qwen (Alibaba Cloud Model Studio)",
  "zh-CN": "通义千问（阿里云百炼）",
} as const;

async function startFakeHost(): Promise<{ server: Server; url: string }> {
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    if (request.headers.authorization !== `Bearer ${KEY}`) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ detail: "Invalid API key." }));
      return;
    }
    const { questions } = JSON.parse(text) as { questions: Record<string, unknown> };
    const answers = Object.fromEntries(
      Object.keys(questions).map((id) => [id, { type: "noul", noul: 0.02 }]),
    );
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ model: "jev-1.14.0", answers, usage: {} }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

let dataDir: string;
let host: Awaited<ReturnType<typeof startFakeHost>>;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  host = await startFakeHost();
});
test.afterEach(async () => {
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  await removeDataFolder(dataDir);
});

/** What the core still keeps: the Jev key, Liquid AI's key and Alibaba's workspace. */
const kept = (window: Page) =>
  window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const hosts = await core.listDecisionHosts();
    return {
      jev: (await core.getJevSettings()).hasApiKey,
      liquid: hosts.find((each) => each.host === "liquid")?.hasKey ?? false,
      workspace: hosts.find((each) => each.host === "alibaba")?.account?.value ?? null,
    };
  });

// protects=a key an earlier version saved for sorting stays listed and can be removed, with a chat model set up or with none, and says nothing uses it; fails_when=a kept key has no row, a row offers to change the key or says it is used, or Remove leaves the key on the computer; no_claim=sorting itself, which the interface no longer offers.
for (const [language, withModel] of [
  ["en", true],
  ["zh-CN", false],
] as const) {
  test(`keys kept from sorting are listed as no longer used, with Remove only, ${withModel ? "beside a chat model" : "with no model set up"} (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, {
      fakeChat: true,
      jev: host.url,
      decisions: host.url,
      // No Ollama answers, whatever runs on this computer: "no model" means none.
      ollama: "http://127.0.0.1:9",
    });
    try {
      await setWindowSize(app, window, 900, 800);
      await acceptPlainTextKeys(window);
      if (withModel) await setLocalChatModel(window);
      await window.evaluate(async (apiKey) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.saveJevSettings({ apiKey });
        await core.setDecisionKey({ host: "liquid", apiKey });
      }, KEY);
      if (withModel) {
        await window.evaluate(async (apiKey) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await core.saveChatProvider({
            kind: "qwen",
            endpoint: "cn",
            apiKey,
            modelId: "qwen3.7-plus",
          });
          await core.setDecisionKey({ host: "alibaba", account: "llm-test" });
        }, KEY);
      }
      // The button that opens Settings is named in English until the language is changed inside it.
      const settings = await openSettings(window, "ai");
      await setLanguage(window, language);
      await expect(settings.getByTestId("model-default-row-sorting")).toHaveCount(0);

      const accounts = settings.getByTestId("your-providers");
      const rowOf = (id: string) =>
        accounts.locator(`[data-testid="sorting-key-row"][data-host="${id}"]`);
      const noLonger = `${translate(language, "ai.uses.key")} · ${translate(language, "ai.uses.noLonger")}`;
      const rows = [
        { id: "jev", name: "TypeSafe Jev", status: noLonger },
        { id: "liquid", name: "Liquid AI", status: noLonger },
        ...(withModel
          ? [
              {
                id: "alibaba",
                name: QWEN[language],
                status: `${noLonger} · ${translate(language, "ai.uses.workspace", { id: "llm-test" })}`,
              },
            ]
          : []),
      ];
      await expect(accounts.getByTestId("sorting-key-row")).toHaveCount(rows.length);
      for (const { id, name, status } of rows) {
        const row = rowOf(id);
        await expect(row).toContainText(name);
        await expect(row.getByTestId("sorting-key-status")).toHaveText(status);
        await expect(row.getByTestId("sorting-key-change")).toHaveCount(0);
        await expect(row.getByTestId("account-state")).toHaveCount(0);
      }

      for (const { id } of rows) {
        await pointAndClick(window, rowOf(id).getByTestId("sorting-key-remove"));
        await expect(rowOf(id)).toHaveCount(0);
      }
      expect(await kept(window)).toEqual({ jev: false, liquid: false, workspace: null });
      // With nothing else kept and no model, Accounts and keys has nothing to list.
      if (!withModel) await expect(accounts).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
