import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { docxOf } from "../../tests/helpers/office";
import { openAll, openFromAllByKey, searchAll } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  openDocumentAt,
  removeDataFolder,
  setWindowSize,
  writeNote,
} from "../app";
import { installProgram, programAt } from "../program";

async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

test("a repeated ask stays responsive at maximum zoom", async () => {
  test.setTimeout(120_000);
  const info = test.info();
  const assets = join(process.cwd(), "out/renderer/assets");
  for (const prefix of ["OwnAsk-", "Workspace-", "checkComments-"]) {
    const asset = (await readdir(assets)).find(
      (name) => name.startsWith(prefix) && name.endsWith(".js"),
    );
    if (asset)
      await writeFile(info.outputPath(`${prefix}bundle.js`), await readFile(join(assets, asset)));
  }
  const folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
  const [data = "", home = "", bin = "", files = ""] = folders;
  await installProgram(
    programAt(bin, "claude"),
    join(process.cwd(), "e2e/fixtures/fakeClaudeCode.mjs"),
  );
  const word = join(files, "Harbour Word.docx");
  await writeFile(word, docxOf([{ text: "The harbour carried 412 passengers in June." }]));
  await writeFile(join(bin, "mode"), "ask-twenty");
  const { app, window } = await launchApp(data, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    switches: ["--force-device-scale-factor=1"],
  });
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await addDocuments(window, [word]);
    const folderId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return folder.id;
    });
    const note = await writeNote(
      window,
      "Ferry plans",
      [{ text: "The ferry is late most days." }],
      { folderId },
    );
    await openAll(window);
    await searchAll(window, "Ferry plans");
    await openFromAllByKey(window, `mind:${note}`);
    await openDocumentAt(window, { documentId: await documentIdOf(window, "Harbour Word") });
    await openFromAllByKey(window, `mind:${note}`);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const card = window.getByTestId("own-ask-card").filter({ visible: true });
    const ask = async () => {
      await group.getByTestId("note-ask-input").click();
      await window.keyboard.type("Check the ferry plans");
      await window.keyboard.press("Enter");
      await card.waitFor({ state: "visible", timeout: 30_000 });
    };
    await ask();
    await card.getByTestId("own-ask-deny").click();
    await card.waitFor({ state: "hidden" });
    await ask();
    await window.screenshot({ path: info.outputPath("ask-before-zoom.png") });
    const layouts: string[] = [];
    window.on("console", (message) => {
      if (/^AUDIT_(LAYOUT|MUTATION) /.test(message.text())) layouts.push(message.text());
    });
    await window.evaluate(() => {
      const oldRect = Element.prototype.getBoundingClientRect;
      const oldRanges = Range.prototype.getClientRects;
      let count = 0;
      const record = () => {
        count += 1;
        if (count < 20 || (count <= 100_000 && count % 1_000 === 0))
          console.log(`AUDIT_LAYOUT ${count} ${new Error().stack}`);
      };
      Element.prototype.getBoundingClientRect = function () {
        record();
        return oldRect.call(this);
      };
      Range.prototype.getClientRects = function () {
        record();
        return oldRanges.call(this);
      };
      let mutations = 0;
      new MutationObserver((records) => {
        for (const change of records) {
          const target = change.target;
          if (
            !(target instanceof HTMLElement) ||
            !target.matches(".own-ask-answers, .undo-pill-place")
          )
            continue;
          mutations += 1;
          if (mutations <= 100)
            console.log(
              `AUDIT_MUTATION ${mutations} ${target.className} ${change.oldValue} => ${target.getAttribute("style")}`,
            );
        }
      }).observe(document.body, {
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        attributeFilter: ["style"],
      });
    });
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.start");
    const browserWindow = await app.browserWindow(window);
    const id = await browserWindow.evaluate((win) => win.id);
    await app.evaluate(({ BrowserWindow, Menu }, windowId) => {
      const win = BrowserWindow.fromId(windowId);
      const increase = Menu.getApplicationMenu()?.getMenuItemById("view.zoomIn");
      if (!win || !increase) throw new Error("The app's zoom menu is unavailable.");
      for (let step = 0; step < 18; step++) increase.click(undefined, win, win.webContents);
    }, id);
    const responsive = await within(
      window.evaluate(() => ({ width: innerWidth, height: innerHeight })),
      8_000,
    );
    const profile = await within(cdp.send("Profiler.stop"), 8_000);
    await writeFile(
      info.outputPath("ask-zoom-profile.json"),
      JSON.stringify({ responsive, profile, layouts }),
    );
    expect(
      responsive,
      "The Note stops responding after the ask is opened and the app is zoomed.",
    ).not.toBeNull();
  } finally {
    await within(app.close(), 5_000);
    await Promise.all(folders.map(removeDataFolder));
  }
});
