import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openDatabase } from "../src/core/storage";
import { translate } from "../src/shared/i18n";
import { createFakeOpenAI } from "../tests/helpers/fakeOpenAI";
import {
  acceptPlainTextKeys,
  closeSettings,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  ollamaListing,
  openAddSheet,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  signInWithChatGpt,
} from "./app";

/*
 * Settings › AI (#2835): every AI job, account and key on one page. What each job uses, one picker
 * per job; Accounts and keys, one row per company or plan, saying what it does today and whether it
 * works; and Limits. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const SONIOX_KEY = "soniox-test-key-0123456789";

/** An OpenAI-compatible server on this computer that lists `models`. */
async function modelServer(models: string[]): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, server };
}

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

async function launch(options: Parameters<typeof launchApp>[1] = {}, width = 1440) {
  const launched = await launchApp(dataDir, options);
  app = launched.app;
  await setWindowSize(launched.app, launched.window, width, 900);
  await dismissChatSetup(launched.window);
  await acceptPlainTextKeys(launched.window);
  return launched.window;
}

/** An OpenAI key for Answers and an Anthropic key nothing uses, both made up: nothing is sent. */
async function twoKeys(window: Page) {
  return window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const openai = await bridge.saveChatProvider({
      kind: "openai",
      apiKey: "sk-proj-a-made-up-key",
      modelId: "gpt-6-luna",
    });
    const anthropic = await bridge.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-api03-a-made-up-key",
      modelId: "claude-haiku-5-5",
      keepDefault: true,
    });
    return { openai: openai.id, anthropic: anthropic.id };
  });
}

const route = (window: Page) =>
  window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.getSettings()).device.transcriptionRoute;
  });

/** A provider's row, by the name it shows: another row's line may name it too. */
const row = (settings: Locator, name: string) =>
  settings.locator(`[data-testid="provider-row"]:has(span[title="${name}"])`);

const TITLES = {
  en: ["Your AI", "What each job uses", "Accounts and keys", "Limits"],
  "zh-CN": ["你的 AI", "各项任务用什么", "账户和密钥", "限制"],
} as const;

const JOBS = {
  en: [
    "Checks, edits and meetings",
    "Checking sentences",
    "Check what your own AI writes",
    "Meeting transcription",
    "Document search",
  ],
  "zh-CN": [
    "核对、编辑和会议",
    "核对句子",
    "自动核对你自己的 AI 写入的内容",
    "会议转写",
    "文档搜索",
  ],
} as const;

// protects=each section of the page, in both languages and at a narrow and a wide window, holds its rows inside the page with each row's words clear of its controls; fails_when=a section or job is missing, a row's line runs under its state or buttons, or the page scrolls sideways; no_claim=pixel sizes.
for (const width of [1440, 900] as const) {
  for (const language of ["en", "zh-CN"] as const) {
    test(`its three sections, each job once, at ${width} px in ${language}`, async () => {
      const window = await launch({}, width);
      await twoKeys(window);
      await window.evaluate(async (apiKey) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.setTranscriptionKey({ route: "soniox", apiKey });
      }, SONIOX_KEY);
      const settings = await openSettings(window, "ai");
      await setLanguage(window, language);
      const page = settings.getByTestId("settings-page-ai");
      await expect(settings.getByTestId("settings-page-title")).toHaveText("AI");
      await expect(page.getByRole("heading", { level: 4 })).toHaveText([...TITLES[language]]);

      // What each job uses: one row per job, each with one picker, and no other job row anywhere.
      const jobs = page.getByTestId("ai-jobs");
      for (const label of JOBS[language]) {
        await expect(jobs.getByText(label, { exact: true })).toHaveCount(1);
      }
      await expect(page.getByTestId("meetings-route")).toHaveCount(1);
      await expect(page.getByTestId("model-default-chatModel")).toHaveCount(1);

      // Each account's words end before its state, which stays inside the row; no sideways scroll.
      for (const each of await page.getByTestId("provider-row").all()) {
        const words = await each.getByTestId("provider-row-status").boundingBox();
        const state = await each.getByTestId("account-state").boundingBox();
        const box = await each.boundingBox();
        expect(words && state && words.x + words.width <= state.x + 1).toBe(true);
        expect(box && state && state.x + state.width <= box.x + box.width).toBe(true);
      }
      const keyRow = page.getByTestId("transcription-key-row");
      const words = await keyRow.getByTestId("transcription-key-status").boundingBox();
      const change = await keyRow.getByTestId("transcription-key-change").boundingBox();
      expect(words && change && words.x + words.width <= change.x).toBe(true);
      expect(await page.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      await shot(window, `after-ai-${language}-${width}`);
      await page.getByTestId("ai-limits").scrollIntoViewIfNeeded();
      await shot(window, `after-ai-${language}-${width}-limits`);
    });
  }
}

