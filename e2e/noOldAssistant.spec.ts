import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { type CoreBridge, MIND_PROPOSAL_REQUESTS_FIELD } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { targetHash } from "../src/shared/proposals";
import { startFakeRemote } from "../tests/helpers/remoteMcp";
import {
  allItem,
  fromFolderMenu,
  openAll,
  openFolderInAll,
  openFromAllByKey,
  showAllAs,
} from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  frontMindName,
  interceptOpenExternal,
  launchApp,
  newMind,
  openCardMenu,
  openProviderRow,
  openSettings,
  pageMenuButton,
  paletteOffers,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  saveProvider,
  setLanguage,
  setWindowSize,
  stopMeeting,
  urlsOpened,
  useCloudChatModel,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * A User who never connected an AI meets no old assistant (#3767): no model is set up inside
 * IncarnaMind. With no model and no AI, there is no assistant column, no Ask anything
 * pill and no line at a Note's top; where asking would be, one line says what it needs, with
 * Connect your AI, which opens Settings › AI. A profile that already has a model keeps it and can
 * remove it, but nothing new is added there.
 */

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

async function shot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

/** The line at the foot of the Note in view that says what asking needs. */
const noteFoot = (window: Page) =>
  window.locator('[data-testid="tab-group"][data-focused]').getByTestId("note-ask-no-ai");

/** Nothing of the old assistant is drawn: no column, no gap, no divider, no pill, no line at a Note's top. */
async function noOldAssistant(window: Page) {
  await expect(window.getByTestId("assistant")).toHaveCount(0);
  await expect(window.getByTestId("assistant-rail")).toHaveCount(0);
  await expect(window.getByTestId("assistant-resize")).toHaveCount(0);
  await expect(window.getByTestId("workbench-gap")).toHaveCount(0);
  await expect(window.locator("[data-ask-pill]")).toHaveCount(0);
  await expect(window.getByTestId("ask-pill")).toHaveCount(0);
  await expect(window.getByTestId("chat-readiness")).toHaveCount(0);
}

test("a new User who skips the AI step finds Home and their first Note with one line to connect their AI", async () => {
  const launched = await launchApp(dataDir, { firstRunSetup: true });
  app = launched.app;
  const window = launched.window;
  await setWindowSize(launched.app, window, 1440, 900);
  await window.getByTestId("setup-skip").click();
  await expect(window.getByTestId("setup-panel")).toHaveAttribute("data-step", "ai");
  // The step offers the User's own AI and nothing that sets a model up here.
  await expect(window.getByTestId("setup-apps")).toBeVisible();
  await expect(window.getByTestId("setup-in-app-open")).toHaveCount(0);
  await expect(window.getByTestId("setup-key")).toHaveCount(0);
  // Skips what is left of the setup, as a new User in a hurry does.
  const panel = window.getByTestId("setup-panel");
  while ((await panel.count()) > 0) {
    const at = await panel.getAttribute("data-step");
    await panel.getByTestId(at === "meetings" ? "setup-next" : "setup-skip").click();
    await expect(window.locator(`[data-testid="setup-panel"][data-step="${at}"]`)).toHaveCount(0);
  }

  await window.getByTestId("sidebar-home").click();
  const home = window.getByTestId("home");
  await expect(home).toBeVisible();
  const line = home.getByTestId("home-ask-no-ai");
  await expect(line).toHaveText(/^Asking needs your AI\s*·\s*Connect your AI$/);
  // The one black button on an empty Home is Add files…; the line stands under the buttons.
  await expect(home.getByTestId("home-add-files")).toHaveAttribute("class", /(^|\s)bg-ink(\s|$)/);
  const buttons = await home.getByTestId("home-new-mind").boundingBox();
  const under = await line.boundingBox();
  expect(buttons && under && under.y > buttons.y).toBe(true);
  await expect(home.getByTestId("home-ask-input")).toHaveCount(0);
  await expect(window.getByTestId("home-foot-ask")).toHaveCount(0);
  await noOldAssistant(window);
  await shot(window, "home-empty-en-1440");

  await newMind(window);
  const foot = noteFoot(window);
  await expect(foot).toHaveText(/^Asking needs your AI\s*·\s*Connect your AI$/);
  await noOldAssistant(window);
  // ⌘J has no column to open: the Note stays as it is.
  await window.keyboard.press("ControlOrMeta+j");
  await noOldAssistant(window);
  await shot(window, "note-en-1440");

  await setLanguage(window, "zh-CN");
  await expect(foot).toHaveText(/^提问需要你的 AI\s*·\s*连接你的 AI$/);
  await foot.getByTestId("note-ask-connect").click();
  const settings = window.getByTestId("settings");
  await expect(settings).toHaveAttribute("data-page", "ai");
  await expect(settings.locator('[data-testid^="ai-use-model"]')).toHaveCount(0);
  await expect(settings).not.toContainText("在 IncarnaMind 里用一个模型");
});

test("a profile from before first setup, with Notes and no AI, says what asking needs at Home's foot and a Note's", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const window = launched.window;
  await setWindowSize(launched.app, window, 1440, 900);
  const mindId = await writeNote(window, "Ferry delays", [
    { text: "The 07:40 crossing leaves late most weekdays." },
  ]);
  await window.getByTestId("sidebar-home").click();
  const foot = window.getByTestId("home-foot-ask");
  await expect(foot.getByTestId("home-foot-no-ai")).toHaveText(
    /^Asking needs your AI\s*·\s*Connect your AI$/,
  );
  // With content, Home has no input that can't answer and no line among its buttons.
  await expect(window.getByTestId("home-ask-input")).toHaveCount(0);
  await expect(window.getByTestId("home-ask-no-ai")).toHaveCount(0);
  await noOldAssistant(window);
  await shot(window, "home-content-en-1440");

  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
  await expect(noteFoot(window)).toBeVisible();
  await noOldAssistant(window);
});

