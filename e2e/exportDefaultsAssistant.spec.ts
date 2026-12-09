import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge, Document } from "../src/core/api";
import { part, unzip } from "../tests/helpers/docx";
import {
  addDocuments,
  assistantAnswers,
  blocksUpdate,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindNode,
  nameMind,
  newMind,
  removeDataFolder,
  useLocalChatModel,
  useOutputLocation,
} from "./app";

/*
 * Built-in assistant panel export split out of e2e/exportDefaults.spec.ts (#4256): exercises the
 * old assistant panel's export tool call (belongs in List 2 for #4257).
 */

let dataDir: string;
let out: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  out = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(out);
  await removeDataFolder(sources);
});

const bridge = (window: Page) => ({
  documents: () =>
    window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    ),
  write: (mindId: string, update: Uint8Array) =>
    window.evaluate(
      ([id, bytes]) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
          id,
          new Uint8Array(bytes),
        ),
      [mindId, Array.from(update)] as const,
    ),
});

function citationAttributes(document: Document, page: number): Record<string, unknown> {
  return {
    passageId: "passage-1",
    documentId: document.id,
    documentName: document.name,
    contentHash: document.contentHash,
    pageFrom: page,
    pageTo: page,
    location: null,
    quote: "Spring tides happen at new moon.",
    check: "found",
    checkReason: null,
  };
}

function aiParagraph(said: string): Y.XmlElement {
  const text = new Y.XmlText();
  text.applyDelta([{ insert: said, attributes: { generated: true } }]);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("id", randomUUID());
  paragraph.insert(0, [text]);
  return paragraph;
}

async function noteCiting(
  window: Page,
  name: string,
  pages: readonly number[] = [1, 2],
): Promise<string> {
  await newMind(window);
  await nameMind(window, name);
  const mindId = await window.getByTestId("mind-pane").getAttribute("data-mind-id");
  if (!mindId) throw new Error("No Mind is open.");
  await writeFile(join(sources, "Tides.txt"), "Spring tides happen at new moon.");
  await addDocuments(window, [join(sources, "Tides.txt")]);
  await expect.poll(async () => (await bridge(window).documents())[0]?.status).toBe("ready");
  const [tides] = await bridge(window).documents();
  if (!tides) throw new Error("No Document.");
  await bridge(window).write(
    mindId,
    blocksUpdate([
      mindNode("paragraph", { id: randomUUID() }, [
        ...pages.flatMap((page, index) => [
          index === 0 ? "Spring tides come at new moon " : " and again ",
          mindNode("citation", citationAttributes(tides, page)),
        ]),
        ".",
      ]),
      aiParagraph("Written by IncarnaMind."),
    ]),
  );
  return mindId;
}

const exported = async (name: string) => unzip(await readFile(join(out, name)));
const commentsOf = async (name: string) => {
  const files = await exported(name);
  return files.has("word/comments.xml") ? part(files, "word/comments.xml") : "";
};

test("the assistant's export asks nothing either, and marks the text IncarnaMind wrote", async () => {
  test.setTimeout(240_000);
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await useOutputLocation(window, out);
  await noteCiting(window, "Deal notes");

  await window.keyboard.press("ControlOrMeta+j");
  await window.keyboard.type("Export this Mind as Word");
  await window.keyboard.press("Enter");
  const answer = assistantAnswers(window).last();
  await expect(answer).toHaveAttribute("data-status", "done", { timeout: 15_000 });
  await expect(window.getByTestId("task-tray").getByTestId("question-card")).toHaveCount(0);
  await expect(answer.getByTestId("command-changes-title")).toHaveText(
    `Saved “Deal notes.docx” in “${basename(out)}”`,
  );
  await expect.poll(async () => [...(await readdir(out))].sort()).toEqual(["Deal notes.docx"]);
  expect(await commentsOf("Deal notes.docx")).toContain("Written by IncarnaMind");
  await app.close();
});