/** Every picker that chooses a job's model or service, by the job it chooses for. */
const JOB_PICKERS = {
  answers: "model-default-chatModel",
  checks: "check-decision-switch",
  checkWrites: "check-writes-switch",
  transcription: "meetings-route",
  search: "embedding-model",
  rerank: "rerank-choice",
} as const;

// protects=each job is chosen in one place: Settings › AI has each job's picker once, and no other Settings page has any; fails_when=a page keeps or gains a second place to choose a job; no_claim=what the pickers offer.
test("each job is chosen in exactly one place in Settings", async () => {
  const window = await launch();
  await twoKeys(window);
  const settings = await openSettings(window, "ai");
  await pointAndClick(window, settings.getByTestId("embedding-change"));
  await window.getByTestId("embedding-confirm").getByTestId("embedding-confirm-switch").click();
  await expect(settings.getByTestId("embedding-model")).toHaveValue("built-in");
  // Pages already shown stay in the dialog, hidden: each page's pickers are counted inside it.
  const ai = settings.getByTestId("settings-page-ai");
  for (const picker of Object.values(JOB_PICKERS)) {
    await expect(ai.getByTestId(picker), picker).toHaveCount(1);
  }
  const pages = await settings
    .getByTestId("settings-nav")
    .locator('[data-testid^="settings-nav-"]')
    .evaluateAll((each) => each.map((nav) => nav.getAttribute("data-testid")?.slice(13) ?? ""));
  expect(pages).toContain("meetings");
  for (const page of pages.filter((each) => each !== "ai")) {
    await settings.getByTestId(`settings-nav-${page}`).click();
    await expect(settings).toHaveAttribute("data-page", page);
    const shown = settings.getByTestId(`settings-page-${page}`);
    await expect(shown).toBeVisible();
    for (const picker of Object.values(JOB_PICKERS)) {
      await expect(shown.getByTestId(picker), `${picker} on ${page}`).toHaveCount(0);
    }
  }
});

