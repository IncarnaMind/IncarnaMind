import { copyFile, readFile, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { openDocumentBeside } from "./all";
import {
  addDocuments,
  capture,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

test("Document viewer controls in each format", async () => {
  test.setTimeout(180_000);
  const data = await createDataFolder();
  const sources = await createDataFolder();
  const bin = await createDataFolder();
  const ownAi = await installOwnAiDriverShim(bin);
  const article = await readFile(join(__dirname, "../tests/fixtures/web/article.html"));
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(article);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const pdf = join(sources, "Guide.pdf");
  const word = join(sources, "Review.docx");
  const sheet = join(sources, "Budget.xlsx");
  const transcript = join(sources, "Briefing.vtt");
  await writeFile(pdf, buildPdf([{ lines: ["The first guide for the harbour."] }]));
  await copyFile(join(__dirname, "../tests/fixtures/formats/Field Report.docx"), word);
  await copyFile(join(__dirname, "../tests/fixtures/formats/Field Station Budget.xlsx"), sheet);
  await writeFile(transcript, "WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nHarbour review.\n");
  const { app, window } = await launchApp(data, { web: port, ownAi });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await addDocuments(window, [pdf, word, sheet, transcript]);
    await window.getByTestId("plus-menu").click();
    await window.getByTestId("plus-more").click();
    await window.getByTestId("plus-add-web-page").click();
    const dialog = window.getByTestId("add-web-page-dialog");
    await dialog.getByTestId("add-web-page-addresses").fill(`http://127.0.0.1:${port}/tea`);
    await dialog.getByTestId("add-web-page-confirm").click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(async () =>
        window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await bridge.listDocuments()).some(
            (each) => each.name.includes("Tea") && each.status === "ready",
          );
        }),
      )
      .toBe(true);
    await newMind(window);

    const pdfDoc = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.listDocuments()).find((each) => each.name === "Guide");
    });
    if (!pdfDoc?.contentHash) throw new Error("The guide was not added.");
    const note = new Y.Doc();
    const para = new Y.XmlElement("paragraph");
    para.setAttribute("id", crypto.randomUUID());
    const cite = new Y.XmlElement("citation");
    cite.setAttribute("documentId", pdfDoc.id);
    cite.setAttribute("documentName", pdfDoc.name);
    cite.setAttribute("contentHash", pdfDoc.contentHash);
    cite.setAttribute("pageFrom", "1");
    cite.setAttribute("pageTo", "1");
    cite.setAttribute("quote", "The first guide for the harbour.");
    const text = new Y.XmlText();
    text.insert(0, "Harbour guide: ");
    para.insert(0, [text, cite]);
    note.getXmlFragment("blocks").insert(0, [para]);
    await window.evaluate(
      async (update) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const mind = await bridge.createMind({ title: "Harbour notes" });
        await bridge.applyMindUpdate(mind.id, new Uint8Array(update));
        await bridge.closeMind(mind.id);
      },
      Array.from(Y.encodeStateAsUpdate(note)),
    );
    await writeFile(pdf, buildPdf([{ lines: ["The updated harbour guide."] }]));
    const later = new Date(Date.now() + 5000);
    await utimes(pdf, later, later);
    await expect
      .poll(async () =>
        window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await bridge.listVersions({ kind: "document", id })).versions.length;
        }, pdfDoc.id),
      )
      .toBe(2);

    for (const [name, kind] of [
      ["Guide", "pdf"],
      ["Review", "word"],
      ["Budget", "spreadsheet"],
      ["Tea", "web"],
      ["Briefing", "transcript"],
    ] as const) {
      await openDocumentBeside(window, name);
      const viewer = window.getByTestId("viewer").last();
      await expect(viewer.getByTestId("viewer-header")).toBeVisible();
      if (kind === "pdf") {
        await expect(viewer.locator('[data-page-number="1"]')).toHaveAttribute(
          "data-drawn",
          "true",
        );
      } else if (kind === "word") {
        await expect(viewer.getByTestId("viewer-docx")).toHaveAttribute("data-rendered", "yes");
      } else if (kind === "spreadsheet") {
        await expect(viewer.getByTestId("viewer-sheet")).toBeVisible();
      } else if (kind === "web") {
        await expect(viewer.getByTestId("viewer-web-title")).toBeVisible();
      } else {
        await expect(viewer.getByTestId("transcript-find-button")).toBeVisible();
      }
      for (const language of ["en", "zh-CN"] as const) {
        await setLanguage(window, language);
        for (const width of [900, 1440]) {
          await setWindowSize(app, window, width, 800);
          await capture(window, `${kind}-${language}-${width}`);
        }
      }
    }
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 800);
    await openDocumentBeside(window, "Guide");
    const header = window.getByTestId("viewer-header").last();
    const area = header.getByTestId("viewer-area-select");
    if (await area.isVisible()) {
      await pointAndClick(window, area);
    } else {
      await pointAndClick(window, header.getByTestId("document-file-menu"));
      await pointAndClick(window, window.getByTestId("viewer-menu-area-select"));
    }
    await expect(area).toBeVisible();
    await expect(area).toHaveAttribute("aria-pressed", "true");
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const width of [900, 1440]) {
        await setWindowSize(app, window, width, 800);
        await expect(area).toBeVisible();
        await capture(window, `pdf-selecting-${language}-${width}`);
      }
    }
    await pointAndClick(window, area);
    if (await header.getByTestId("version-chip").isVisible()) {
      await pointAndClick(window, header.getByTestId("version-chip"));
    } else {
      await pointAndClick(window, header.getByTestId("document-file-menu"));
      await pointAndClick(window, window.getByTestId("document-versions"));
    }
    await pointAndClick(
      window,
      window.getByTestId("version-row").last().locator("button.version-row"),
    );
    await expect(window.getByTestId("version-top-bar")).toBeVisible();
    await expect(header.getByTestId("version-chip")).toBeVisible();
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const width of [900, 1440]) {
        await setWindowSize(app, window, width, 800);
        await expect(header.getByTestId("version-chip")).toBeVisible();
        await capture(window, `pdf-old-${language}-${width}`);
      }
    }
    await pointAndClick(window, window.getByTestId("version-bar-back"));
    await expect(window.getByTestId("version-top-bar")).toHaveCount(0);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await removeDataFolder(data);
    await removeDataFolder(sources);
    await removeDataFolder(bin);
  }
});
