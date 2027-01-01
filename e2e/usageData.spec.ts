import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { COMMON_FIELDS, SENDER_FIELDS, USAGE_EVENTS } from "../src/core/usageEvents";
import { expectNoteCount } from "./all";
import {
  closeSettings,
  createDataFolder,
  examplesMenu,
  flushUsageData,
  launchApp,
  leaveFirstOpen,
  newMind,
  openExample,
  openPrivacySettings,
  pointAndClick,
  removeDataFolder,
  type SentEvent,
  showSettingsPage,
  startFakePostHog,
  urlsOpened,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

const USAGE_DATA_DETAILS =
  "https://github.com/IncarnaMind/IncarnaMind/blob/main/docs/privacy.md#usage-data";

type FakePostHog = Awaited<ReturnType<typeof startFakePostHog>>;

let dataDir: string;
/** A home folder for the app, so nothing it writes there is the User's. */
let home: string;
let binDir: string;
let scenarioDir: string;
let posthog: FakePostHog;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
  posthog = await startFakePostHog();
});
test.afterEach(async () => {
  await posthog.close();
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

/** Each event holds exactly its declared fields, the common ones and PostHog's own, and nothing of the User's. */
function expectOnlyDeclared(events: readonly SentEvent[]) {
  for (const sent of events) {
    const declared = USAGE_EVENTS[sent.event as keyof typeof USAGE_EVENTS];
    expect(declared, sent.event).toBeDefined();
    expect(Object.keys(sent.properties).sort()).toEqual(
      [...Object.keys(declared), ...Object.keys(COMMON_FIELDS), ...SENDER_FIELDS].sort(),
    );
    expect(sent.properties).toMatchObject({ $ip: "0.0.0.0", $process_person_profile: false });
  }
  expect(JSON.stringify(events)).not.toContain(dataDir);
}

/** Asks a failing request, then a real one on the User's own AI: only the reply that lands counts. */
async function askOwnQuestion(window: Page, card: Locator): Promise<void> {
  await writeOwnAiScenario(scenarioDir, { mode: "service-error" });
  const input = window.getByTestId("note-ask-input");
  await expect(input).toBeVisible();
  const mindId = await window.evaluate(
    () =>
      document
        .querySelector<HTMLElement>(
          '[data-testid="tab-group"][data-focused] [data-testid="mind-pane"]',
        )
        ?.getAttribute("data-mind-id") ??
      document
        .querySelector<HTMLElement>('[data-testid="mind-pane"]')
        ?.getAttribute("data-mind-id") ??
      null,
  );
  await input.click();
  await input.fill("Send a failing reply");
  await input.press("Enter");
  await expect
    .poll(
      () =>
        window.evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const convId = id ? await core.latestNoteConversation(id) : null;
          if (!convId) return "none";
          return (await core.noteConversation(convId)).at(-1)?.outcome ?? "none";
        }, mindId),
      { timeout: 30_000 },
    )
    .toBe("failed");
  await expect(card).toBeHidden();
  await rm(join(scenarioDir, "scenario.json"), { force: true });
  await askNoteOwnAi(window, "Where does tea come from?");
  await expect(card).toBeHidden();
  await leaveFirstOpen(window);
}

const releaseOptions = (ownAi: string) => ({
  home,
  ownAi,
  extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  usageData: { host: posthog.host },
  examples: true,
});