// protects=each job's picker saves the User's choice for that job alone, and it is still chosen when Settings opens again; fails_when=a choice isn't kept, lands in another job, or Document search changes without asking first; no_claim=which models a provider lists.
test("each job's picker chooses, and keeps it", async () => {
  const window = await launch();
  const ids = await twoKeys(window);
  const local = await modelServer(["local-a", "local-b"]);
  try {
    const server = await window.evaluate(async (baseUrl) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (
        await bridge.saveChatProvider({
          kind: "openai-compatible",
          baseUrl,
          modelId: "local-a",
          keepDefault: true,
        })
      ).id;
    }, local.url);
    const settings = await openSettings(window, "ai");
    const jobs = settings.getByTestId("ai-jobs");
    const choose = async (picker: Locator, value: string) => {
      await picker.selectOption(value);
      await expect(picker).toHaveValue(value);
    };

    // Answers, grouped by who pays: the User's keys, then this computer.
    const answers = jobs.getByTestId("model-default-chatModel");
    await expect(answers.locator("optgroup")).toHaveText([/GPT-6 Luna/, /local-a/]);
    await expect(answers.locator("optgroup").first()).toHaveAttribute(
      "label",
      "Your keys · billed to the key",
    );
    await choose(answers, `${server}\nlocal-b`);

    await choose(jobs.getByTestId("meetings-route"), "openai");

    // Document search asks before it reads every Document again.
    await pointAndClick(window, jobs.getByTestId("embedding-change"));
    const confirm = window.getByTestId("embedding-confirm");
    await expect(confirm).toBeVisible();
    await confirm.getByTestId("embedding-confirm-switch").click();
    const search = jobs.getByTestId("embedding-model");
    await expect(search).toHaveValue("built-in");
    await search.selectOption("openai");
    await expect(confirm.getByTestId("embedding-confirm-cloud")).toContainText("OpenAI");
    await confirm.getByTestId("embedding-confirm-switch").click();
    await expect(search).toHaveValue("openai");

    await closeSettings(window);
    const kept = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const settings = await bridge.getSettings();
      return {
        answers: settings.user.chatModel,
        route: settings.device.transcriptionRoute,
        search: (await bridge.getEmbeddingSettings()).provider,
      };
    });
    expect(kept).toMatchObject({
      answers: { providerId: server, modelId: "local-b" },
      route: "openai",
      search: { kind: "openai", hasApiKey: true },
    });

    const again = (await openSettings(window, "ai")).getByTestId("ai-jobs");
    await expect(again.getByTestId("model-default-chatModel")).toHaveValue(`${server}\nlocal-b`);
    await expect(again.getByTestId("meetings-route")).toHaveValue("openai");
    await expect(again.getByTestId("embedding-model")).toHaveValue("openai");

    // One row for OpenAI says what its one key does now: it transcribes and searches too.
    const openai = row(window.getByTestId("settings"), "OpenAI").getByTestId("provider-row-status");
    await expect(openai).toHaveText(/^Your key · Used for /);
    await expect(openai).toContainText("meeting transcription");
    await expect(openai).toContainText("Document search");
    await expect(window.getByTestId("search-key-row")).toHaveCount(0);
    expect(ids.anthropic).not.toBe(server);
  } finally {
    local.server.close();
  }
});

// protects=a key row says what it is used for today and whether it works, and one nothing uses says "not used yet" and what it can do, in both languages; fails_when=a row claims a use it doesn't have, or says nothing of its state; no_claim=the order of the rows.
test("a key's row says its use and its state, and “not used yet”", async () => {
  const window = await launch();
  await twoKeys(window);
  const settings = await openSettings(window, "ai");
  const openai = row(settings, "OpenAI");
  const anthropic = row(settings, "Anthropic");
  await expect(openai.getByTestId("provider-row-status")).toHaveText(
    /^Your key · Used for checks, edits and meetings/,
  );
  await expect(openai.getByTestId("account-state")).toHaveText("Key works");
  await expect(anthropic.getByTestId("provider-row-status")).toHaveText(
    "Your key · Not used yet · can check, edit and help in calls",
  );
  await expect(anthropic.getByTestId("account-state")).toHaveText("Key works");
  await expect(settings.getByTestId("built-in-row-status")).toContainText(
    "On this computer · Used for meeting transcription",
  );
  await setLanguage(window, "zh-CN");
  await expect(anthropic.getByTestId("provider-row-status")).toHaveText(
    "你的密钥 · 尚未使用 · 可用于核对、编辑和辅助通话",
  );
  await expect(openai.getByTestId("account-state")).toHaveText("密钥可用");
});

