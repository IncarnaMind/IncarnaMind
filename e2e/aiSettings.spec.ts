import { mkdir } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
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
    "Answers and writing",
    "Quick tasks",
    "Checking sentences",
    "Reading images",
    "Organize and Tags",
    "Meeting transcription",
    "Document search",
    "Search the web in Answers",
  ],
  "zh-CN": [
    "回答和写作",
    "快速任务",
    "核对句子",
    "读取图片",
    "整理和标签",
    "会议转写",
    "文档搜索",
    "回答时搜索网页",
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
      await expect(page.getByTestId("models-sorting")).toHaveCount(1);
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
  quick: "model-default-quickTasksModel",
  checks: "check-decision-switch",
  images: "model-default-imageModel",
  organize: "models-sorting",
  transcription: "meetings-route",
  search: "embedding-model",
  rerank: "rerank-choice",
  web: "web-search-switch",
} as const;

// protects=each job is chosen in Settings › AI, with transcription also editable in place on Settings › Meetings and no other Settings page duplicating any job picker; fails_when=a page keeps or gains an unexpected picker for a job; no_claim=what the pickers offer.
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
      const expected = page === "meetings" && picker === JOB_PICKERS.transcription ? 1 : 0;
      await expect(shown.getByTestId(picker), `${picker} on ${page}`).toHaveCount(expected);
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
    // The jobs that follow Answers say so, and each can have its own.
    const quick = jobs.getByTestId("model-default-quickTasksModel");
    await expect(quick.locator("option:checked")).toHaveText(/^Follows Answers · /);
    await choose(quick, `${server}\nlocal-a`);

    const organize = jobs.getByTestId("models-sorting");
    const sortingValue = await organize
      .locator("option:not([value='']):not([value^='set-up:'])")
      .last()
      .getAttribute("value");
    if (!sortingValue) throw new Error("Nothing can sort.");
    await choose(organize, sortingValue);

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

    await jobs.getByTestId("web-search-switch").check();

    await closeSettings(window);
    const kept = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const settings = await bridge.getSettings();
      return {
        answers: settings.user.chatModel,
        quick: settings.user.quickTasksModel,
        route: settings.device.transcriptionRoute,
        web: settings.user.webSearch,
        sorting: (await bridge.getLibrary()).settings.classifier,
        search: (await bridge.getEmbeddingSettings()).provider,
      };
    });
    expect(kept).toMatchObject({
      answers: { providerId: server, modelId: "local-b" },
      quick: { providerId: server, modelId: "local-a" },
      route: "openai",
      web: true,
      search: { kind: "openai", hasApiKey: true },
    });
    expect(JSON.stringify(kept.sorting)).toBe(sortingValue);

    const again = (await openSettings(window, "ai")).getByTestId("ai-jobs");
    await expect(again.getByTestId("model-default-chatModel")).toHaveValue(`${server}\nlocal-b`);
    await expect(again.getByTestId("model-default-quickTasksModel")).toHaveValue(
      `${server}\nlocal-a`,
    );
    await expect(again.getByTestId("models-sorting")).toHaveValue(sortingValue);
    await expect(again.getByTestId("meetings-route")).toHaveValue("openai");
    await expect(again.getByTestId("embedding-model")).toHaveValue("openai");
    await expect(again.getByTestId("web-search-switch")).toBeChecked();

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

// protects=Reading images keeps a model of its own, apart from Answers; fails_when=it isn't kept, or Answers changes with it; no_claim=which models read images.
test("Reading images keeps its own choice", async () => {
  const window = await launch();
  const ids = await twoKeys(window);
  const settings = await openSettings(window, "ai");
  const images = settings.getByTestId("model-default-imageModel");
  await expect(images.locator("option:checked")).toHaveText("Follows Answers · GPT-6 Luna");
  await images.selectOption(`${ids.openai}\ngpt-6-luna`);
  await closeSettings(window);
  const again = await openSettings(window, "ai");
  await expect(again.getByTestId("model-default-imageModel")).toHaveValue(
    `${ids.openai}\ngpt-6-luna`,
  );
});