test("a release build asks after the first own-AI reply to the User's own request, sends nothing when declined, and only what is declared once allowed", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, releaseOptions(shim));
  await openExample(window);

  // A first run asks nothing before the example, nor does a request that fails.
  const card = window.getByTestId("usage-data-card");
  await expect(window.getByTestId("example-line")).toBeVisible();
  await expect(card).toBeHidden();
  await connectOwnAiStandIn(window);
  await askOwnQuestion(window, card);

  // Asked in the sidebar, under Get started, with what is sent in place.
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-tester", "false");
  await expect(card).toContainText("Help improve IncarnaMind?");
  await expect(window.getByTestId("usage-data-examples")).toBeHidden();
  await card.getByTestId("usage-data-what").click();
  await expect(card.getByTestId("usage-data-examples")).toContainText(
    "Call help was asked with a cloud model from Anthropic",
  );
  await expect(card).toContainText("Change it any time in Settings → Privacy.");
  await pointAndClick(window, card.getByRole("link", { name: "See every event" }));
  await expect.poll(() => urlsOpened(app)).toEqual([USAGE_DATA_DETAILS]);
  const sendBox = await card.getByTestId("usage-data-send").boundingBox();
  const declineBox = await card.getByTestId("usage-data-decline").boundingBox();
  expect(sendBox?.width).toBeCloseTo(declineBox?.width ?? 0, 0);

  // Declined: nothing is sent, whatever the User does.
  await card.getByTestId("usage-data-decline").click();
  await expect(card).toBeHidden();
  const privacy = await openPrivacySettings(window);
  await expect(privacy).toContainText("collects usage data only if you agree");
  const row = privacy.locator('[data-testid="network-traffic-item"][data-traffic-id="usage-data"]');
  await expect(row).toContainText("PostHog (127.0.0.1)");
  const usageSwitch = row.getByTestId("usage-data-switch");
  await expect(usageSwitch).not.toBeChecked();
  await flushUsageData(app);
  expect(posthog.requests).toEqual([]);
  await app.close();

  // Asked once: not again, even after another reply.
  const second = await launchApp(dataDir, releaseOptions(shim));
  await expectNoteCount(second.window, 1);
  await askNoteOwnAi(second.window, "Where does tea come from?");
  await expect(second.window.getByTestId("usage-data-card")).toBeHidden();
  await flushUsageData(second.app);
  expect(posthog.requests).toEqual([]);

  // Turned on in Settings → Privacy: events arrive, holding only what is declared.
  const reopened = await openPrivacySettings(second.window);
  const switchAgain = reopened.getByTestId("usage-data-switch");
  await switchAgain.check();
  await expect(switchAgain).toBeChecked();
  await pointAndClick(
    second.window,
    reopened.locator('[data-traffic-id="usage-data"]').getByRole("link"),
  );
  await expect.poll(async () => (await urlsOpened(second.app)).at(-1)).toBe(USAGE_DATA_DETAILS);
  await showSettingsPage(second.window, "ai");
  await expect
    .poll(() => posthog.events().map((each) => each.event), { timeout: 10_000 })
    .toContain("settings_page_viewed");
  expect(posthog.requests.every((each) => each.path === "/batch/")).toBe(true);
  const viewed = posthog.events().find((each) => each.event === "settings_page_viewed");
  expect(viewed?.properties).toMatchObject({ page: "ai", build: "release" });
  expectOnlyDeclared(posthog.events());

  // Resetting the install ID: later events carry a new one.
  await showSettingsPage(second.window, "privacy");
  const before = viewed?.distinct_id;
  await second.window.getByTestId("usage-data-reset-id").click();
  await showSettingsPage(second.window, "general");
  await expect
    .poll(() => posthog.events().at(-1)?.distinct_id, { timeout: 10_000 })
    .not.toBe(before);

  // Turned off: nothing more is sent.
  await showSettingsPage(second.window, "privacy");
  await expect.poll(() => posthog.events().at(-1)?.properties).toMatchObject({ page: "privacy" });
  const sent = posthog.events().length;
  await second.window.getByTestId("usage-data-switch").uncheck();
  await showSettingsPage(second.window, "ai");
  await closeSettings(second.window);
  await newMind(second.window);
  await flushUsageData(second.app);
  expect(posthog.events()).toHaveLength(sent);
  await second.app.close();
});