// protects=with "Keep everything on this computer" on, no picker offers a cloud model and each cloud account says it is paused; turned off, they come back; fails_when=a cloud model can be chosen in Local mode, or a cloud row reads as working; no_claim=what Local mode stops elsewhere.
test("Local mode: the pickers offer only what runs here, and cloud rows are paused", async () => {
  const window = await launch();
  const ids = await twoKeys(window);
  await window.evaluate(async (anthropicId) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({ kind: "ollama", modelId: "fake-model", keepDefault: true });
    await bridge.setChatModelInMenu({
      providerId: anthropicId,
      modelId: "claude-haiku-5-5",
      inMenu: true,
    });
  }, ids.anthropic);
  const settings = await openSettings(window, "ai");
  const jobs = settings.getByTestId("ai-jobs");
  const mainModel = jobs.getByTestId("model-default-chatModel");
  // OpenAI is the current model (stays shown); Anthropic is an unchosen cloud option and hides in Local mode.
  const cloud = mainModel.locator(`option[value^="${ids.anthropic}"]`);
  await expect(cloud).toHaveCount(1);

  await pointAndClick(window, settings.getByTestId("local-only"));
  await expect(cloud).toHaveCount(0);
  await expect(jobs.getByTestId("meetings-route").locator("option")).toHaveText([
    "On this computer",
  ]);
  await expect(row(settings, "OpenAI").getByTestId("account-state")).toHaveText("Paused");
  await expect(row(settings, "Anthropic").getByTestId("account-state")).toHaveText("Paused");
  await shot(window, "after-ai-local-mode-en-1440");

  await pointAndClick(window, settings.getByTestId("local-only"));
  await expect(cloud).toHaveCount(1);
  await expect(row(settings, "OpenAI").getByTestId("account-state")).toHaveText("Key works");
});

for (const language of ["en", "zh-CN"] as const) {
  // protects=the add sheet's directory opens a service's own page, where a key the service refuses is said in plain words and nothing is kept, and the key it takes is kept, chosen for its job and listed as one row; fails_when=a refused key is kept or chosen, the error is the service's code, or the key shows in no row; no_claim=the service's own wording.
  test(`the add sheet adds a key, and says a refused one in plain words (${language})`, async () => {
    const window = await launch();
    // Accounts and keys, with its Add a key…, shows once a model is set up (#3767).
    await connectLocalChatModel(window);
    const settings = await openSettings(window, "ai");
    await setLanguage(window, language);
    const sheet = await openAddSheet(settings);
    await expect(sheet.getByTestId("provider-directory-search")).toBeFocused();
    await window.keyboard.type("soniox");
    const entries = sheet.getByTestId("provider-directory-entry");
    await expect(entries).toHaveCount(1);
    await expect(entries.getByTestId("provider-directory-job")).toHaveText([
      language === "en" ? "Transcription" : "转写",
    ]);
    await shot(window, `after-ai-add-sheet-${language}-1440`);
    await pointAndClick(window, entries);
    await expect(sheet).toBeHidden();

    const page = settings.getByTestId("ai-entry-page");
    await expect(page.getByTestId("provider-page-title")).toHaveText("Soniox");
    const form = page.getByTestId("transcription-key-form-soniox");
    const input = form.getByTestId("transcription-key-input");
    await expect(input).toBeFocused();
    await input.fill("soniox-wrong-key");
    await pointAndClick(window, form.getByTestId("transcription-key-save"));
    await expect(form.getByTestId("transcription-key-problem")).toHaveText(
      language === "en"
        ? "Soniox didn’t accept this key. Copy it again and paste it here."
        : "Soniox 不接受这个密钥。请重新复制后粘贴到这里。",
    );
    expect(await route(window)).not.toBe("soniox");

    await input.fill(SONIOX_KEY);
    await pointAndClick(window, form.getByTestId("transcription-key-save"));
    await expect(page).toBeHidden();
    const key = settings.locator('[data-testid="transcription-key-row"][data-host="soniox"]');
    await expect(key.getByTestId("transcription-key-status")).toHaveText(
      language === "en" ? "Your key · Used for meeting transcription" : "你的密钥 · 用于会议转写",
    );
    await expect(key.getByTestId("account-state")).toHaveText(
      language === "en" ? "Key works" : "密钥可用",
    );
    await expect(settings.getByTestId("meetings-route")).toHaveValue("soniox");
  });
}

