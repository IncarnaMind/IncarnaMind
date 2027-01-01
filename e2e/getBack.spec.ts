import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import { allItem, fromFolderMenu, openAll, openFolderInAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  pointAndClick,
  removeDataFolder,
  runFromPalette,
  setLanguage,
} from "./app";

const quote = "Spring tides happen at new moon and at full moon.";

for (const language of ["en", "zh-CN"] as const) {
  test(`restore a Folder and a Note's Checkpoint (${language})`, async () => {
    test.setTimeout(120_000);
    const data = await createDataFolder();
    const source = await createDataFolder();
    const home = await createDataFolder();
    const path = join(source, "Tides.pdf");
    await writeFile(path, buildPdf([{ lines: [quote] }]));
    const { app, window } = await launchApp(data, { home });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await addDocuments(window, [path]);
      const bridge = await coreOf(window);
      const made = await bridge.evaluate(async (core) => {
        const folder = await core.createLibraryGroup({ name: "Tides folder", description: "" });
        const document = (await core.listDocuments())[0];
        if (!document) throw new Error("No PDF");
        await core.assignDocumentGroup(document.id, folder.id);
        const mind = await core.createMind({ title: "Tides note", folderId: folder.id });
        return { mind, document };
      });
      await openFolderInAll(window, "Tides folder");
      await pointAndClick(window, allItem(window, "Tides note").getByTestId("all-open"));
      const editor = window.getByTestId("mind-editor").first();
      await editor.evaluate(
        (dom, attrs) => {
          (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, {
            type: "paragraph",
            content: [
              { type: "text", text: attrs.quote },
              { type: "citation", attrs },
            ],
          });
        },
        {
          passageId: "tides-page",
          documentId: made.document.id,
          documentName: made.document.name,
          contentHash: made.document.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote,
          check: "found",
          checkReason: null,
        },
      );
      await expect(editor.getByTestId("citation-chip")).toBeVisible();
      await bridge.evaluate((core, id) => core.saveCheckpoint(id, "export"), made.mind.id);
      await editor.click();
      await window.keyboard.press("End");
      await window.keyboard.press("Enter");
      await window.keyboard.type("Later words remain.");
      await expect(editor).toContainText("Later words remain.");
      await openFolderInAll(window, "Tides folder");
      await fromFolderMenu(window, "folder.delete");
      await openAll(window);
      const head = window.getByTestId("deleted-heading");
      if ((await head.getAttribute("aria-expanded")) === "false") await pointAndClick(window, head);
      const row = window.getByTestId("deleted-item").filter({
        has: window.getByTestId("deleted-name").filter({ hasText: /^Tides folder$/ }),
      });
      await pointAndClick(window, row.getByTestId("deleted-restore"));
      await openFolderInAll(window, "Tides folder");
      await pointAndClick(window, allItem(window, "Tides note").getByTestId("all-open"));
      await expect(editor).toContainText("Later words remain.");
      await pointAndClick(window, editor.getByTestId("citation-chip"));
      await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
      await expect(window.getByTestId("pdf-page-number")).toHaveValue("1");
      await runFromPalette(window, translate(language, "versions.command"));
      const version = window
        .getByTestId("version-row")
        .filter({ hasText: translate(language, "versions.actor.export.word") })
        .first();
      await pointAndClick(window, version.locator("button.version-row"));
      await pointAndClick(window, window.getByTestId("version-bar-put-back"));
      await expect(editor).not.toContainText("Later words remain.");
      await expect(editor).toContainText(quote);
      await expect(editor.getByTestId("citation-chip")).toBeVisible();
      await pointAndClick(window, window.getByTestId("undo-action"));
      await expect(editor).toContainText("Later words remain.");
      await expect(editor.getByTestId("citation-chip")).toBeVisible();
    } finally {
      await app.close();
      await removeDataFolder(data);
      await removeDataFolder(source);
      await removeDataFolder(home);
    }
  });
}