test("a profile with a model keeps it and can remove it, sees no old assistant, and nothing new is added in IncarnaMind", async () => {
  const launched = await launchApp(dataDir, { fakeChat: true });
  app = launched.app;
  const window = launched.window;
  await connectLocalChatModel(window);
  await newMind(window);
  // Even with a model set up (#4255), the old assistant panel is never shown and the Note says what asking needs.
  await noOldAssistant(window);
  await expect(noteFoot(window)).toHaveText(/^Asking needs your AI\s*·\s*Connect your AI$/);
  await window.keyboard.press("ControlOrMeta+j");
  await noOldAssistant(window);
  // Compare Documents is not offered in the palette for a profile with a model either.
  expect(await paletteOffers(window, "comparison.start", "Compare Documents")).toBe(0);

  // Home also shows "Asking needs your AI · Connect your AI" with no old assistant panel.
  await window.getByTestId("sidebar-home").click();
  await expect(window.getByTestId("home-foot-no-ai")).toHaveText(
    /^Asking needs your AI\s*·\s*Connect your AI$/,
  );
  await noOldAssistant(window);

  const settings = await openSettings(window, "ai");
  const row = settings.getByTestId("provider-row").first();
  await expect(row).toBeVisible();
  // Add a key… lists only keys for meetings and search: no plan, no model on this computer, and
  // no company whose key would only answer Questions.
  await settings.getByTestId("models-add-provider").click();
  const sheet = settings.getByTestId("ai-add-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[data-entry^="plan:"]')).toHaveCount(0);
  await expect(sheet.locator('[data-catalog-id="anthropic"]')).toHaveCount(0);
  await expect(sheet.locator('[data-catalog-id="ollama"]')).toHaveCount(0);
  await expect(
    sheet.getByTestId("provider-directory-job").filter({ hasText: "Answers" }),
  ).toHaveCount(0);
  await window.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  await row.click();
  await expect(settings.getByTestId("provider-models")).toBeVisible();
  await expect(settings.getByTestId("provider-add-model")).toHaveCount(0);
  await settings.getByTestId("provider-remove").click();
  await expect(settings.getByTestId("models-removed")).toHaveText(/^Removed .+\.$/);
  await expect(settings.getByTestId("provider-row")).toHaveCount(0);
  await window.keyboard.press("Escape");

  // Removed, the profile still sees no old assistant and the same connect-AI line.
  await noOldAssistant(window);
  await window.locator('[role="tab"][data-kind="mind"]').first().click();
  await expect(noteFoot(window)).toBeVisible();
});

test("saved layout with the old panel open restores without column or divider at 900, 1100 and 1600 px (1 and 2 panes, en and zh-CN) (#4255)", async () => {
  test.setTimeout(120_000);
  const first = await launchApp(dataDir, { fakeChat: true });
  app = first.app;
  const w1 = first.window;
  await connectLocalChatModel(w1);
  const firstMind = await writeNote(w1, "Harbour crossing", [
    { text: "The 07:40 crossing leaves late on weekdays." },
  ]);
  const secondMind = await writeNote(w1, "Ramp schedule", [
    { text: "A second ramp is planned for 2027." },
  ]);
  // Save a layout with the old panel explicitly open on the right, as an older profile has.
  await w1.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.changeLayout("main", {
      type: "assistant",
      place: { dock: "right", folded: false, width: 360 },
    });
  });
  await first.app.close();
  app = null;

  // Relaunched, the saved open panel never appears, and the card fills the window edge.
  const second = await launchApp(dataDir, { fakeChat: true });
  app = second.app;
  const window = second.window;
  await openFromAllByKey(window, `mind:${firstMind}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", firstMind);
  await noOldAssistant(window);

  const expectCardFillsEdge = async (expectedWidth: number) => {
    await expect
      .poll(async () => {
        const box = await window.locator(".app-card").boundingBox();
        return box ? Math.round(box.x + box.width) : 0;
      })
      .toBeGreaterThanOrEqual(expectedWidth - 12);
  };

  for (const dock of ["left", "bottom", "float", "right"] as const) {
    await window.evaluate(async (chosen) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.changeLayout("main", {
        type: "assistant",
        place: { dock: chosen, folded: false, width: 360 },
      });
    }, dock);
    await noOldAssistant(window);
  }

  // A saved right-docked panel takes no room from the sidebar's maximum width: 480 px at 1000 px.
  await setWindowSize(second.app, window, 1000, 760);
  await expect(window.getByTestId("sidebar-resize")).toHaveAttribute("aria-valuemax", "480");

  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    for (const width of [900, 1100, 1600] as const) {
      await setWindowSize(second.app, window, width, 760);
      await noOldAssistant(window);
      await expectCardFillsEdge(width);
    }
  }

  // Two panes side by side: still no empty column or divider at 900, 1100 and 1600 px.
  await window.evaluate(
    async ({ a, b }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.changeLayout("main", { type: "open", item: { kind: "mind", mindId: a } });
      await bridge.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: b },
        where: { in: "beside" },
      });
    },
    { a: firstMind, b: secondMind },
  );
  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    for (const width of [900, 1100, 1600] as const) {
      await setWindowSize(second.app, window, width, 760);
      await noOldAssistant(window);
      if (width >= 1100) await expect(window.getByTestId("tab-group")).toHaveCount(2);
      await expectCardFillsEdge(width);
    }
  }
  await second.app.close();
  app = null;
});

test("a saved Qwen lists only the regions saved: picking the other opens its own page, and no key form opens", async () => {
  const launched = await launchApp(dataDir, { fakeChat: true });
  app = launched.app;
  const window = launched.window;
  const china = await saveProvider(window, {
    kind: "qwen",
    endpoint: "cn",
    modelId: "qwen3.7-plus",
    apiKey: "sk-qwen-cn-test",
  });
  // Saved on one region, the page offers no other: a second region would be a new key.
  const settings = await openProviderRow(window, china);
  await expect(settings.getByTestId("provider-page")).toBeVisible();
  await expect(settings.getByTestId("provider-page-region")).toHaveCount(0);
  await window.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  const international = await saveProvider(window, {
    kind: "qwen",
    endpoint: "intl",
    modelId: "qwen3.7-plus",
    apiKey: "sk-qwen-intl-test",
  });
  await openProviderRow(window, china);
  await settings.getByTestId("provider-page-region").click();
  await settings.getByTestId("provider-page-region-menu").locator('[data-value="intl"]').click();
  await expect(settings.getByTestId("provider-page")).toHaveAttribute(
    "data-provider-id",
    international,
  );
  await expect(settings.getByTestId("provider-add")).toHaveCount(0);
});

test("with no model, a key for meetings and search is added from the transcription picker, and never answers Questions", async () => {
  const launched = await launchApp(dataDir, { fakeChat: true });
  app = launched.app;
  const window = launched.window;
  await setWindowSize(launched.app, window, 1440, 900);
  const settings = await openSettings(window, "ai");
  await settings.getByTestId("meetings-route").selectOption({ label: "Add a key…" });
  const sheet = settings.getByTestId("ai-add-sheet");
  await expect(sheet).toBeVisible();
  // Keys for meetings and search only: no plan, no company whose key only answers Questions.
  await expect(sheet.locator('[data-entry^="plan:"]')).toHaveCount(0);
  await expect(sheet.locator('[data-catalog-id="anthropic"]')).toHaveCount(0);
  await expect(sheet.locator('[data-catalog-id="ollama"]')).toHaveCount(0);
  const jobs = await sheet.getByTestId("provider-directory-job").allTextContents();
  expect(new Set(jobs)).toEqual(new Set(["Transcription", "Search"]));
  const openai = sheet.locator('[data-catalog-id="openai"]');
  await expect(openai.getByTestId("provider-directory-job")).toHaveText([
    "Transcription",
    "Search",
  ]);
  await openai.click();
  await expect(sheet).toBeHidden();

  const form = settings.getByTestId("provider-add");
  await expect(form).toHaveAttribute("data-catalog-id", "openai");
  await acceptPlainTextKeys(window, form);
  // A key saved for these jobs asks for no model.
  await expect(form.getByTestId("provider-model")).toHaveCount(0);
  await expect(form.getByTestId("provider-model-line")).toHaveCount(0);
  await form.getByLabel(/^API key/).fill("sk-openai-for-meetings");
  await form.getByTestId("provider-use-key").click();
  await expect(settings.getByTestId("provider-page")).toBeVisible();
  await settings.getByTestId("models-back").click();
  await expect(
    settings.getByTestId("meetings-route").locator('option[value="openai"]'),
  ).toHaveCount(1);
  await window.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // Questions still have no model: no assistant, and the Note says what asking needs.
  await newMind(window);
  await noOldAssistant(window);
  await expect(noteFoot(window)).toBeVisible();
  expect(
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getSettings()).user.chatModel;
    }),
  ).toBeNull();
});

test("with a Claude model, an OpenAI key added for transcription leaves the Questions model picker with Claude's models alone", async () => {
  const launched = await launchApp(dataDir, { fakeChat: true });
  app = launched.app;
  const window = launched.window;
  await setWindowSize(launched.app, window, 1440, 900);
  await acceptPlainTextKeys(window);
  await useCloudChatModel(window);
  const claude = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.getSettings()).user.chatModel?.providerId ?? "";
  });
  const settings = await openSettings(window, "ai");
  const answers = settings.getByTestId("model-default-chatModel");
  const answerValues = () =>
    answers.evaluate((select) =>
      [...(select as HTMLSelectElement).options].map((each) => each.value).filter(Boolean),
    );
  await expect.poll(answerValues).not.toEqual([]);
  const before = await answerValues();
  expect(before.every((value) => value.startsWith(`${claude}\n`))).toBe(true);

  await settings.getByTestId("meetings-route").selectOption({ label: "Add a key…" });
  const sheet = settings.getByTestId("ai-add-sheet");
  await sheet.locator('[data-catalog-id="openai"]').click();
  const form = settings.getByTestId("provider-add");
  await expect(form).toHaveAttribute("data-catalog-id", "openai");
  await form.getByLabel(/^API key/).fill("sk-openai-for-meetings");
  await form.getByTestId("provider-use-key").click();
  await expect(settings.getByTestId("provider-page")).toBeVisible();
  await settings.getByTestId("models-back").click();
  await expect(
    settings.getByTestId("meetings-route").locator('option[value="openai"]'),
  ).toHaveCount(1);

  // The Questions picker still lists Claude's models alone, and Claude still answers.
  await expect.poll(answerValues).toEqual(before);
  await expect(answers).toHaveValue(new RegExp(`^${claude}\\n`));
});

test("Library asks (Folder, 2 Documents, 1 Document) and Claim card Search the web handle no AI, AI given the item, AI not given the item, and ticked-only AI (#4255, #4275)", async () => {
  test.setTimeout(240_000);
  const sources = await mkdtemp(join(tmpdir(), "incarnamind-4255-asks-"));
  const bin = await realpath(await createDataFolder());
  try {
    await writeFile(
      join(bin, "claude"),
      `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
    );
    await chmod(join(bin, "claude"), 0o755);
    const firstDoc = join(sources, "Harbour.txt");
    const secondDoc = join(sources, "Estuary.txt");
    await writeFile(firstDoc, "The 07:40 ferry runs daily from the north pier.\n");
    await writeFile(secondDoc, "Tidal gates close at 19:00 during spring tides.\n");

    const launched = await launchApp(dataDir, { fakeChat: true, ownAi: join(bin, "claude") });
    app = launched.app;
    const window = launched.window;
    await setWindowSize(launched.app, window, 1280, 820);
    await connectLocalChatModel(window);
    await addDocuments(window, [firstDoc, secondDoc]);

    // Put both Documents and the Note into "Harbour pack", plus a second Folder "Other pack".
    const noteId = await writeNote(window, "Claim check note", [
      { text: "Penguins nest on the Moon every autumn." },
    ]);
    const { harbourId, otherId } = await window.evaluate(async (mindId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const harbour = await bridge.createLibraryGroup({ name: "Harbour pack", description: "" });
      const other = await bridge.createLibraryGroup({ name: "Other pack", description: "" });
      const docs = await bridge.listDocuments();
      await bridge.moveToFolder({
        documentIds: docs.map((each) => each.id),
        mindIds: [mindId],
        folderId: harbour.id,
      });
      return { harbourId: harbour.id, otherId: other.id };
    }, noteId);

    await openFromAllByKey(window, `mind:${noteId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteId);
    await checkNote(window);
    await expect(window.getByTestId("claim-mark").first()).toBeVisible({ timeout: 30_000 });
    await window.keyboard.press("Escape");

    const expectNotice = async (
      expectedText: string,
      expectedAction: string,
      forbiddenText: string,
      openSettingsPage: "ai" | "privacy" | null = null,
    ) => {
      const notice = window.getByTestId("error-notice").last();
      await expect(notice).toBeVisible();
      await expect(notice.getByTestId("error-notice-message")).toContainText(expectedText);
      await expect(notice.getByTestId("error-notice-message")).not.toContainText(forbiddenText);
      const action = notice.getByTestId("error-notice-action");
      await expect(action).toHaveText(expectedAction);
      if (openSettingsPage) {
        await pointAndClick(window, action);
        await expect(window.getByTestId("settings")).toHaveAttribute("data-page", openSettingsPage);
        await window.keyboard.press("Escape");
        await expect(window.getByTestId("settings")).toBeHidden();
      } else {
        await pointAndClick(window, notice.getByTestId("error-notice-dismiss"));
      }
      await expect(window.getByTestId("error-notice")).toHaveCount(0);
    };

    const runFourAsks = async (
      check: (entry: "folder" | "documents" | "document" | "web") => Promise<void>,
      options: { navigatesToHome?: boolean } = {},
    ) => {
      // 1. Folder: Ask about this Folder.
      await openAll(window);
      await showAllAs(window, "list");
      await openFolderInAll(window, "Harbour pack");
      await fromFolderMenu(window, "folder.ask");
      await check("folder");

      // 2. Two Documents: Ask about these 2 Documents.
      await openAll(window);
      await openFolderInAll(window, "Harbour pack");
      await window.keyboard.press("Escape");
      for (const name of ["Harbour", "Estuary"]) {
        await pointAndClick(window, allItem(window, name).getByTestId("all-open"), {
          modifiers: ["ControlOrMeta"],
        });
      }
      await pointAndClick(window, allItem(window, "Harbour").getByTestId("all-open"), {
        button: "right",
      });
      const manyAsk = window
        .getByTestId("document-file-actions")
        .filter({ visible: true })
        .getByTestId("document.ask");
      await expect(manyAsk).toHaveText("Ask about these 2 Documents");
      await manyAsk.click();
      await check("documents");

      // 3. One Document: Ask about this Document.
      if (options.navigatesToHome) {
        await openAll(window);
        await openFolderInAll(window, "Harbour pack");
      }
      const clearSel = window.getByRole("button", { name: "Clear selection" });
      await expect(clearSel).toBeVisible();
      await pointAndClick(window, clearSel);
      await pointAndClick(window, allItem(window, "Harbour").getByTestId("all-open"), {
        button: "right",
      });
      const oneAsk = window
        .getByTestId("document-file-actions")
        .filter({ visible: true })
        .getByTestId("document.ask");
      await expect(oneAsk).toHaveText("Ask about this Document");
      await oneAsk.click();
      await check("document");

      // 4. Claim card: Search the web.
      await openFromAllByKey(window, `mind:${noteId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteId);
      await pointAndClick(window, window.getByTestId("claim-mark").first());
      const card = window.getByTestId("claim-card");
      await expect(card).toBeVisible();
      const more = await openCardMenu(window, card);
      await pointAndClick(window, more.getByTestId("claim-search-web"));
      await check("web");
    };

    // Profile 1a (with a model and no AI): connect line in every scope.
    await runFourAsks((entry) =>
      expectNotice(
        "Asking needs your AI",
        "Connect your AI",
        "That agent can’t read this Document now.",
        entry === "folder" || entry === "web" ? "ai" : null,
      ),
    );

    // Profile 1b (with neither model nor AI): connect line in every scope.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      for (const provider of await bridge.listChatProviders()) {
        await bridge.deleteChatProvider(provider.id);
      }
    });
    await runFourAsks(() =>
      expectNotice(
        "Asking needs your AI",
        "Connect your AI",
        "That agent can’t read this Document now.",
      ),
    );

    // Profile 2 (AI connected and given Harbour pack): every one of the four entries asks Claude.
    await acceptPlainTextKeys(window);
    const pairingId = await window.evaluate(async (folderId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setAgentsEnabled(true);
      const connected = await bridge.connectAgent({
        name: "Claude",
        folderIds: [folderId],
        propose: true,
      });
      return connected.pairing.id;
    }, harbourId);
    await runFourAsks(async () => {
      await expect(window.getByTestId("error-notice")).toHaveCount(0);
      await expect(window.getByTestId("copied-line")).toContainText("Claude");
    });

    // Profile 3 (AI connected and NOT given Harbour pack): not-given notice naming Claude, never Connect your AI.
    await window.evaluate(
      async ({ id, folderId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateAgent(id, { folderIds: [folderId] });
      },
      { id: pairingId, folderId: otherId },
    );
    const notGivenText = {
      folder: "Claude wasn’t given this Folder",
      documents: "Claude wasn’t given these Documents",
      document: "Claude wasn’t given this Document",
      web: "Claude can’t read this note",
    } as const;
    await runFourAsks((entry) =>
      expectNotice(
        notGivenText[entry],
        "Settings › AI",
        "Asking needs your AI",
        entry === "folder" || entry === "web" ? "ai" : null,
      ),
    );

    // Profile 3b (Outside AI connected with "Connect AI agents" switched off): every entry names the off pause and opens Settings › AI.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setAgentsEnabled(false);
    });
    await runFourAsks((entry) =>
      expectNotice(
        "Your AI is paused: “Connect AI agents” is off.",
        "Settings › AI",
        "Asking needs your AI",
        entry === "folder" || entry === "web" ? "ai" : null,
      ),
    );

    // Profile 4 (ticked-only Claude Code, no outside connection): Folder, 2 Documents and 1 Document
    // open Home with the scope chips shown before sending; Claim card Search the web sends into
    // the Note's own conversation (#4275).
    const tickedId = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.disconnectAgent(id);
      await bridge.setAgentsEnabled(false);
      const after = await bridge.setOwnAiProgram("claude-code", true);
      return after.pairings.find((each) => each.client === "claude-code")?.id ?? "";
    }, pairingId);
    expect(tickedId).not.toBe("");
    await runFourAsks(
      async (entry) => {
        await expect(window.getByTestId("error-notice")).toHaveCount(0);
        if (entry === "folder") {
          await expect(window.getByTestId("home")).toBeVisible();
          await expect(window.getByTestId("home-ask-input")).toBeFocused();
          await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(1);
          await expect(window.getByTestId("home-ask-scope-chip").first()).toContainText(
            "Harbour pack",
          );
        } else if (entry === "documents") {
          await expect(window.getByTestId("home")).toBeVisible();
          await expect(window.getByTestId("home-ask-input")).toBeFocused();
          await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(2);
        } else if (entry === "document") {
          await expect(window.getByTestId("home")).toBeVisible();
          await expect(window.getByTestId("home-ask-input")).toBeFocused();
          await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(1);
          await expect(window.getByTestId("home-ask-scope-chip").first()).toContainText("Harbour");
        } else {
          const panel = window.getByTestId("note-column").or(window.getByTestId("note-ask-panel"));
          await expect(panel).toBeVisible({ timeout: 15_000 });
          await expect(panel.getByTestId("note-column-turn").last()).toContainText(
            "Penguins nest on the Moon every autumn.",
            { timeout: 20_000 },
          );
        }
      },
      { navigatesToHome: true },
    );

    // Profile 5 (Local mode paused with ticked-only Claude Code): every entry names Local mode and opens Settings › Privacy.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setLocalOnly(true);
    });
    await runFourAsks((entry) =>
      expectNotice(
        "Keep everything on this computer",
        "Settings › Privacy",
        "Asking needs your AI",
        entry === "folder" || entry === "web" ? "privacy" : null,
      ),
    );

    // Profile 6 (Consent taken back in Privacy): every entry names Claude Code and opens Settings › Privacy.
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setLocalOnly(false);
      await bridge.revokeConsent("hosted-agents", `agent:${id}`);
    }, tickedId);
    await runFourAsks((entry) =>
      expectNotice(
        "Claude Code is paused",
        "Allow it in Privacy",
        "Asking needs your AI",
        entry === "folder" || entry === "web" ? "privacy" : null,
      ),
    );
  } finally {
    await rm(sources, { recursive: true, force: true });
    await removeDataFolder(bin);
  }
});

