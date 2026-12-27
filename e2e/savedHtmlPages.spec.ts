import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectDocumentStatus, openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  nameMind,
  newMind,
  openShareSheet,
  pointAndClick,
  removeDataFolder,
  savedPath,
  useOutputLocation as setOutputLocation,
  setWindowSize,
} from "./app";

/**
 * Saved HTML pages in the built app: a browser-saved page (#5152), an HTML file with hidden
 * elements (#5198), and a web page IncarnaMind itself exported all exercise `savedPage.ts` in both
 * the CommonJS main/worker bundle and the renderer's Document viewer. Each must reach Ready, be
 * searchable by its words, and open in the viewer.
 */

const BROWSER_SAVED_HTML = `<!DOCTYPE html>
<!-- saved from url=(0042)https://example.com/harbour-dredging-2026 -->
<html lang="en">
<head><meta charset="utf-8"><title>Harbour Dredging Report</title></head>
<body>
<nav>Navigation links: Home, Subscribe, Cookie Preferences, Careers, Contact Us</nav>
<article>
<h1>Harbour Dredging Report</h1>
<p>The port authority completed its spring survey of the outer channel after winter storms shifted gravel banks along the northern breakwater. Engineers measured depths across fourteen approach markers and confirmed safe clearance for coastal grain carriers entering on the morning flood tide.</p>
<p>Under the revised pelican berth allocation schedule, vessels drawing more than nine metres use the eastern basin while dredging barges clear silt from the inner turning circle before the autumn timber shipments begin.</p>
</article>
</body>
</html>
`;

const HIDDEN_ELEMENTS_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Breakwater Notes</title></head>
<body>
<main>
<h1>Breakwater Notes</h1>
<p>Public pier schedule for autumn maintenance crews.</p>
<div hidden>Secret hidden draft text that must stay out of sight.</div>
<button type="button" aria-controls="panel-specs" aria-expanded="false">Technical specs</button>
<div id="panel-specs" hidden>
<p>The breakwater caisson holds 4,820 tonnes of granite ballast.</p>
</div>
</main>
</body>
</html>
`;

let dataDir: string;
let sources: string;
let out: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  out = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(out);
});

test("browser-saved HTML, HTML with hidden elements, and an IncarnaMind-exported HTML page all index, search, and open in the viewer", async () => {
  const browserSaved = join(sources, "Harbour Dredging Report.html");
  const hiddenElements = join(sources, "Breakwater Notes.html");
  await writeFile(browserSaved, BROWSER_SAVED_HTML);
  await writeFile(hiddenElements, HIDDEN_ELEMENTS_HTML);

  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 820);
    await dismissChatSetup(window);
    await setOutputLocation(window, out);

    // Export a Note as an IncarnaMind shared web page, then re-add it beside the other two HTML files.
    await newMind(window);
    await nameMind(window, "Lighthouse");
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type("The lighthouse lantern uses a Fresnel lens at Cape North.");
    await openShareSheet(window);
    const sheet = window.getByTestId("share-dialog");
    await pointAndClick(window, sheet.getByTestId("share-save"));
    await expect(sheet).toBeHidden();
    const exportedHtml = await savedPath(window, "Lighthouse.html");

    await window
      .getByTestId("add-documents-input")
      .setInputFiles([browserSaved, hiddenElements, exportedHtml]);

    const cases = [
      {
        name: "Harbour Dredging Report",
        query: "pelican berth allocation",
        viewerText: "pelican berth allocation",
        omittedText: "Navigation links: Home",
      },
      {
        name: "Breakwater Notes",
        query: "granite ballast",
        viewerText: "4,820 tonnes of granite ballast",
        omittedText: "Secret hidden draft text",
      },
      {
        name: "Lighthouse",
        query: "Fresnel lens",
        viewerText: "Fresnel lens at Cape North",
        omittedText: null,
      },
    ] as const;

    for (const item of cases) {
      await expectDocumentStatus(window, item.name, "ready", { timeout: 30_000 });
    }

    for (const item of cases) {
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.getByTestId("palette-search").fill(item.query);
      const hit = window
        .getByTestId("palette")
        .locator('[data-testid="palette-item"][data-kind="passage"]')
        .filter({ hasText: item.name });
      await expect(hit.first()).toBeVisible({ timeout: 15_000 });
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("palette")).toBeHidden();

      await openDocumentFromAll(window, item.name);
      const viewer = window.getByTestId("viewer");
      await expect(viewer).toBeVisible();
      await expect(viewer).toContainText(item.viewerText);
      if (item.omittedText) {
        await expect(viewer).not.toContainText(item.omittedText);
      }
    }
  } finally {
    await app.close();
  }
});
