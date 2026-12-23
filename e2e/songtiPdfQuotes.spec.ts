import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { chinesePdf } from "../tests/helpers/chromiumPdf";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  openDocumentAt,
  removeDataFolder,
  setLanguage,
} from "./app";

// protects=#5023: a PDF printed with a Mac's Songti, whose font says ⼜ for every 口, is read and copied as the page shows it, and a quote and a highlight with 口 are drawn on the page; fails_when=the viewer's text holds ⼜ where Library text holds 口, so a mark is missing or the User copies ⼜
test("a PDF in a Mac's Songti is quoted, marked and copied with 口", async () => {
  const dataDir = await createDataFolder();
  const sources = await realpath(await createDataFolder());
  try {
    const path = join(sources, "通报.pdf");
    await writeFile(path, chinesePdf("港⼜出⼜货值增加。", "AAAAAA+STSongti-SC-Regular"));
    const { window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await setLanguage(window, "zh-CN");
    await addDocuments(window, [path]);
    await expectReadyDocuments(window, 1);
    const cited = await (await coreOf(window)).evaluate(async (core) => {
      const [document] = await core.listDocuments();
      if (!document) throw new Error("The file wasn't added.");
      const documentId = document.id;
      await core.createAnnotation({
        documentId,
        parts: [{ unit: 1, text: "港口" }],
        colour: "yellow",
      });
      const parts = [{ unit: 1, text: "出口货值" }];
      return { documentId, citation: await core.citeSelection({ documentId, parts }) };
    });
    expect(cited.citation).toMatchObject({ check: "found", pageFrom: 1 });
    await openDocumentAt(window, {
      documentId: cited.documentId,
      pageFrom: 1,
      pageTo: 1,
      quote: cited.citation.quote,
    });
    const page = window.getByTestId("viewer").locator('[data-page-number="1"]');
    await expect(page.locator("[data-quote-highlight]")).toHaveText(["出口货值"]);
    await expect(page.locator(".annotation-highlight")).toHaveText(["港口"]);
    await expect(page.locator(".textLayer")).toHaveText("港口出口货值增加。");
  } finally {
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
  }
});
