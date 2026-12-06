import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { buildPdf } from "../tests/helpers/pdf";
import { plainDeck } from "../tests/helpers/pptx";
import { documentInAll, openAll } from "./all";
import {
  checkAssistantWrites,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  openDocumentAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useLocalChatModel,
} from "./app";
import { callTool, connectCanvasAgent } from "./canvases";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * A deck an agent made and handed over (#3412): each version's check is kept with that version of
 * the file (#4170), no Note made, and the file's own Check says how it went. The
 * scripted model (src/main/fakeChat/) finds a claim contradicted when it shares three words with a
 * Document's line and has a number the line doesn't. Set INCARNAMIND_SCREENSHOTS to a folder to also
 * save stills there.
 */

let dataDir: string;
let home: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(sources);
});

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const TIDES = buildPdf([
  {
    lines: [
      "Harbour times",
      "Harbours publish the times of high water every 12 months.",
      "Spring tides happen at new moon and at full moon.",
    ],
  },
]);
const WRONG = "Harbours publish the times of high water every 6 months.";
const RIGHT = "Harbours publish the times of high water every 12 months.";
const SPRING = "Spring tides happen at new moon and at full moon.";

for (const language of ["en", "zh-CN"] as const) {
  test(`a deck an agent handed over twice (${language}): each version's check is kept with the file, and its Check says how it went`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir, { home, fakeChat: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    // A hand-over is checked as it lands only with this on (#3576).
    await checkAssistantWrites(window);
    try {
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      const tides = join(sources, "Tides.pdf");
      await writeFile(tides, TIDES);
      await window.evaluate(async (path) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addDocuments([
          path,
        ]);
      }, tides);
      await expectReadyDocuments(window, 1);
      const agent = await connectCanvasAgent(window);

      const deck = join(sources, "Harbour review.pptx");
      await writeFile(
        deck,
        plainDeck([{ title: "Harbour review" }, { lines: [WRONG] }, { lines: [SPRING] }]),
      );
      const first = await callTool<{ version: number; mindId: string; needLook: number }>(
        agent,
        "hand_over_file",
        { path: deck },
      );
      expect(first).toMatchObject({ version: 1, needLook: 1 });
      // The check is kept with the file's version, not in a Note: the deck opens as itself, and its
      // Check says what needs a look.
      expect(first.mindId.startsWith("file:")).toBe(true);
      await expect
        .poll(() =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await bridge.listMinds()).length;
          }),
        )
        .toBe(0);
      const documentId = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const listed = await bridge.listDocuments();
        return listed.find((each) => each.name.startsWith("Harbour review"))?.id ?? "";
      });
      expect(documentId).not.toBe("");
      await openDocumentAt(window, { documentId });
      const check = window.getByTestId("file-check").getByTestId("note-check");
      await expect(check).toHaveAttribute("data-state", "look");
      await shot(window, `handed-version-1-${language}`);
      await writeFile(
        deck,
        plainDeck([{ title: "Harbour review" }, { lines: [RIGHT] }, { lines: [SPRING] }]),
      );
      const second = await callTool<{ version: number; mindId: string; needLook: number }>(
        agent,
        "hand_over_file",
        { path: deck },
      );
      expect(second).toMatchObject({ version: 2, needLook: 0 });
      await agent.close();
      // Version 2 has a check of its own; still no Note, and the file is one item in All and one tab.
      expect(second.mindId).not.toBe(first.mindId);
      await expect
        .poll(() =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await bridge.listMinds()).length;
          }),
        )
        .toBe(0);
      await expect(window.getByTestId("document-tab")).toHaveCount(1);
      await expect(check).not.toHaveAttribute("data-state", "look");
      await shot(window, `handed-version-2-${language}`);
      await openAll(window);
      await expect(documentInAll(window, "Harbour review")).toHaveCount(1);
    } finally {
      await app.close();
    }
  });
}