// protects=a new User with nothing set up meets Your AI first, no row to set up a model (#3767), only the jobs that run without one, no Accounts and keys, and the limits, with no dead end (#3645); fails_when=a row to set up a model shows, a picker offers a choice that does nothing, a job that needs a model is listed, or a section is missing; no_claim=first run.
test("with no model at all, there is no row to set one up, only the jobs that run without one are listed, and there is no Accounts and keys", async () => {
  // No Ollama answers, whatever runs on this computer.
  const window = await launch({ ollama: "http://127.0.0.1:9" });
  const settings = await openSettings(window, "ai");
  await expect(settings.getByTestId("ai-use-model")).toHaveCount(0);
  const jobs = settings.getByTestId("ai-jobs");
  await expect(jobs.getByTestId("model-default-chatModel")).toHaveCount(0);
  await expect(jobs.getByTestId("models-sorting")).toHaveCount(0);
  await expect(settings.getByTestId("your-providers")).toHaveCount(0);
  await expect(settings.getByTestId("ai-limits-privacy")).toContainText("No service allowed yet");
  await shot(window, "after-ai-empty-en-1440");

  // Whether what the User's own AI writes is checked is chosen here, and kept.
  const checksWrites = () =>
    window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getSettings()).user.checkAssistantWrites;
    });
  const writes = jobs.getByTestId("check-writes-switch");
  await expect(writes).not.toBeChecked();
  await pointAndClick(window, writes);
  await expect(writes).toBeChecked();
  await expect.poll(checksWrites).toBe(true);
  await pointAndClick(window, writes);
  await expect(writes).not.toBeChecked();
  await expect.poll(checksWrites).toBe(false);

  await pointAndClick(window, settings.getByTestId("ai-limits-privacy-link"));
  await expect(settings).toHaveAttribute("data-page", "privacy");
  await expect(settings.getByTestId("consent-settings")).toBeVisible();
});

// protects=where a plan and a key both serve the Answers model, the row not used says which one is; fails_when=both rows read as used, or neither says which; no_claim=the plan's own sign-in, tested in settings.spec.ts.
test("a plan and a key for the same model: the key's row says the plan is the one used", async () => {
  const openai = await createFakeOpenAI();
  try {
    const window = await launch({ chatGpt: openai.endpoints.issuer });
    // No plan is added in IncarnaMind (#3767): the profile has one saved through the bridge.
    await signInWithChatGpt(app as ElectronApplication, window, openai);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.saveChatProvider({
        kind: "openai",
        apiKey: "sk-proj-a-made-up-key",
        modelId: "gpt-6.1-sol",
        keepDefault: true,
      });
    });
    const settings = await openSettings(window, "ai");
    await expect(row(settings, "ChatGPT plan").getByTestId("provider-row-status")).toHaveText(
      /^Used for checks, edits and meetings/,
    );
    await expect(row(settings, "ChatGPT plan").getByTestId("account-state")).toHaveText(
      "Signed in",
    );
    await expect(row(settings, "OpenAI").getByTestId("provider-row-status")).toContainText(
      "GPT-6.1 Sol goes through your ChatGPT plan",
    );
    await shot(window, "after-ai-plan-and-key-en-1440");
  } finally {
    await openai.close();
  }
});

// protects=an Ollama on this computer reads "Running" while it answers and "Not running" once it stops, where the User sees it; fails_when=a stopped runtime reads as working, or the row goes; no_claim=how Ollama is started.
test("a local runtime says “Running”, and “Not running” once it stops", async () => {
  const ollama = await ollamaListing(["llama4"]);
  try {
    const window = await launch({ ollamaApp: "installed" });
    await window.evaluate(async (baseUrl) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.saveChatProvider({ kind: "ollama", baseUrl, modelId: "llama4" });
    }, ollama.url);
    let settings = await openSettings(window, "ai");
    await expect(row(settings, "Ollama").getByTestId("account-state")).toHaveText("Running");
    await expect(row(settings, "Ollama").getByTestId("provider-row-status")).toHaveText(
      /^On this computer · Used for checks, edits and meetings/,
    );
    await closeSettings(window);

    await new Promise<void>((done) => ollama.server.close(() => done()));
    settings = await openSettings(window, "ai");
    await expect(row(settings, "Ollama").getByTestId("account-state")).toHaveText("Not running");
    await expect(row(settings, "Ollama").getByTestId("provider-row-status")).toHaveText(
      /^On this computer · Used for checks, edits and meetings/,
    );
  } finally {
    ollama.server.close();
  }
});

