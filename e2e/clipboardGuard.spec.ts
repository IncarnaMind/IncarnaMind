import { expect, test } from "@playwright/test";
import { createDataFolder, launchApp, newMind, removeDataFolder } from "./app";
import { guardClipboard } from "./clipboardGuard";

const TYPED = "Timber leaves on Tuesdays.";
const KEPT = "Copied by a person.";

// protects=a spec run on a person's computer leaves what they copied, for a Copy button, execCommand and the copy and cut keys, before and after the page loads again; fails_when=any of them writes the computer's clipboard while the guard is on; no_claim=a press on the page's keyboard, which skips the test.
test("a guarded app leaves the computer's clipboard as it was, whatever is copied in it", async () => {
  const dataDir = await createDataFolder();
  const { app, window } = await launchApp(dataDir);
  try {
    const evaluate = app.evaluate.bind(app);
    const held = () => evaluate(({ clipboard }) => clipboard.readText());
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type(TYPED);
    await editor.press("ControlOrMeta+a");
    await editor.press("ControlOrMeta+c");
    await expect.poll(held).toContain(TYPED);

    await evaluate(({ clipboard }, text) => clipboard.writeText(text), KEPT);
    await guardClipboard(app, true);
    const copyEveryWay = async () => {
      await editor.press("ControlOrMeta+a");
      await editor.press("ControlOrMeta+c");
      await editor.press("ControlOrMeta+x");
      await editor.press("Control+Insert");
      await editor.press("Shift+Delete");
      await window.evaluate(async (text) => {
        document.execCommand("copy");
        await navigator.clipboard.writeText(text);
      }, TYPED);
      await expect(editor).toContainText(TYPED);
      expect(await held()).toBe(KEPT);
    };
    await copyEveryWay();
    await window.reload();
    await expect(editor).toContainText(TYPED);
    await editor.click();
    await copyEveryWay();
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
  }
});
