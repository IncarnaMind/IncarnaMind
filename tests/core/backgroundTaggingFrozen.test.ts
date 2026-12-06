/**
 * While Tags are frozen (#4169), background tagging does not run: even with a tagging service
 * chosen earlier and consent granted, adding new Documents makes no tagging request and shows no
 * tagging status, while existing Tags stay in the data untouched.
 */
import { describe, expect, test } from "vitest";
import type { SaveChatProviderInput } from "../../src/core";
import { createTempDataFolder, startCore, turnOnAutomaticTagging } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { scriptedModels } from "../helpers/models";
import { taggingModel } from "../helpers/tags";

const ANTHROPIC: SaveChatProviderInput = {
  kind: "anthropic",
  apiKey: "sk-ant-test",
  modelId: "claude-sonnet-5-5",
};
const LOCAL: SaveChatProviderInput = { kind: "ollama", modelId: "local-model" };

describe("background tagging while Tags are frozen (#4169)", () => {
  test("a cloud tagging service chosen earlier sends no tagging request for new Documents, and existing Tags stay untouched", async () => {
    const tagging = taggingModel(["Paper"]);
    const models = scriptedModels(tagging.model);
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: models.createChatModel });

    await core.saveChatProvider(ANTHROPIC);
    await core.allowDataFlow("tagging", "https://api.anthropic.com");
    await turnOnAutomaticTagging(core);
    await core.createLibraryGroup({ name: "Papers", description: "Research papers" });
    const existingTag = await core.createTag({ name: "SavedTag", colour: "blue" });
    const [earlier] = await addAndProcess(core, [
      await writeSourceFile(await createTempDataFolder(), "Earlier.md", "An earlier paper."),
    ]);
    if (!earlier) throw new Error("Nothing was added.");
    await core.addDocumentTag(earlier.id, existingTag.id);

    const [added] = await addAndProcess(core, [
      await writeSourceFile(
        await createTempDataFolder(),
        "NewPaper.md",
        "Attention Is All You Need. A research paper about transformers.",
      ),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(tagging.requests).toEqual([]);
    expect(added?.tagging).toBe("off");
    const library = await core.getLibrary();
    expect(library.asksFor).toEqual([]);

    // Existing Tags remain in the data untouched.
    const tags = await core.listTags();
    expect(tags.some((each) => each.id === existingTag.id && each.name === "SavedTag")).toBe(true);
    const reloaded = (await core.listDocuments()).find((each) => each.id === earlier.id);
    expect(reloaded?.tags.map((each) => each.tagId)).toContain(existingTag.id);
  });

  test("a local model chosen earlier sends no tagging request for new Documents", async () => {
    const tagging = taggingModel(["Paper"]);
    const models = scriptedModels(tagging.model);
    const core = startCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
    });

    await core.saveChatProvider(LOCAL);
    const [added] = await addAndProcess(core, [
      await writeSourceFile(
        await createTempDataFolder(),
        "LocalPaper.md",
        "A paper added while a local model is configured.",
      ),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(tagging.requests).toEqual([]);
    expect(added?.tagging).toBe("off");
  });

  test("an explicit chat tagging model chosen earlier with consent sends no tagging request for new Documents", async () => {
    const tagging = taggingModel(["Paper"]);
    const models = scriptedModels(tagging.model);
    const core = startCore(await createTempDataFolder(), {
      createChatModel: models.createChatModel,
    });

    const provider = await core.saveChatProvider(ANTHROPIC);
    await core.allowDataFlow("tagging", "https://api.anthropic.com");
    await core.saveLibrarySettings({
      classifier: {
        kind: "chat",
        choice: { providerId: provider.id, modelId: "claude-sonnet-5-5" },
      },
      automatic: true,
      turnOn: true,
    });

    const [added] = await addAndProcess(core, [
      await writeSourceFile(
        await createTempDataFolder(),
        "ExplicitPaper.md",
        "A paper added with an explicit tagging model saved.",
      ),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(tagging.requests).toEqual([]);
    expect(added?.tagging).toBe("off");
    expect((await core.getLibrary()).asksFor).toEqual([]);
  });
});