// protects=Add a key… opens the sheet, which lists only keys for transcription and reranking (#3767), and Esc closes it with nothing changed; fails_when=it opens a page instead, it lists a chat model or a plan, or Esc closes Settings too; no_claim=the directory's groups, tested above.
test("Esc closes the add sheet and leaves Settings open", async () => {
  const window = await launch();
  // A model set up, so Accounts and keys holds the button the focus goes back to.
  await connectLocalChatModel(window);
  const settings = await openSettings(window, "ai");
  await settings.getByTestId("models-add-provider").click();
  const sheet = settings.getByTestId("ai-add-sheet");
  await expect(sheet).toBeVisible();
  const entries = sheet.getByTestId("provider-directory-entry");
  await expect(entries.first()).toBeVisible();
  for (const entry of await entries.evaluateAll((each) =>
    each.map((element) => element.getAttribute("data-entry") ?? ""),
  )) {
    expect(entry, entry).toMatch(/^(transcription|rerank|provider):/);
  }
  await expect(
    entries.getByTestId("provider-directory-job").filter({ hasText: "Answers" }),
  ).toHaveCount(0);
  await window.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(settings).toBeVisible();
  await expect(settings.getByTestId("models-add-provider")).toBeFocused();

  await window.keyboard.press("Enter");
  await expect(sheet).toBeVisible();
  await pointAndClick(window, sheet.getByTestId("ai-add-sheet-cancel"));
  await expect(sheet).toBeHidden();
  await expect(settings.getByTestId("provider-add")).toHaveCount(0);
  await expect(settings.getByTestId("models-add-provider")).toBeFocused();
});

// protects=choosing Cohere for Best results first on the User's Cohere account shows what each search sends, and to whom, before anything is chosen or allowed, and the row says where it sends once chosen; fails_when=the choice is saved or allowed with no line on screen, or the row reads as on this computer; no_claim=the order Cohere gives.
test("Best results first on a Cohere account says what goes before Use this, then where it sends", async () => {
  const window = await launch();
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "cohere",
      apiKey: "cohere-a-made-up-key",
      modelId: "command-a-03-2025",
    });
  });
  const rerankKind = () =>
    window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getRerankSettings()).kind;
    });
  const settings = await openSettings(window, "ai");
  const row = settings.getByTestId("rerank-settings");
  const picker = row.getByTestId("rerank-choice");

  await picker.selectOption("cohere");
  const confirm = row.getByTestId("rerank-confirm");
  await expect(confirm.getByTestId("rerank-confirm-sends")).toHaveText(
    "Each search and the passages it found, each with its Document’s name, are sent to Cohere.",
  );
  expect(await rerankKind()).toBe("built-in");
  await confirm.getByTestId("rerank-confirm-cancel").click();
  await expect(confirm).toHaveCount(0);
  await expect(picker).toHaveValue("built-in");
  expect(await rerankKind()).toBe("built-in");

  await picker.selectOption("cohere");
  await row.getByTestId("rerank-confirm-use").click();
  await expect.poll(rerankKind).toBe("cohere");
  await expect(row.getByTestId("rerank-sent-to")).toHaveText("Sent to Cohere");
  await setLanguage(window, "zh-CN");
  await expect(row.getByTestId("rerank-sent-to")).toHaveText("发送到 Cohere");
});

// protects=a key typed for Document search before keys were one per company, which differs from the account's, is named under the company's row until the User gives it up for the account's key; fails_when=the older key is used with nothing saying so, or the button leaves it in use; no_claim=which key the company row shows.
test("an older Document search key is named under its company's row, and the account's key replaces it", async () => {
  const window = await launch();
  await twoKeys(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveEmbeddingProvider({
      kind: "openai",
      apiKey: "sk-proj-an-older-search-key",
      modelId: "text-embedding-3-small",
    });
  });
  const settings = await openSettings(window, "ai");
  const older = settings.getByTestId("older-key-row");
  await expect(older).toHaveAttribute("data-job", "embeddings");
  await expect(older.getByTestId("older-key-line")).toHaveText("Document search uses an older key");
  await setLanguage(window, "zh-CN");
  await expect(older.getByTestId("older-key-line")).toHaveText("文档搜索使用之前的密钥");
  await expect(older.getByTestId("older-key-use-account")).toHaveText("改用这个账户的密钥");
  await setLanguage(window, "en");
  await older.getByTestId("older-key-use-account").click();
  await expect(older).toHaveCount(0);
  const left = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return bridge.getOlderKeys();
  });
  expect(left).toEqual([]);
});