test("a release waits for the first open: while it goes on the card comes at the next launch (#123)", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  const first = await launchApp(dataDir, releaseOptions(shim));
  await openExample(first.window);
  await connectOwnAiStandIn(first.window);
  await askNoteOwnAi(first.window, "Where does tea come from?");
  await expect(first.window.getByTestId("example-line")).toBeVisible();
  await expect(first.window.getByTestId("usage-data-card")).toBeHidden();
  await flushUsageData(first.app);
  expect(posthog.requests).toEqual([]);
  await first.app.close();

  const again = await launchApp(dataDir, releaseOptions(shim));
  await expect(again.window.getByTestId("usage-data-card")).toBeVisible();
  await again.app.close();
});

test("nothing is sent or kept to send before Send; after it, an example opened carries its group only", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, releaseOptions(shim));
  const card = window.getByTestId("usage-data-card");

  // An example opened before the question: its event is neither sent nor kept.
  const examples = await examplesMenu(window);
  await pointAndClick(window, examples.locator('[data-group="meetings"]'));
  await expectNoteCount(window, 2);
  await connectOwnAiStandIn(window);
  await askOwnQuestion(window, card);
  await expect(card).toBeVisible();
  await flushUsageData(app);
  expect(posthog.requests).toEqual([]);

  await card.getByTestId("usage-data-send").click();
  await expect(card).toBeHidden();
  await leaveFirstOpen(window);
  await pointAndClick(
    window,
    (await examplesMenu(window)).locator(
      '[data-testid="example-more-link"][data-group="contracts"]',
    ),
  );
  await expect
    .poll(() => posthog.events().map((each) => each.event), { timeout: 10_000 })
    .toContain("example_opened");
  await flushUsageData(app);
  const opened = posthog.events().filter((each) => each.event === "example_opened");
  expect(opened).toHaveLength(1);
  expect(opened[0]?.properties).toMatchObject({ group: "contracts" });
  expectOnlyDeclared(posthog.events());
  await app.close();
});

test("a test build says so from the first run, in the sidebar, with the switch, and stops at once when it is turned off", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    usageData: { host: posthog.host, testerBuild: true },
    examples: true,
  });
  await assertNoBuiltInChatModel(window);
  await openExample(window);

  const card = window.getByTestId("usage-data-card");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-tester", "true");
  await expect(card).toContainText("This test version sends usage data");
  const usageSwitch = card.getByTestId("usage-data-switch");
  await expect(usageSwitch).toBeChecked();
  await card.getByTestId("usage-data-what").click();
  await expect(card.getByTestId("usage-data-examples")).toBeVisible();
  // On by default, as testers agree when they join: the app's opening is sent.
  await expect
    .poll(() => posthog.events().map((each) => each.event), { timeout: 10_000 })
    .toContain("app_opened");
  expect(posthog.events()[0]?.properties).toMatchObject({ build: "tester" });
  expectOnlyDeclared(posthog.events());

  // Turned off in the notice: nothing more is sent, and the notice stays until hidden.
  await flushUsageData(app);
  const sent = posthog.events().length;
  await usageSwitch.uncheck();
  await expect(usageSwitch).not.toBeChecked();
  await expect(card).toBeVisible();
  const privacy = await openPrivacySettings(window);
  const row = privacy.locator('[data-traffic-id="usage-data"]');
  await expect(row.getByTestId("usage-data-switch")).not.toBeChecked();
  await expect(row).toContainText("this test version");
  await closeSettings(window);
  await card.getByTestId("usage-data-hide").click();
  await expect(card).toBeHidden();
  await flushUsageData(app);
  expect(posthog.events()).toHaveLength(sent);
  await app.close();

  const again = await launchApp(dataDir, {
    home,
    usageData: { host: posthog.host, testerBuild: true },
    examples: true,
  });
  await expect(again.window.getByTestId("example-line")).toBeVisible();
  await expect(again.window.getByTestId("usage-data-card")).toBeHidden();
  await again.app.close();
});