/**
 * A Note's content as a change: a paragraph, and a comparison table of one Document and two
 * Questions as an earlier version left it: one cell answered, the other's fill cut short, and the
 * whole table still waiting for Accept all.
 */
function waitingComparison(documentId: string): number[] {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("id", crypto.randomUUID());
  paragraph.insert(0, [new Y.XmlText("Notice period draft sentence.")]);
  const question = { id: crypto.randomUUID(), text: "Notice period?" };
  const unfilled = { id: crypto.randomUUID(), text: "Renewal?" };
  const tableId = crypto.randomUUID();
  const request = crypto.randomUUID();
  const providerId = crypto.randomUUID();
  const table = new Y.XmlElement("comparisonTable");
  table.setAttribute("id", tableId);
  table.setAttribute("questions", [question, unfilled] as never);
  table.setAttribute("providerId", providerId);
  table.setAttribute("modelId", "local-model");
  table.setAttribute("proposal", {
    id: crypto.randomUUID(),
    request,
    target: targetHash(""),
    kind: "insert",
  } as never);
  doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
    source: "comparison-table",
    tableId,
    providerId,
    modelId: "local-model",
    createdAt: "2026-12-01T12:00:00.000Z",
  });
  const row = new Y.XmlElement("comparisonRow");
  row.setAttribute("documentId", documentId);
  row.setAttribute("documentName", "contract");
  const cell = new Y.XmlElement("comparisonCell");
  cell.setAttribute("questionId", question.id);
  cell.setAttribute("status", "done");
  const line = new Y.XmlElement("paragraph");
  line.setAttribute("id", crypto.randomUUID());
  line.insert(0, [new Y.XmlText("thirty days")]);
  cell.insert(0, [line]);
  const cutShort = new Y.XmlElement("comparisonCell");
  cutShort.setAttribute("questionId", unfilled.id);
  cutShort.setAttribute("status", "waiting");
  const empty = new Y.XmlElement("paragraph");
  empty.setAttribute("id", crypto.randomUUID());
  cutShort.insert(0, [empty]);
  row.insert(0, [cell, cutShort]);
  table.insert(0, [row]);
  doc.getXmlFragment("blocks").push([paragraph, table]);
  return Array.from(Y.encodeStateAsUpdate(doc));
}