// protects=a profile from an earlier alpha storing quickTasksModel, imageModel, webSearch on and a web-search permission opens Settings › AI and Privacy with no error, and still lets the User take the web-search permission back (#4891); fails_when=either page errors, a removed job row appears, or the earlier web-search permission can't be revoked
test("earlier alpha settings and web-search permission open Settings › AI and Privacy cleanly (#4891)", async () => {
  const first = await launch();
  const ids = await twoKeys(first);
  const serviceId = await first.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const provider = (await bridge.listChatProviders()).find((each) => each.id === id);
    return provider?.service?.id ?? null;
  }, ids.openai);
  expect(serviceId).toBeTruthy();
  await app?.close();
  app = null;

  const db = openDatabase(join(dataDir, "incarnamind.db"));
  const at = new Date().toISOString();
  const legacyChoice = JSON.stringify({ providerId: ids.openai, modelId: "gpt-6-luna" });
  db.run(
    "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [randomUUID(), "quickTasksModel", legacyChoice, at, at],
  );
  db.run(
    "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [randomUUID(), "imageModel", legacyChoice, at, at],
  );
  db.run(
    "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [randomUUID(), "webSearch", "true", at, at],
  );
  db.run(
    `INSERT INTO data_flow_consents
       (id, flow, service_id, service_name, decision, data_kinds, chosen, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomUUID(),
      "web-search",
      serviceId as string,
      "OpenAI",
      "accepted",
      JSON.stringify(["web-searches"]),
      0,
      at,
      at,
    ],
  );
  db.close();

  const window = await launch();
  const settings = await openSettings(window, "ai");
  await expect(settings.getByTestId("model-default-chatModel")).toBeVisible();
  await expect(settings.getByTestId("model-default-quickTasksModel")).toHaveCount(0);
  await expect(settings.getByTestId("model-default-imageModel")).toHaveCount(0);
  await expect(settings.getByTestId("web-search-switch")).toHaveCount(0);
  await expect(window.getByTestId("error-banner")).toHaveCount(0);

  await settings.getByTestId("settings-nav-privacy").click();
  const privacy = settings.getByTestId("privacy-settings");
  await expect(privacy).toBeVisible();
  const openaiService = privacy.locator(
    `[data-testid="data-service"][data-service-id="${serviceId}"]`,
  );
  await expect(openaiService).toBeVisible();
  await openaiService.getByTestId("data-service-decision-details").click();
  const webFlow = openaiService.getByTestId("data-flow").filter({ hasText: "Web search" });
  await expect(webFlow).toHaveCount(1);
  await webFlow.getByTestId("data-flow-revoke").click();
  await expect(webFlow).toHaveCount(0);
  await expect(window.getByTestId("error-banner")).toHaveCount(0);
});

// protects=a key from another region is refused with the region named, goes to the other region only by the press that names it, and is refused there the same way, in English and Chinese; fails_when=the key is sent to a second host unasked, or the press doesn't choose the region it names; no_claim=the hosts themselves, which the scripted service stands in for.
test("a key refused in one region is sent to the other by the button that names it", async () => {
  const window = await launch({ fakeChat: true }, 1024);
  const settings = await openSettings(window, "ai");
  for (const language of ["zh-CN", "en"] as const) {
    await setLanguage(window, language);
    await settings.getByTestId("meetings-route").selectOption({
      label: translate(language, "ai.accounts.add"),
    });
    await pointAndClick(
      window,
      settings.getByTestId("ai-add-sheet").locator('[data-catalog-id="qwen"]'),
    );
    const form = settings.getByTestId("provider-add");
    const region = form.getByTestId("provider-region").getByRole("radio", { checked: true });
    const first = await region.getAttribute("value");
    await form.locator('input[type="password"]').fill("sk-refused-0123456789abcdef");
    await pointAndClick(window, form.getByTestId("provider-use-key"));
    const problem = form.getByTestId("connection-test");
    const send = form.getByTestId("provider-send-other-region");
    await expect(send).toBeVisible();
    const said = await problem.innerText();
    await expect(region).toHaveAttribute("value", first ?? "");
    await shot(window, `refused-region-${language}-1024`);
    await pointAndClick(window, send);
    await expect(region).not.toHaveAttribute("value", first ?? "");
    await expect(problem).toBeVisible();
    await expect(problem).not.toHaveText(said);
    await pointAndClick(window, settings.getByTestId("models-back"));
    await expect(form).toHaveCount(0);
  }
  await expect(settings.getByTestId("your-providers")).toHaveCount(0);
});

// protects=with no model in IncarnaMind, a key kept for Document search is listed, says it was refused, and Try again and Change key both use what the User chose; fails_when=the key has no row to change it from, Cancel changes it, or the new key isn't the one sent
test("a key kept for Document search alone is refused, tried again and changed with no model set up", async () => {
  const window = await launch({ ollama: "http://127.0.0.1:9" }, 1024);
  const launched = app as ElectronApplication;
  await launched.evaluate(() => {
    const original = globalThis.fetch;
    const keys: string[] = [];
    (globalThis as { searchKeys?: string[] }).searchKeys = keys;
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== "https://api.openai.com/v1/embeddings") return original(input, init);
      const key = request.headers.get("authorization") ?? "";
      keys.push(key);
      if (!key.endsWith("new-key"))
        return Response.json(
          { error: { message: "Incorrect API key provided.", code: "invalid_api_key" } },
          { status: 401 },
        );
      const { input: texts } = (await request.json()) as { input: string[] };
      return Response.json({
        object: "list",
        model: "text-embedding-3-small",
        data: texts.map((_, index) => ({
          object: "embedding",
          index,
          embedding: Array.from({ length: 1536 }, (_each, at) => (at === index % 1536 ? 1 : 0)),
        })),
        usage: { prompt_tokens: 1, total_tokens: 1 },
      });
    };
  });
  const keysSent = () =>
    launched.evaluate(() => (globalThis as { searchKeys?: string[] }).searchKeys ?? []);
  const note = join(dataDir, "Tides.md");
  await writeFile(note, "# Tides\n\nSpring tides come at new moon.\n");
  await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveEmbeddingProvider({
      kind: "openai",
      apiKey: "sk-proj-old-key",
      modelId: "text-embedding-3-small",
    });
    await bridge.addDocuments([path]);
  }, note);

  const settings = await openSettings(window, "ai");
  const key = settings.getByTestId("search-key-row");
  await expect(key.getByTestId("account-state")).toHaveText("Key refused", { timeout: 30_000 });
  const search = settings.getByTestId("ai-document-search");
  const again = search.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible();
  await shot(window, "search-key-refused-en-1024");
  const before = (await keysSent()).length;
  await pointAndClick(window, again);
  await expect.poll(async () => (await keysSent()).length).toBeGreaterThan(before);

  await pointAndClick(window, key.getByTestId("search-key-change"));
  const form = key.getByTestId("search-key-form");
  await form.locator("input").fill("sk-proj-not-this-one");
  await pointAndClick(window, form.getByRole("button", { name: "Cancel" }));
  await expect(form).toHaveCount(0);
  await pointAndClick(window, key.getByTestId("search-key-change"));
  await expect(form.locator("input")).toBeFocused();
  await expect(form.locator("input")).toHaveValue("");
  await window.keyboard.type("sk-proj-new-key");
  await setLanguage(window, "zh-CN");
  await shot(window, "search-key-change-zh-CN-1024");
  await setLanguage(window, "en");
  await pointAndClick(window, form.getByRole("button", { name: "Change key" }));
  await expect(form).toHaveCount(0);
  await expect.poll(async () => (await keysSent()).at(-1)).toBe("Bearer sk-proj-new-key");
  expect((await keysSent()).join()).not.toContain("not-this-one");
  await expect(again).toHaveCount(0);
  await expect(key.getByTestId("account-state")).toHaveText("Key works");
});
