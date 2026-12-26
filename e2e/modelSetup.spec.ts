import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import {
  acceptPlainTextKeys,
  capture,
  controlReads,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useLocalChatModel as setLocalChatModel,
  setWindowSize,
  showSettingsPage,
} from "./app";

/*
 * A model set up in IncarnaMind (#1922): the interface sets none up (#3767), so each spec saves
 * one through the core. Settings › AI says what
 * each choice sends (ADR-0022). Meeting transcription is chosen where it is used.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const bridge = (window: Page) => ({
  settings: () =>
    window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getSettings(),
    ),
});

/** Lets the page paint `count` times, so what a settled read changes has been drawn. */
function paints(window: Page, count = 15): Promise<void> {
  return window.evaluate(
    (times) =>
      new Promise<void>((done) => {
        let seen = 0;
        const next = () => (++seen >= times ? done() : requestAnimationFrame(next));
        next();
      }),
    count,
  );
}

/** Saves OpenAI, which makes OpenAI the chat default. */
async function saveOpenAiAsDefault(window: Page): Promise<void> {
  await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.saveChatProvider({ kind: "openai", apiKey: "sk-test-b", modelId: "gpt-6-luna" });
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a transcription key in Local mode is saved without choosing a cloud service (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await acceptPlainTextKeys(window);
      await setLocalChatModel(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(true),
      );
      const routeBefore = (await bridge(window).settings()).device.transcriptionRoute;
      const settings = await openSettings(window, "ai");
      await settings.getByTestId("models-add-provider").click();
      await settings
        .locator('[data-testid="provider-directory-entry"][data-entry="transcription:soniox"]')
        .click();
      const form = settings.getByTestId("transcription-key-form-soniox");
      await expect(form.getByTestId("transcription-key-save")).toHaveText(
        language === "en" ? "Save" : "保存",
      );
      await capture(window, `transcription-key-local-${language}`);
      await form.getByTestId("transcription-key-input").fill("soniox-a-test-key");
      await form.getByTestId("transcription-key-save").click();
      await expect(form).toHaveCount(0);
      expect((await bridge(window).settings()).device.transcriptionRoute).toBe(routeBefore);
    } finally {
      await app.close();
    }
  });

  test(`Settings › Meetings says a failed read of the services in place, and keeps the saved cloud route (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await saveOpenAiAsDefault(window);
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.updateSettings({ device: { transcriptionRoute: "openai" } });
      });
      await dismissChatSetup(window);
      // The button that opens Settings is named in English until the language is changed inside it.
      const dialog = await openSettings(window, "meetings");
      await setLanguage(window, language);
      const settings = dialog.getByTestId("meetings-settings");
      const line = settings.getByTestId("meetings-route-line");
      await expect(line).toContainText(
        translate(language, "meetings.route.cloudLine", { provider: "OpenAI" }),
      );

      // Settings is closed and opened again while the core can't list the services.
      await controlReads(app, "core:listTranscriptionServices", { failing: true });
      await closeSettingsDialog(window);
      const again = await settingsOnMeetings(window);
      const problem = again.getByTestId("meetings-settings").getByTestId("meetings-route-problem");
      await expect(problem).toContainText(translate(language, "setup.services.failed"));
      const meetings = again.getByTestId("meetings-settings");
      await expect(meetings.getByTestId("meetings-route-line")).toHaveCount(0);
      // The saved route is still OpenAI: nothing says it is on this computer.
      const route = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.getSettings()).device.transcriptionRoute;
      });
      expect(route).toBe("openai");
      await expect(meetings).not.toContainText(translate(language, "meetings.route.hereLine"));

      await controlReads(app, "core:listTranscriptionServices", { failing: false });
      await pointAndClick(window, meetings.getByTestId("meetings-route-problem-retry"));
      await expect(meetings.getByTestId("meetings-route-line")).toContainText(
        translate(language, "meetings.route.cloudLine", { provider: "OpenAI" }),
      );
      await expect(problem).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

const SERVICES = "core:listTranscriptionServices";
const OWN_KEY = "soniox-test-key";

/** Opens Settings on Meetings with the keyboard: its button is named in English only. */
async function settingsOnMeetings(window: Page): Promise<Locator> {
  await window.keyboard.press("ControlOrMeta+,");
  return showSettingsPage(window, "meetings");
}

/** Opens Settings on Models with the keyboard, where Your providers keeps the transcription keys. */
async function settingsOnModels(window: Page): Promise<Locator> {
  await window.keyboard.press("ControlOrMeta+,");
  return showSettingsPage(window, "ai");
}

const sonioxRow = (settings: Locator) =>
  settings.locator('[data-testid="transcription-key-row"][data-host="soniox"]');

async function closeSettingsDialog(window: Page): Promise<void> {
  await window.getByTestId("settings-close").click();
  await expect(window.getByTestId("settings")).toBeHidden();
}

test("Settings › AI offers a cloud route once a key is saved, says what choosing it sends before the choice, and this computer stays chosen until then", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  try {
    await setWindowSize(app, window, 1100, 900);
    await acceptPlainTextKeys(window);
    await setLocalChatModel(window);
    await dismissChatSetup(window);
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.setTranscriptionKey({ route: "soniox", apiKey: "soniox-a-test-key" });
    });
    const settings = await openSettings(window, "ai");
    const route = settings
      .getByTestId("model-default-row-transcription")
      .getByTestId("meetings-route");
    await expect(route).toHaveValue("local");
    await expect
      .poll(() =>
        route.evaluate((select) =>
          [...(select as HTMLSelectElement).options]
            .filter((each) => !each.value.startsWith("set-up:"))
            .map((each) => each.textContent),
        ),
      )
      .toEqual(["Soniox", "On this computer"]);
    // Choosing a cloud route is the consent, so its group says what goes before it is chosen,
    // and nothing is chosen yet.
    await expect(route.locator("optgroup").first()).toHaveAttribute(
      "label",
      "Your keys · gets the meeting’s audio while you record",
    );
    const consent = settings.getByTestId("meetings-route-consent");
    await expect(consent).toHaveText(
      "Once you choose a cloud service, it gets the meeting’s audio while you record, with your name, your Words to know, the meeting’s folder name, and the names and other capitalised words in its note, calendar event and folder’s documents.",
    );
    expect((await bridge(window).settings()).device.transcriptionRoute).toBeNull();

    await route.selectOption("soniox");
    await expect(consent).toHaveText(
      "Audio goes to Soniox while you record, with your name, your Words to know, the meeting’s folder name, and the names and other capitalised words in its note, calendar event and folder’s documents.",
    );
    await expect
      .poll(async () => (await bridge(window).settings()).device.transcriptionRoute)
      .toBe("soniox");
  } finally {
    await app.close();
  }
});

const MEETING_ROUTE_LINES = {
  en: {
    once: "Once you choose a cloud service, it gets the meeting’s audio while you record, with your name, your Words to know, the meeting’s folder name, and the names and other capitalised words in its note, calendar event and folder’s documents.",
    sends:
      "Audio goes to Soniox while you record, with your name, your Words to know, the meeting’s folder name, and the names and other capitalised words in its note, calendar event and folder’s documents.",
    paused: "Paused: “Keep everything on this computer” is on.",
  },
  "zh-CN": {
    once: "选择云服务后，录音期间会议音频会发送给该服务，同时发送你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。",
    sends:
      "录音期间，音频会发送给 Soniox，同时发送你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。",
    paused: "已暂停：已开启“所有内容都留在这台电脑上”。",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`Settings › AI: Local mode pauses the Meeting transcription line instead of saying where the audio goes, and turning it off brings the line back (${language})`, async () => {
    const said = MEETING_ROUTE_LINES[language];
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await setLocalChatModel(window);
      await dismissChatSetup(window);
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setTranscriptionKey({ route: "soniox", apiKey: "soniox-a-test-key" });
      });
      const settings = await openSettings(window, "ai");
      await setLanguage(window, language);
      const row = settings.getByTestId("model-default-row-transcription");
      const route = row.getByTestId("meetings-route");
      const consent = row.getByTestId("meetings-route-consent");
      const localMode = (on: boolean) =>
        window.evaluate(
          (value) =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(value),
          on,
        );
      const fits = async (line: Locator) => {
        const fitsItsBox = await line.evaluate(
          (each) =>
            each.scrollWidth <= each.clientWidth &&
            each.scrollHeight <= each.clientHeight + 1 &&
            each.getBoundingClientRect().right <= document.documentElement.clientWidth &&
            document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        );
        expect(fitsItsBox).toBe(true);
      };

      // No service chosen: the line says what choosing one sends, and Local mode takes the choice away.
      await expect(consent).toHaveText(said.once);
      await localMode(true);
      await expect(consent).toHaveCount(0);
      await expect(row).not.toContainText(said.once);
      await localMode(false);
      await expect(consent).toHaveText(said.once);

      await route.selectOption("soniox");
      await expect(consent).toHaveText(said.sends);
      for (const [width, height] of [
        [1440, 900],
        [900, 720],
      ] as const) {
        await setWindowSize(app, window, width, height);
        await expect(consent).toHaveText(said.sends);
        await fits(consent);

        // Local mode: nothing is sent, so the line says it is paused and never names the service, on
        // this page and on Settings › Meetings. The choice itself is kept.
        await localMode(true);
        await expect(consent).toHaveText(said.paused);
        await expect(route).toHaveValue("local");
        await expect(row).not.toContainText("Soniox");
        await fits(consent);
        expect((await bridge(window).settings()).device.transcriptionRoute).toBe("soniox");
        const meetings = await showSettingsPage(window, "meetings");
        await expect(meetings.getByTestId("meetings-route-line")).toContainText(said.paused);
        await expect(meetings.getByTestId("meetings-route-line")).not.toContainText(said.sends);
        await showSettingsPage(window, "ai");

        await localMode(false);
        await expect(consent).toHaveText(said.sends);
        await expect(route).toHaveValue("soniox");
        await fits(consent);
      }
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`Try again keeps the focus as a retry fails again (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await saveOpenAiAsDefault(window);
      await dismissChatSetup(window);
      await controlReads(app, SERVICES, { failing: true });
      const meetings = (await settingsOnMeetings(window)).getByTestId("meetings-settings");
      const retry = meetings.getByTestId("meetings-route-problem-retry");
      await expect(retry).toBeVisible();

      // Focused, Try again disables itself while the retry runs, and that failing too gives it back
      // with the focus.
      await retry.focus();
      await controlReads(app, SERVICES, { failing: false, hold: 1 });
      await window.keyboard.press("Enter");
      await expect(retry).toBeDisabled();
      await controlReads(app, SERVICES, { settle: "reject" });
      await expect(retry).toBeEnabled();
      await expect(retry).toBeFocused();
      await expect(meetings.getByTestId("meetings-route-line")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test(`a read of the services that was overtaken changes nothing when it fails after a newer one has landed (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await saveOpenAiAsDefault(window);
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.updateSettings({ device: { transcriptionRoute: "openai" } });
      });
      await dismissChatSetup(window);

      // Meetings opens and its read, A, is held. Settings is closed and opened again, and the
      // read of this showing, B, lands. Then A fails, long after.
      await controlReads(app, SERVICES, { hold: 1 });
      await settingsOnMeetings(window);
      await closeSettingsDialog(window);
      const dialog = await settingsOnMeetings(window);
      const meetings = dialog.getByTestId("meetings-settings");
      const line = meetings.getByTestId("meetings-route-line");
      await expect(line).toContainText(
        translate(language, "meetings.route.cloudLine", { provider: "OpenAI" }),
      );
      await paints(window);
      const before = await meetings.boundingBox();

      await controlReads(app, SERVICES, { settle: "reject" });
      await paints(window);
      // The newer read stands: its list is drawn, nothing says a read failed, and nothing moved.
      await expect(line).toContainText(
        translate(language, "meetings.route.cloudLine", { provider: "OpenAI" }),
      );
      await expect(meetings.getByTestId("meetings-route-problem")).toHaveCount(0);
      expect(await meetings.boundingBox()).toEqual(before);
    } finally {
      await app.close();
    }
  });

  test(`a failed read stays with the view that asked: older reads landing with the list change neither its problem nor its Try again (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await saveOpenAiAsDefault(window);
      await dismissChatSetup(window);

      // Meetings opens and its read is held. Settings goes to Models, whose own read is the one
      // that fails.
      await controlReads(app, SERVICES, { hold: 1 });
      const dialog = await settingsOnMeetings(window);
      await controlReads(app, SERVICES, { failNext: 1 });
      await showSettingsPage(window, "ai");
      const models = dialog.getByTestId("ai-jobs");
      const problem = models.getByTestId("meetings-route-problem");
      const retry = models.getByTestId("meetings-route-problem-retry");
      await expect(problem).toContainText(translate(language, "setup.services.failed"));
      await expect(retry).toBeEnabled();

      // The older read lands with the list: the problem is the view's own, and stays.
      await controlReads(app, SERVICES, { settle: "resolveAll" });
      await paints(window);
      await expect(problem).toBeVisible();
      await expect(retry).toBeEnabled();

      // Try again reads for this view, and the problem goes.
      await pointAndClick(window, retry);
      await expect(problem).toHaveCount(0);
      await expect(models.getByTestId("meetings-route")).toBeEnabled();
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a view reads once for everything it shows, so its Try again brings back the line, the key rows and the alternatives together (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await saveOpenAiAsDefault(window);
      await window.evaluate(async (apiKey) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setTranscriptionKey({ route: "soniox", apiKey });
        await core.updateSettings({ device: { transcriptionRoute: "soniox" } });
      }, OWN_KEY);
      await dismissChatSetup(window);
      // The picker's own routes, without the services its foot sets up.
      const offered = (scope: Locator) =>
        scope.getByTestId("meetings-route").evaluate((select) =>
          [...(select as HTMLSelectElement).options]
            .map((each) => each.value)
            .filter((value) => !value.startsWith("set-up:"))
            .sort(),
        );

      // Every read of the list fails as Settings opens: Meetings says so once.
      await controlReads(app, SERVICES, { failing: true });
      const dialog = await settingsOnMeetings(window);
      const meetings = dialog.getByTestId("meetings-settings");
      const problem = meetings.getByTestId("meetings-route-problem");
      await expect(problem).toContainText(translate(language, "setup.services.failed"));
      // Settings › AI reads once for its page when it is first shown, and fails as well: its
      // picker offers the saved route, and Your providers lists no transcription key.
      await showSettingsPage(window, "ai");
      const models = dialog.getByTestId("ai-jobs");
      const modelsProblem = models.getByTestId("meetings-route-problem");
      await expect(modelsProblem).toBeVisible();
      await expect.poll(() => offered(models)).toEqual(["local", "soniox"]);
      await expect(sonioxRow(dialog)).toHaveCount(0);
      await showSettingsPage(window, "meetings");

      // The core is back, and the one Try again brings back all of Meetings.
      await controlReads(app, SERVICES, { failing: false });
      await pointAndClick(window, meetings.getByTestId("meetings-route-problem-retry"));
      await expect(problem).toHaveCount(0);
      await expect(meetings.getByTestId("meetings-route-line")).toContainText(
        translate(language, "meetings.route.cloudLine", { provider: "Soniox" }),
      );

      // Settings › AI read for itself, so its failure stands until it is tried again; its
      // Try again brings back the picker and the key row together.
      await showSettingsPage(window, "ai");
      await expect(modelsProblem).toBeVisible();
      await expect.poll(() => offered(models)).toEqual(["local", "soniox"]);
      await pointAndClick(window, models.getByTestId("meetings-route-problem-retry"));
      await expect(modelsProblem).toHaveCount(0);
      await expect.poll(() => offered(models)).toEqual(["local", "openai", "soniox"]);
      await expect(sonioxRow(dialog)).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test(`a key saved while newer reads come back without it shows as saved when the save lands (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      const first = await settingsOnModels(window);
      await first
        .getByTestId("model-default-row-transcription")
        .getByTestId("meetings-route")
        .selectOption("set-up:soniox");
      const form = first.getByTestId("transcription-key-form-soniox");
      await form.getByTestId("transcription-key-input").fill(OWN_KEY);

      // Use this is pressed and held before the core has the key; Models is closed and opened
      // again, and its newer reads say there is no key.
      await controlReads(app, "core:setTranscriptionKey", { hold: 1 });
      await form.getByTestId("transcription-key-save").click();
      await expect.poll(() => controlReads(app, "core:setTranscriptionKey", {})).toBe(1);
      await closeSettingsDialog(window);
      const again = await settingsOnModels(window);
      // With no model and no key kept yet, there is no Accounts and keys (#3645).
      await expect(again.getByTestId("ai-limits")).toBeVisible();
      await expect(sonioxRow(again)).toHaveCount(0);

      // The core keeps the key: Your providers lists it, though the reads that came back are
      // newer. The form went with Settings, so nothing was chosen.
      await controlReads(app, "core:setTranscriptionKey", { settle: "resolve" });
      await expect(sonioxRow(again)).toBeVisible();
      await expect(
        again.getByTestId("model-default-row-transcription").getByTestId("meetings-route"),
      ).toHaveValue("local");
    } finally {
      await app.close();
    }
  });

  test(`a key removed while newer reads still have it shows as removed when the removal lands (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await window.evaluate(async (apiKey) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setTranscriptionKey({ route: "soniox", apiKey });
      }, OWN_KEY);
      const first = await settingsOnModels(window);
      await expect(sonioxRow(first)).toBeVisible();

      // Remove key is pressed and held before the core has it; Models is closed and opened
      // again, and its newer reads still have the key.
      await controlReads(app, "core:removeTranscriptionKey", { hold: 1 });
      await sonioxRow(first).getByTestId("transcription-key-remove").click();
      await expect.poll(() => controlReads(app, "core:removeTranscriptionKey", {})).toBe(1);
      await closeSettingsDialog(window);
      const again = await settingsOnModels(window);
      await expect(sonioxRow(again)).toBeVisible();

      // The core forgets the key: its row goes.
      await controlReads(app, "core:removeTranscriptionKey", { settle: "resolve" });
      await expect(sonioxRow(again)).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a read the core answered before a removal changes nothing when it arrives after it (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await window.evaluate(async (apiKey) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setTranscriptionKey({ route: "soniox", apiKey });
      }, OWN_KEY);
      const first = await settingsOnModels(window);
      await expect(sonioxRow(first)).toBeVisible();
      await closeSettingsDialog(window);

      // Models is opened again: the core answers its reads with the key, and they are held.
      await controlReads(app, SERVICES, { hold: 50, after: true });
      const again = await settingsOnModels(window);
      const row = sonioxRow(again);
      await expect.poll(() => controlReads(app, SERVICES, {})).toBeGreaterThanOrEqual(1);
      await row.getByTestId("transcription-key-remove").click();
      await expect(row).toHaveCount(0);

      // The held answers, older than the removal, arrive: nothing changes.
      await controlReads(app, SERVICES, { settle: "resolveAll" });
      await paints(window);
      await expect(row).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

test("Settings › AI shows the active jobs editable in place", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    ollama: "http://127.0.0.1:9",
  });
  try {
    await setWindowSize(app, window, 1100, 900);
    await acceptPlainTextKeys(window);
    await setLocalChatModel(window);
    await dismissChatSetup(window);
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.setTranscriptionKey({ route: "soniox", apiKey: "soniox-test-key" });
      await core.updateSettings({ device: { transcriptionRoute: "soniox" } });
    });
    const settings = await openSettings(window, "ai");

    await expect(settings.getByTestId("model-default-chatModel")).toBeVisible();
    await expect(settings.getByTestId("model-default-quickTasksModel")).toHaveCount(0);
    await expect(settings.getByTestId("model-default-imageModel")).toHaveCount(0);
    await expect(settings.getByTestId("web-search-switch")).toHaveCount(0);

    // Meeting transcription, changed where it is shown: one line tall, as a field in its row.
    const meetings = settings.getByTestId("meetings-route");
    await expect(meetings).toHaveValue("soniox");
    expect((await meetings.boundingBox())?.height ?? 0).toBeLessThan(48);
    await meetings.selectOption("local");
    await expect
      .poll(async () => (await bridge(window).settings()).device.transcriptionRoute)
      .toBe("local");
  } finally {
    await app.close();
  }
});

test("Local mode offers only choices on this computer in Settings › AI, and nothing to set up (#3767)", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    ollama: "http://127.0.0.1:9",
  });
  try {
    await setWindowSize(app, window, 1100, 900);
    await acceptPlainTextKeys(window);
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.setLocalOnly(true);
    });
    await setLocalChatModel(window);
    const settings = await openSettings(window, "ai");
    await expect(settings.getByTestId("meetings-route").locator("option")).toHaveText([
      "On this computer",
    ]);
  } finally {
    await app.close();
  }
});