// protects=a key row says what it is used for today and whether it works, and one nothing uses says "not used yet" and what it can do, in both languages; fails_when=a row claims a use it doesn't have, or says nothing of its state; no_claim=the order of the rows.
test("a key's row says its use and its state, and “not used yet”", async () => {
  const window = await launch();
  await twoKeys(window);
  const settings = await openSettings(window, "ai");
  const openai = row(settings, "OpenAI");
  const anthropic = row(settings, "Anthropic");
  await expect(openai.getByTestId("provider-row-status")).toHaveText(
    /^Your key · Used for Answers/,
  );
  await expect(openai.getByTestId("account-state")).toHaveText("Key works");
  await expect(anthropic.getByTestId("provider-row-status")).toHaveText(
    "Your key · Not used yet · can answer",
  );
  await expect(anthropic.getByTestId("account-state")).toHaveText("Key works");
  await expect(settings.getByTestId("built-in-row-status")).toContainText(
    "On this computer · Used for meeting transcription",
  );
  await setLanguage(window, "zh-CN");
  await expect(anthropic.getByTestId("provider-row-status")).toHaveText(
    "你的密钥 · 尚未使用 · 可用于回答",
  );
  await expect(openai.getByTestId("account-state")).toHaveText("密钥可用");
});

// protects=with "Keep everything on this computer" on, no picker offers a cloud model and each cloud account says it is paused; turned off, they come back; fails_when=a cloud model can be chosen in Local mode, or a cloud row reads as working; no_claim=what Local mode stops elsewhere.
test("Local mode: the pickers offer only what runs here, and cloud rows are paused", async () => {
  const window = await launch();
  const ids = await twoKeys(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({ kind: "ollama", modelId: "fake-model", keepDefault: true });
  });
  const settings = await openSettings(window, "ai");
  const jobs = settings.getByTestId("ai-jobs");
  const quick = jobs.getByTestId("model-default-quickTasksModel");
  const cloud = quick.locator(`option[value^="${ids.openai}"]`);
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

// protects=a new User with nothing set up meets Your AI first, no row to set up a model (#3767), only the jobs that run without one, Organize done by their own AI, no Accounts and keys, and the limits, with no dead end (#3645); fails_when=a row to set up a model shows, a picker offers a choice that does nothing, a job that needs a model is listed, or a section is missing; no_claim=first run.
test("with no model at all, there is no row to set one up, only the jobs that run without one are listed, and there is no Accounts and keys", async () => {
  // No Ollama answers, whatever runs on this computer: nothing local can sort either.
  const window = await launch({ ollama: "http://127.0.0.1:9" });
  const settings = await openSettings(window, "ai");
  await expect(settings.getByTestId("ai-use-model")).toHaveCount(0);
  const jobs = settings.getByTestId("ai-jobs");
  await expect(jobs.getByTestId("model-default-chatModel")).toHaveCount(0);
  // With no model, the User's own AI organizes when asked (#3764, #3767).
  await expect(jobs.getByTestId("models-sorting").locator("option:checked")).toHaveText("Your AI");
  await expect(jobs.getByTestId("ai-organize-automatic")).toHaveCount(0);
  await expect(settings.getByTestId("your-providers")).toHaveCount(0);
  await expect(settings.getByTestId("ai-limits-privacy")).toContainText("No service allowed yet");
  await shot(window, "after-ai-empty-en-1440");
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
      /^Used for Answers/,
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
      /^On this computer · Used for Answers/,
    );
    await closeSettings(window);

    await new Promise<void>((done) => ollama.server.close(() => done()));
    settings = await openSettings(window, "ai");
    await expect(row(settings, "Ollama").getByTestId("account-state")).toHaveText("Not running");
    await expect(row(settings, "Ollama").getByTestId("provider-row-status")).toHaveText(
      /^On this computer · Used for Answers/,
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
