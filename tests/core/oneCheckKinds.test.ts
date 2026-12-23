/**
 * The one Check (#4170) for a saved web page and for a Note, through the core's public interface:
 * the same press, `checkItem`, and the same state, `checkStates`, that every list reads. A web
 * page's result is kept with it and no Note is made; a Note's run is the Note's own, in it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { checkingModel, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { appResult, checkFile } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen at new moon and at full moon, when the Sun and the Moon pull together.",
  "",
  "Harbours publish the times of high water every year.",
].join("\n");

const SUPPORTED = "Spring tides come at new and full moon.";
const CONTRADICTED = "Harbours publish the times of high water every week.";

const PLANS: Record<string, Plan> = {
  [SUPPORTED]: {
    verdict: "supported",
    quote: "Spring tides happen at new moon and at full moon",
    says: "Tides says spring tides happen at new and full moon.",
  },
  [CONTRADICTED]: {
    verdict: "contradicted",
    quote: "Harbours publish the times of high water every year.",
    says: "Tides says harbours publish them every year, not every week.",
  },
};

/** A saved article, with the two sentences at its end. */
const PAGE = readFileSync(new URL("../fixtures/web/article.html", import.meta.url), "utf8").replace(
  "</article>",
  `<p>${SUPPORTED}</p><p>${CONTRADICTED}</p></article>`,
);

async function setUp(plans = PLANS) {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(checkingModel(plans)).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createTempDataFolder();
  await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
  return core;
}

describe("the one Check of a web page and of a Note (#4170)", () => {
  test("a saved web page: one press checks it, its result is kept with it, and no Note is made", async () => {
    const core = await setUp();
    const saved = await core.saveWebPage({ address: "https://reader.example/tea", html: PAGE });
    if (saved.outcome !== "saved") throw new Error("The web page wasn't saved.");
    await waitForProcessing(core, [saved.document.id]);
    const item = { kind: "file", documentId: saved.document.id } as const;
    expect(await core.checkStates([item])).toMatchObject([{ kind: "not-checked" }]);

    const { start, client } = await checkFile(core, saved.document.id);
    expect(appResult(start)).toMatchObject({ kind: "checked", claims: 2, checked: 2 });
    expect(await core.checkStates([item])).toMatchObject([
      { kind: "checked", total: 2, look: 1, targetId: client?.targetId },
    ]);
    expect(await core.listMinds()).toEqual([]);
  });

  // protects=All and Home count what needs a look as the file's own card does; fails_when=a sentence the check couldn't settle is counted among them
  test("a sentence the check couldn't settle doesn't count as one that needs a look", async () => {
    const core = await setUp({ ...PLANS, [CONTRADICTED]: { reply: { text: "I can't say." } } });
    const saved = await core.saveWebPage({ address: "https://reader.example/tea", html: PAGE });
    if (saved.outcome !== "saved") throw new Error("The web page wasn't saved.");
    await waitForProcessing(core, [saved.document.id]);
    await checkFile(core, saved.document.id);
    const item = { kind: "file", documentId: saved.document.id } as const;
    expect(await core.checkStates([item])).toMatchObject([{ kind: "checked", total: 2, look: 0 }]);
  });

  test("a Note: the press hands the run to the Note, and its state is read as every list reads it", async () => {
    const core = await setUp();
    const mind = await core.createMind({ title: "Tide notes" });
    const note = await connectToMind(core, mind.id);
    writeMind(note, [
      { type: "paragraph", attrs: { id: "spring" }, content: [{ type: "text", text: SUPPORTED }] },
      {
        type: "paragraph",
        attrs: { id: "harbours" },
        content: [{ type: "text", text: CONTRADICTED }],
      },
    ]);
    await note.settled();
    const item = { kind: "note", mindId: mind.id } as const;
    expect(await core.checkStates([item])).toMatchObject([{ kind: "not-checked" }]);

    // With a model set up, the Note's own run checks it, in the Note (its questions first).
    expect(await core.checkItem({ item })).toEqual({
      kind: "app",
      targetId: mind.id,
      result: null,
    });
    await core.checkMind({ requestId: "tide-notes", mindId: mind.id, mode: "all" });
    expect(await core.checkStates([item])).toMatchObject([
      { kind: "checked", total: 2, look: 1, targetId: mind.id },
    ]);
  });
});
