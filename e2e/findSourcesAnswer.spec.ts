import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type SourceServices, startSourceServices } from "../tests/helpers/sourceServices";
import {
  assistantAnswers,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  openSteps,
  removeDataFolder,
  useLocalChatModel,
} from "./app";

// Belongs in List 2 (#4257): split from e2e/findSources.spec.ts during #4256 because it tests
// the old assistant Answer engine's built-in find_sources tool card ("Show results").

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let services: SourceServices;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  services = await startSourceServices();
});
test.afterEach(async () => {
  await services.close();
  await removeDataFolder(dataDir);
});

async function allowProviders(
  window: Page,
  names: readonly string[],
  sends: string,
): Promise<void> {
  const consent = window.getByTestId("consent-dialog");
  for (const name of names) {
    await expect(consent).toBeVisible();
    await expect(consent).toContainText(name);
    await expect(consent).toContainText(sends);
    await window.getByTestId("consent-allow").click();
  }
}

test("an Answer asked to find papers searches the providers, and Show results opens them in All to add", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    sources: services.url,
    assistantPanel: true,
  });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  try {
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.press("ControlOrMeta+j");
    await window.keyboard.type("Find papers since 2021 on CRISPR off-target detection");
    await window.keyboard.press("Enter");

    await allowProviders(
      window,
      ["OpenAlex", "arXiv", "PubMed"],
      "What you or an Answer search for: the words and filters, such as years",
    );
    const answer = assistantAnswers(window).last();
    await expect(answer).toHaveAttribute("data-status", "done", { timeout: 15_000 });
    await expect(answer).toContainText("I found these papers:");
    const call = (await openSteps(window, answer)).getByTestId("answer-sources-call");
    await expect(call).toContainText("Found sources for “CRISPR off-target detection”");
    await expect(call).toContainText("9 found");
    if (SCREENSHOTS)
      await window.screenshot({ path: join(SCREENSHOTS, "find-sources-answer-en.png") });

    // The same results, in All: nothing is sent again.
    const sent = services.requests.length;
    await call.getByTestId("answer-sources-show").click();
    const panel = window.getByTestId("find-sources");
    await expect(panel.getByTestId("find-sources-count")).toHaveText("9 results");
    await expect(panel.getByTestId("find-sources-query")).toHaveValue(
      "CRISPR off-target detection",
    );
    await expect(panel.getByTestId("find-sources-since")).toHaveValue("2021");
    expect(services.requests).toHaveLength(sent);
    // The Mind stays open in its tab beside All.
    await expect(window.getByTestId("mind-tab")).toHaveCount(1);
  } finally {
    await app.close();
  }
});
