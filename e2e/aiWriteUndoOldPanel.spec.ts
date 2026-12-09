import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CitationAttributes, CoreBridge } from "../src/core/api";
import {
  addDocuments,
  useLocalChatModel as chooseScriptedModel,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * List 2 companion split from e2e/aiWriteUndo.spec.ts (#4256): tests the built-in-model
 * `Fix the sentence` (`claim-fix`) action on a Check card, which `ClaimCheckCard.tsx:564` offers
 * only when a built-in model is set up (`!noModel`). Preserved unchanged until #4257 removes the
 * built-in chat model path.
 */

let dataDir: string;
let sources: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources]) await removeDataFolder(dir);
});

async function acceptCheckpointsOf(window: Page, mindId: string): Promise<number> {
  return window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const { checkpoints } = await bridge.listCheckpoints(id);
    return checkpoints.filter((each) => each.reason === "accept").length;
  }, mindId);
}

test("Check reply Fix the sentence (built-in model) saves History", async () => {
  test.setTimeout(120_000);
  const quote = "The Eastgate terminal opened in September 2025, six months later than planned.";
  const sentence = "The Eastgate terminal opened on schedule in 2025.";
  await writeFile(join(sources, "Annual review.txt"), `${quote}\n`);

  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  try {
    await dismissChatSetup(window);
    await chooseScriptedModel(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Annual review.txt")]);
    const docs = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );
    const reviewDoc = docs.find((d) => d.name.includes("Annual review"));
    if (!reviewDoc) throw new Error("Missing seeded document.");

    const reviewEvidence: CitationAttributes = {
      passageId: "passage-review",
      documentId: reviewDoc.id,
      documentName: reviewDoc.name,
      contentHash: reviewDoc.contentHash,
      pageFrom: null,
      pageTo: null,
      location: null,
      quote,
      check: "found",
      checkReason: null,
    };

    await newMind(window);
    const fixMindId = await frontMind(window).getAttribute("data-mind-id");
    if (!fixMindId) throw new Error("Missing fix mind id.");
    await window.getByTestId("mind-editor").evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
      },
      [
        { type: "paragraph", content: [{ type: "text", text: "Intro." }] },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: sentence,
              marks: [
                {
                  type: "claimCheck",
                  attrs: {
                    id: "fix-1",
                    request: "req-fix-1",
                    action: "check-against-documents",
                    state: "contradicted",
                    providerId: "anthropic",
                    modelId: "claude-haiku-5-5",
                    text: sentence,
                    reason: null,
                    detail: null,
                    evidence: reviewEvidence,
                    says: "The review says it opened six months late.",
                    unsupported: null,
                    calculation: null,
                    citedCaseUnchecked: false,
                    citedCaseFound: false,
                    scope: { folderId: null, widened: false },
                    versions: [],
                    excluded: [],
                    checkedAt: new Date(Date.now() + 60_000).toISOString(),
                  },
                },
              ],
            },
          ],
        },
      ],
    );
    await pointAndClick(window, window.getByTestId("claim-mark").first());
    await pointAndClick(window, window.getByTestId("claim-card").getByTestId("claim-fix"));
    await expect(frontMind(window)).toContainText(quote, { timeout: 30_000 });
    await expect.poll(() => acceptCheckpointsOf(window, fixMindId)).toBe(1);
  } finally {
    await app.close();
  }
});
