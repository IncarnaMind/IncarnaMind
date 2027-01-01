import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  removeDataFolder,
  setLanguage,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

for (const language of ["en", "zh-CN"] as const) {
  test(`A signed-out Codex says why a request did not go (${language})`, async () => {
    const data = await createDataFolder();
    const home = await realpath(await createDataFolder());
    const bin = await realpath(await createDataFolder());
    const apps = await realpath(await createDataFolder());
    const mode = join(bin, "mode");
    await installProgram(programAt(bin, "codex"), join(__dirname, "fixtures", "fakeCodex.mjs"));
    await writeFile(mode, "signed-out");
    const { app, window } = await launchApp(data, {
      home,
      agentApps: [apps],
      ownCodex: programAt(bin, "codex"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: mode },
    });
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setOwnAiProgram("codex", true);
      });
      const mindId = await writeNote(window, "Harbour notes", [{ text: "The ferry is late." }]);
      await openFromAllByKey(window, `mind:${mindId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
      const input = window.getByTestId("note-ask-input");
      await input.fill("Summarize this note.");
      await input.press("Enter");
      const problem = window.getByTestId("note-ask-problem").first();
      await expect(problem).toContainText(
        translate(language, "noteAsk.problem.signed-out", { agent: "Codex" }),
      );
      await expect(input).toHaveValue("Summarize this note.");
      if (language === "en") {
        const picture = test.info().outputPath("codex-signed-out.png");
        await window.screenshot({ path: picture, animations: "disabled" });
        await test.info().attach("Codex signed out", { path: picture, contentType: "image/png" });
      }
    } finally {
      await app.close();
      for (const folder of [data, home, bin, apps]) await removeDataFolder(folder);
    }
  });
}
