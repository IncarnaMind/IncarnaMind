import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  noteCheck,
  openKestrelNote,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { assertNoBuiltInChatModel, installAcpDryRunShim } from "./ownAiStandIn";

/*
 * The Note's Check on a program that runs no background Check (#4343): with only Antigravity ticked
 * as the User's own AI (the scripted ACP stand-in, no model, no keys), one press asks in the Note's
 * conversation, as a typed whole-Note Check does. The request shows there, the button reads as
 * checking while the turn runs, and the Note ends checked.
 */

const FERRY = "The 07:40 crossing leaves from Pier 2.";
const OFFICE = "The harbour office opens at 08:00 on weekdays.";

let dataDir: string;
let sources: string;
let ownBin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, ownBin]) await removeDataFolder(folder);
});

const core = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

test("with only Antigravity ticked, the Note's Check asks in the Note's conversation and the Note ends checked (#4343)", async () => {
  test.setTimeout(180_000);
  const doc = join(sources, "Harbour.md");
  await writeFile(doc, `# Harbour\n\n${FERRY}\n\n${OFFICE}\n`);
  const agy = await installAcpDryRunShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    const bridge = await core(window);
    const folderId = await bridge.evaluate(async (incarnamind, file) => {
      const folder = await incarnamind.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await incarnamind.addDocuments([file], { groupId: folder.id });
      await incarnamind.setOwnAiProgram("antigravity", true);
      return folder.id;
    }, doc);
    await expectReadyDocuments(window, 1);
    const mindId = await writeNote(window, "Harbour notes", [{ text: FERRY }, { text: OFFICE }], {
      folderId,
    });
    await openKestrelNote(window, mindId);

    await window.evaluate(() => {
      const seen: string[] = [];
      (globalThis as unknown as { checkStatesSeen: string[] }).checkStatesSeen = seen;
      const note = () =>
        document.querySelector('[data-testid="note-check-place"] [data-testid="note-check"]');
      new MutationObserver(() => {
        const state = note()?.getAttribute("data-state") ?? "none";
        if (seen.at(-1) !== state) seen.push(state);
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await checkNote(window);

    const shown = async (name: string) => {
      await motionSettled(window);
      await test.info().attach(name, { body: await window.screenshot(), contentType: "image/png" });
      const card = window.getByTestId("check-card");
      const words = (await card.isVisible()) ? await card.innerText() : "(no check card)";
      await test.info().attach(`${name} card`, { body: words, contentType: "text/plain" });
    };
    await expect
      .poll(
        async () =>
          (await window.getByTestId("check-card").isVisible()) ||
          (await noteCheck(window).getAttribute("data-state")) !== "check",
      )
      .toBe(true);
    await shown("after the press");

    await expect(window.getByTestId("checks-asked")).toHaveCount(0);
    await expect(
      window.getByText("Check this note against my Documents.", { exact: true }).first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => (await bridge.evaluate((c, id) => c.noteTurnsForMind(id), mindId)).length, {
        timeout: 15_000,
      })
      .toBe(1);
    await expect
      .poll(
        async () => {
          const [state] = await bridge.evaluate(
            (c, id) => c.checkStates([{ kind: "note", mindId: id }]),
            mindId,
          );
          return state ? `${state.kind} ${state.done}/${state.total}` : "none";
        },
        { timeout: 60_000 },
      )
      .toBe("checked 2/2");
    await expect(noteCheck(window)).toHaveAttribute("data-state", "checked");
    const seen = await window.evaluate(
      () => (globalThis as unknown as { checkStatesSeen: string[] }).checkStatesSeen,
    );
    expect(seen).toContain("checking");
    await shown("at the end");
  } finally {
    await app.close();
  }
});
