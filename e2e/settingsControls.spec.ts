import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import {
  acceptPlainTextKeys,
  capture,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  interceptOpenExternal,
  launchApp,
  openAddSheet,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "./app";

/*
 * The controls of Settings › AI that keep a key or a server, each pressed as a person would and
 * looked at for what it did (#332), at the width of a small laptop. Nothing leaves the computer: a
 * server of the test's own, and stand-ins for the services' addresses, answer.
 */

const SMALL_LAPTOP = { width: 1024, height: 700 };
const GOOD_KEY = "a-made-up-key-0123456789abcdef";
const VOYAGE_KEY = "pa-a-made-up-voyage-key-0123456789";
const OPENAI_KEY = "sk-proj-a-made-up-key";

let dataDir: string;
let app: ElectronApplication | null = null;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

async function launch(language: "en" | "zh-CN"): Promise<[ElectronApplication, Page]> {
  const launched = await launchApp(dataDir);
  app = launched.app;
  await setWindowSize(launched.app, launched.window, SMALL_LAPTOP.width, SMALL_LAPTOP.height);
  await dismissChatSetup(launched.window);
  await setLanguage(launched.window, language);
  return [launched.app, launched.window];
}

/** A server on this computer that turns text into vectors for whoever sends `GOOD_KEY`. */
async function embeddingServer(): Promise<{ url: string; models: string[]; server: Server }> {
  const models: string[] = [];
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const json = (status: number, body: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (request.headers.authorization !== `Bearer ${GOOD_KEY}`)
        return json(401, { error: { message: "Incorrect API key." } });
      const asked = JSON.parse(Buffer.concat(parts).toString("utf8")) as {
        model: string;
        input: string[];
      };
      models.push(asked.model);
      json(200, {
        object: "list",
        model: asked.model,
        data: asked.input.map((_, index) => ({
          object: "embedding",
          index,
          embedding: [1, 0, 0, 0, 0, 0, 0, 0],
        })),
        usage: { prompt_tokens: 1, total_tokens: 1 },
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    models,
    server,
  };
}

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=a User's own server for Document search is tested with the key and model typed, saved only once its question is answered, and left as it was by Cancel; fails_when=the test sends another key or saves anything, Cancel keeps a change, or the switch happens without asking.
  test(`Document search on a server of one's own: tested, given up, then used (${language})`, async () => {
    const own = await embeddingServer();
    try {
      const [, window] = await launch(language);
      const core = await coreOf(window);
      const search = () =>
        core.evaluate(async (each) => (await each.getEmbeddingSettings()).provider);
      const settings = await openSettings(window, "ai");
      const row = settings.getByTestId("ai-document-search");
      const confirm = window.locator('[data-testid="embedding-confirm"][open]');
      await pointAndClick(window, row.getByTestId("embedding-change"));
      await pointAndClick(window, confirm.getByTestId("embedding-confirm-switch"));
      const picker = row.getByTestId("embedding-model");
      await expect(picker).toHaveValue("built-in");

      const form = row.getByTestId("embedding-form");
      const button = (key: MessageKey) => form.getByRole("button", { name: t(key), exact: true });
      const field = (key: MessageKey) => form.getByLabel(t(key), { exact: true });
      const fillIn = async (key: string) => {
        await picker.selectOption("server");
        await field("embeddingProviders.form.server").selectOption("openai-compatible");
        await field("providers.form.baseUrl").fill(own.url);
        await field("providers.form.apiKeyOptional").fill(key);
        await field("embeddingProviders.form.model").fill("harbour-embed");
      };

      await fillIn("not-the-key-of-this-server");
      await acceptPlainTextKeys(window, form);
      await pointAndClick(window, button("providers.form.test"));
      await expect(form.getByTestId("connection-test")).toContainText(t("providers.test.auth"));
      expect(own.models).toEqual([]);
      await field("providers.form.apiKeyOptional").fill(GOOD_KEY);
      await pointAndClick(window, button("providers.form.test"));
      await expect(form.getByTestId("connection-test")).toHaveText(
        t("embeddingProviders.test.ok", { dimensions: 8 }),
      );
      expect(own.models).toEqual(["harbour-embed"]);
      await capture(window, `search-server-tested-${language}`);

      await pointAndClick(window, button("providers.settings.cancel"));
      await expect(form).toHaveCount(0);
      await expect(picker).toHaveValue("built-in");
      await expect(picker).toBeFocused();
      expect((await search()).kind).toBe("built-in");

      await fillIn(GOOD_KEY);
      await pointAndClick(window, form.getByTestId("embedding-switch"));
      await pointAndClick(window, confirm.getByTestId("embedding-confirm-cancel"));
      await expect(confirm).toHaveCount(0);
      await expect(field("embeddingProviders.form.model")).toHaveValue("harbour-embed");
      expect((await search()).kind).toBe("built-in");
      await pointAndClick(window, form.getByTestId("embedding-switch"));
      await expect(confirm).toContainText("harbour-embed");
      await pointAndClick(window, confirm.getByTestId("embedding-confirm-switch"));
      await expect(form).toHaveCount(0);
      await expect(picker.locator("option:checked")).toContainText("harbour-embed");
      expect(await search()).toMatchObject({
        kind: "openai-compatible",
        baseUrl: own.url,
        modelId: "harbour-embed",
        hasApiKey: true,
      });
    } finally {
      own.server.close();
    }
  });

  // protects=a key for Best results first is tested, given up or used exactly as typed, with the model typed beside it, and only Use this chooses the service; fails_when=a test or Cancel chooses it, a refused key reads as working, or another key or model is saved.
  test(`Best results first on a key of its own: tested, given up, then used (${language})`, async () => {
    const [electron, window] = await launch(language);
    await electron.evaluate((_electron, key) => {
      const original = globalThis.fetch;
      const asked: string[] = [];
      (globalThis as { rerankAsked?: string[] }).rerankAsked = asked;
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.url !== "https://api.voyageai.com/v1/rerank") return original(input, init);
        if (request.headers.get("authorization") !== `Bearer ${key}`)
          return Response.json({ detail: "Provided API key is invalid." }, { status: 401 });
        const { model, documents } = (await request.json()) as {
          model: string;
          documents: string[];
        };
        asked.push(model);
        return Response.json({
          object: "list",
          model,
          data: documents.map((_, index) => ({ index, relevance_score: 1 - index / 10 })),
          usage: { total_tokens: 1 },
        });
      };
    }, VOYAGE_KEY);
    const asked = () =>
      electron.evaluate(() => (globalThis as { rerankAsked?: string[] }).rerankAsked ?? []);
    const core = await coreOf(window);
    const reranks = () => core.evaluate((each) => each.getRerankSettings());

    const settings = await openSettings(window, "ai");
    const row = settings.getByTestId("rerank-settings");
    const picker = row.getByTestId("rerank-choice");
    const form = row.getByTestId("rerank-form");
    const button = (key: MessageKey) => form.getByRole("button", { name: t(key), exact: true });

    await picker.selectOption("set-up:voyage");
    await expect(form.getByTestId("rerank-key")).toBeFocused();
    await expect(form.getByTestId("rerank-sends")).toHaveText(
      t("rerank.settings.sends", { service: "Voyage AI" }),
    );
    await expect(form.getByTestId("rerank-use")).toBeDisabled();
    await form.getByTestId("rerank-key").fill("pa-another-key-0123456789");
    await acceptPlainTextKeys(window, form);
    await pointAndClick(window, button("providers.form.test"));
    await expect(form.getByTestId("connection-test")).toContainText(t("providers.test.auth"));
    await form.getByTestId("rerank-key").fill(VOYAGE_KEY);
    await form.getByLabel(t("rerank.form.model")).fill("rerank-harbour");
    await pointAndClick(window, button("providers.form.test"));
    await expect(form.getByTestId("connection-test")).toHaveText(t("providers.test.ok"));
    expect(await asked()).toEqual(["rerank-harbour"]);
    await capture(window, `rerank-key-tested-${language}`);
    await pointAndClick(window, button("providers.settings.cancel"));
    await expect(form).toHaveCount(0);
    await expect(picker).toHaveValue("built-in");
    expect(await reranks()).toMatchObject({ kind: "built-in", hasApiKey: false });

    await picker.selectOption("set-up:voyage");
    await expect(form.getByTestId("rerank-key")).toHaveValue("");
    await form.getByTestId("rerank-key").fill(VOYAGE_KEY);
    await form.getByLabel(t("rerank.form.model")).fill("rerank-harbour");
    await pointAndClick(window, form.getByTestId("rerank-use"));
    await expect(form).toHaveCount(0);
    await expect(row.getByTestId("rerank-sent-to")).toHaveText(
      t("rerank.settings.sentTo", { service: "Voyage AI" }),
    );
    expect(await reranks()).toMatchObject({
      kind: "voyage",
      modelId: "rerank-harbour",
      hasApiKey: true,
    });
  });

  // protects=adding a key shows where to get one, opens that page and the price's in the browser, and the region chosen is the one saved; fails_when=a link opens nothing or another page, or the region pressed isn't used.
  test(`adding a key: where to get one, its price, its region, then what it lists (${language})`, async () => {
    const [electron, window] = await launch(language);
    await interceptOpenExternal(electron);
    await electron.evaluate(() => {
      const original = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.url !== "https://api.openai.com/v1/models") return original(input, init);
        return Response.json({
          object: "list",
          data: ["gpt-6-luna", "gpt-harbour-preview"].map((id) => ({
            id,
            object: "model",
            created: 1_790_000_000,
            owned_by: "openai",
          })),
        });
      };
    });
    const opens = async (press: () => Promise<void>, url: RegExp) => {
      const before = (await urlsOpened(electron)).length;
      await press();
      await expect.poll(async () => (await urlsOpened(electron)).slice(before)).toHaveLength(1);
      expect((await urlsOpened(electron)).at(-1)).toMatch(url);
    };
    const settings = await openSettings(window, "ai");
    await acceptPlainTextKeys(window);
    const form = settings.getByTestId("provider-add");
    // With no account yet, the job's own picker leads to the keys to add.
    const addAccount = async (catalogId: string) => {
      await settings.getByTestId("meetings-route").selectOption({ label: t("ai.accounts.add") });
      await pointAndClick(
        window,
        settings.getByTestId("ai-add-sheet").locator(`[data-catalog-id="${catalogId}"]`),
      );
      await expect(form).toHaveAttribute("data-catalog-id", catalogId);
    };

    await addAccount("openai");
    const help = form.getByTestId("provider-key-help");
    await expect(form.getByTestId("provider-key-link")).toBeHidden();
    await pointAndClick(window, form.getByTestId("provider-key-help-toggle"));
    await expect(help.getByRole("listitem").first()).toBeVisible();
    await capture(window, `where-to-find-a-key-${language}`);
    await opens(
      () => pointAndClick(window, form.getByTestId("provider-key-link")),
      /^https:\/\/platform\.openai\.com\//,
    );
    await opens(
      () => pointAndClick(window, form.getByTestId("provider-key-line").getByRole("link")),
      /^https:\/\/developers\.openai\.com\/api\/docs\/pricing/,
    );
    await opens(
      () => pointAndClick(window, form.getByTestId("provider-data-use").getByRole("link")),
      /^https:\/\/developers\.openai\.com\/api\/docs\/guides\/your-data/,
    );
    await pointAndClick(window, form.getByTestId("provider-key-help-toggle"));
    await expect(form.getByTestId("provider-key-link")).toBeHidden();
    await pointAndClick(window, settings.getByTestId("models-back"));

    await addAccount("qwen");
    const regions = form.getByTestId("provider-region");
    const chosen = () => regions.getByRole("radio", { checked: true }).getAttribute("value");
    const first = await chosen();
    const other = regions.locator(`label:has(input:not(:checked))`).first();
    const wanted = await other.locator("input").getAttribute("value");
    await pointAndClick(window, other);
    await expect.poll(chosen).toBe(wanted);
    expect(wanted).not.toBe(first);
    await pointAndClick(window, settings.getByTestId("models-back"));

    await (await coreOf(window)).evaluate(
      (core, apiKey) => core.saveChatProvider({ kind: "openai", apiKey, modelId: "gpt-6-luna" }),
      OPENAI_KEY,
    );
    await expect(settings.getByTestId("ai-limits")).toBeVisible();
    const sheet = await openAddSheet(settings);
    await pointAndClick(window, sheet.locator('[data-catalog-id="openai"]'));
    const page = settings.getByTestId("provider-page");
    await opens(
      () => pointAndClick(window, page.getByTestId("provider-page-get-key")),
      /^https:\/\/platform\.openai\.com\//,
    );
    const otherModels = page.getByTestId("other-models-settings");
    await expect(otherModels.getByTestId("other-model")).toHaveCount(0);
    await pointAndClick(window, otherModels.getByTestId("other-models-toggle"));
    await expect(otherModels.locator('[data-model="gpt-harbour-preview"]')).toBeVisible();
    await capture(window, `other-models-${language}`);
    await pointAndClick(window, otherModels.getByTestId("other-models-toggle"));
    await expect(otherModels.getByTestId("other-model")).toHaveCount(0);
  });
}