// protects=#4257: the old assistant panel, composer, dead selection AI commands, and Connector "Try it in the assistant" stay absent across all four profiles, while reachable features (an earlier version's comparison table with its Accept all and its menu, "Make this a Skill", "Show Tasks", "Start a note from these Documents", and meeting templates) keep working; fails_when=a dead surface reappears or any reachable feature stops working.
test("dead old-assistant surfaces stay closed across four profiles while reachable commands keep working (#4257)", async () => {
  test.setTimeout(180_000);
  const sources = await mkdtemp(join(tmpdir(), "incarnamind-doors-"));
  const docPath = join(sources, "contract.txt");
  await writeFile(docPath, "The notice period for termination is thirty days.\n");
  const fake = await startFakeRemote();
  const directory = join(sources, "directory.json");
  await writeFile(
    directory,
    JSON.stringify([
      {
        id: "wiki",
        name: "Wiki",
        publisher: "Wiki Inc.",
        group: "files",
        summary: { en: "Search the team wiki", "zh-CN": "搜索团队维基" },
        subscription: { product: "Wiki Pro" },
        url: fake.url,
        signIn: "browser",
        tools: [
          { title: { en: "Search the wiki", "zh-CN": "搜索维基" }, changes: false },
          { title: { en: "Edit a wiki page", "zh-CN": "编辑维基页面" }, changes: true },
        ],
      },
    ]),
  );

  try {
    const launched = await launchApp(dataDir, {
      fakeChat: true,
      connectorDirectory: directory,
    });
    app = launched.app;
    const window = launched.window;
    await setWindowSize(launched.app, window, 1440, 900);
    await dismissChatSetup(window);
    await interceptOpenExternal(launched.app);
    await acceptPlainTextKeys(window);

    // Seed a Note holding both a plain paragraph and a comparison table, inside its own Folder.
    // No version fills a comparison table now: the Note gets one as an earlier version left it,
    // filled and still waiting for the User.
    await connectLocalChatModel(window);
    await addDocuments(window, [docPath]);
    await expectReadyDocuments(window, 1);
    const docId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await bridge.listDocuments();
      const doc = docs.find((each) => each.name.includes("contract"));
      if (!doc) throw new Error("Seeded document missing.");
      return doc.id;
    });
    const seeded = await window.evaluate(async (change) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const sealed = await bridge.createLibraryGroup({ name: "Sealed folder", description: "" });
      const other = await bridge.createLibraryGroup({ name: "Other folder", description: "" });
      const mind = await bridge.createMind({ title: "Door audit" });
      await bridge.applyMindUpdate(mind.id, new Uint8Array(change));
      await bridge.closeMind(mind.id);
      await bridge.moveToFolder({ mindIds: [mind.id], folderId: sealed.id });
      await bridge.changeLayout("main", { type: "open", item: { kind: "mind", mindId: mind.id } });
      return { mindId: mind.id, sealedId: sealed.id, otherId: other.id };
    }, waitingComparison(docId));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", seeded.mindId);
    const editor = window.getByTestId("mind-editor");
    await expect(editor).toContainText("Notice period draft sentence.");
    const table = window.getByTestId("comparison-table");
    await expect(table).toBeVisible({ timeout: 20_000 });
    await expect(table).toHaveAttribute("data-pending", "true");
    await expect(table.getByTestId("comparison-cell").first()).toContainText("thirty days");
    await expect(table.getByTestId("comparison-cell").nth(1)).toHaveText(/stopped|已停止/);
    await pointAndClick(window, table.getByTestId("comparison-accept-all"));
    await expect(table).not.toHaveAttribute("data-pending", "true", { timeout: 10_000 });

    const clearChatProviders = async () => {
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        for (const provider of await bridge.listChatProviders()) {
          await bridge.deleteChatProvider(provider.id);
        }
      });
    };

    let connectedPairingId: string | null = null;
    const clearAgents = async () => {
      if (!connectedPairingId) return;
      await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.disconnectAgent(id);
      }, connectedPairingId);
      connectedPairingId = null;
    };

    const connectOutsideAi = async (folderId: string) => {
      connectedPairingId = await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.setAgentsEnabled(true);
        const connected = await bridge.connectAgent({
          name: "Claude",
          folderIds: [id],
          propose: true,
        });
        return connected.pairing.id;
      }, folderId);
    };

    const clearConnectors = async () => {
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        for (const connector of await bridge.listConnectors()) {
          await bridge.deleteConnector(connector.id);
        }
      });
    };

    const selectDraftParagraph = async () => {
      const para = editor.locator("p", { hasText: "Notice period draft sentence." }).first();
      await para.click({ clickCount: 3 });
      await expect
        .poll(() => window.evaluate(() => globalThis.getSelection()?.toString() ?? ""))
        .toContain("Notice period");
    };

    const paletteOffersFromSearch = async (id: string, words: string): Promise<number> => {
      await pointAndClick(window, window.getByTestId("sidebar-search"));
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(`>${words}`);
      const palette = window.getByTestId("palette");
      await expect(
        palette.locator('[data-testid="palette-item"], [data-testid="palette-empty"]').first(),
      ).toBeVisible();
      const count = await palette.locator(`[data-key="command:${id}"]`).count();
      await window.keyboard.press("Escape");
      await expect(palette).toBeHidden();
      return count;
    };

    const runPaletteCommand = async (id: string, words: string) => {
      await pointAndClick(window, window.getByTestId("sidebar-search"));
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(`>${words}`);
      const option = window.getByTestId("palette").locator(`[data-key="command:${id}"]`);
      await expect(option).toBeVisible();
      await option.click();
      await expect(window.getByTestId("palette")).toBeHidden();
    };

    const SELECTION_COMMANDS = [
      ["edit.withAi", "Edit with AI"],
      ["edit.improve", "Improve"],
      ["edit.shorten", "Shorten"],
      ["edit.translate", "Translate"],
      ["edit.explain", "Explain"],
    ] as const;

    const checkProfile = async (profile: "new" | "ownAi" | "model" | "both", hasModel: boolean) => {
      await noOldAssistant(window);
      await expect(window.getByTestId("composer")).toHaveCount(0);

      // Five selection AI commands are not offered when no AI can reach this Note.
      for (const [id, words] of SELECTION_COMMANDS) {
        await selectDraftParagraph();
        expect(await paletteOffersFromSearch(id, words), `${profile}: ${id}`).toBe(0);
      }
      // Collapse the selection so SelectionMenu does not hold Escape on the next step.
      await pointAndClick(
        window,
        editor.locator("p", { hasText: "Notice period draft sentence." }).first(),
      );

      // The earlier version's table keeps its menu, without the items that asked a model.
      await pointAndClick(window, table.getByTestId("comparison-table-menu"));
      const tableMenu = window.getByTestId("comparison-table-actions");
      await expect(tableMenu).toBeVisible();
      await expect(tableMenu.getByTestId("comparison.table.plain")).toBeVisible();
      await expect(tableMenu.getByTestId("comparison.exportExcel")).toBeVisible();
      await expect(tableMenu.getByTestId("comparison.table.useColumns")).toHaveCount(0);
      await expect(tableMenu.getByTestId("comparison.table.refillAll")).toHaveCount(0);
      await window.keyboard.press("Escape");
      await expect(tableMenu).toBeHidden();
      await noOldAssistant(window);

      if (hasModel) {
        // Reverse case: "Make this a Skill" still opens its card in the Note.
        await pointAndClick(window, pageMenuButton(window));
        const pageMenu = window.getByTestId("page-actions");
        await expect(pageMenu).toBeVisible();
        await pageMenu.getByTestId("page-more").hover();
        const moreMenu = window.getByTestId("page-more-menu");
        await expect(moreMenu).toBeVisible();
        await moreMenu.getByTestId("skill.fromMind").click();
        const skillCard = window.getByTestId("make-skill-editor");
        await expect(skillCard).toBeVisible({ timeout: 15_000 });
        await skillCard.getByTestId("make-skill-editor-cancel").click();
        await expect(window.getByTestId("make-skill")).toHaveCount(0);

        // Reverse case: "Show Tasks" still opens the Tasks menu.
        await runPaletteCommand("tasks.show", "Show Tasks");
        const popover = window.getByTestId("tasks-popover");
        await expect(popover).toBeVisible();
        await expect(popover.getByTestId("tasks-popover-empty")).toBeVisible();
        await window.keyboard.press("Escape");
        await expect(popover).toHaveCount(0);
      }

      // Dead Connector button "Try it in the assistant" stays absent on the model profiles.
      await openSettings(window, "general");
      const settings = window.getByTestId("settings");
      if (!hasModel) {
        await expect(settings.getByTestId("settings-nav-connectors")).toHaveCount(0);
      } else {
        await settings.getByTestId("settings-nav-connectors").click();
        const page = window.getByTestId("settings-page-connectors");
        await expect(page).toBeVisible();
        await page.getByTestId("connector-entry").first().click();
        const urlsBefore = (await urlsOpened(launched.app)).length;
        await page.getByTestId("connector-connect").click();
        await expect.poll(async () => (await urlsOpened(launched.app)).length).toBe(urlsBefore + 1);
        const authorizeUrl = (await urlsOpened(launched.app)).at(-1);
        const approved = await fetch(fake.approve(authorizeUrl ?? ""), {
          signal: AbortSignal.timeout(15_000),
        });
        expect(approved.status).toBe(200);
        const done = page.getByTestId("connector-connected");
        await expect(done).toContainText("Connected to Wiki.");
        await expect(done.getByTestId("connector-try")).toHaveCount(0);
        await expect(done.getByRole("button", { name: "Try it in the assistant" })).toHaveCount(0);
        await clearConnectors();
      }
      await window.keyboard.press("Escape");
      await expect(settings).toBeHidden();
    };

    // Profile 1: new (no model, no own AI).
    await clearChatProviders();
    await clearAgents();
    await checkProfile("new", false);

    // Profile 2: ownAi (own AI connected to Other folder, no model).
    await connectOutsideAi(seeded.otherId);
    await checkProfile("ownAi", false);

    // Profile 3: model (in-app model set up, no own AI).
    await clearAgents();
    await connectLocalChatModel(window);
    await checkProfile("model", true);

    // Profile 4: both (in-app model + own AI connected to Other folder).
    await connectOutsideAi(seeded.otherId);
    await checkProfile("both", true);

    // Reverse case: "Start a note from these Documents" still makes a titled Note from All.
    await openAll(window);
    await showAllAs(window, "list");
    await pointAndClick(window, allItem(window, "contract").getByTestId("all-open"), {
      button: "right",
    });
    const docMenu = window.getByTestId("document-file-actions").filter({ visible: true });
    await expect(docMenu.getByTestId("document.startMind")).toBeVisible();
    await docMenu.getByTestId("document.startMind").click();
    await expect(frontMindName(window)).toHaveText("contract");
    await noOldAssistant(window);

    // Return to the seeded Note and verify selection AI commands return once own AI can reach it.
    await openFromAllByKey(window, `mind:${seeded.mindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", seeded.mindId);
    if (!connectedPairingId) throw new Error("Expected own AI pairing.");
    await window.evaluate(
      async ({ id, sealedId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateAgent(id, { folderIds: [sealedId] });
      },
      { id: connectedPairingId, sealedId: seeded.sealedId },
    );
    await selectDraftParagraph();
    expect(await paletteOffersFromSearch("edit.withAi", "Edit with AI")).toBe(1);

    // Saving a meeting template still opens its card.
    await recordMeeting(window);
    const meetingEditor = window.getByTestId("mind-editor");
    await pointAndClick(window, meetingEditor);
    await window.keyboard.type("## Decisions ");
    await window.keyboard.press("End");
    await window.keyboard.press("Enter");
    await stopMeeting(window);
    await pageMenuButton(window).click();
    const stoppedMenu = window.getByTestId("page-actions");
    await stoppedMenu.getByTestId("meeting.saveTemplate").click();
    await expect(stoppedMenu).toBeHidden();
    const card = window.getByTestId("make-skill-editor");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("make-skill-editor-steps")).toHaveValue(/- \*\*Decisions\*\*$/);
  } finally {
    await fake.close();
    await rm(sources, { recursive: true, force: true });
  }
});
