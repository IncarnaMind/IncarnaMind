/**
 * A Canvas's Check (#4170): one press checks the text its page shows, as the window read it, against
 * the Documents of the Canvas's Folder. The result is kept with that version of the Canvas, as a
 * file's is with its version, and no Note is made.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { CanvasPageText } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { verificationOf } from "../../src/shared/verification";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { appResult } from "../helpers/fileChecks";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen at new moon and at full moon, when the Sun and the Moon pull together.",
  "",
  "Harbours publish the times of high water every year.",
].join("\n");

const SUPPORTED = "Spring tides come at new and full moon.";
const CONTRADICTED = "Harbours publish the times of high water every week.";
const NEW_CLAIM = "Penguins nest on the cliffs above the harbour.";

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
  [NEW_CLAIM]: { verdict: "unsupported" },
};

/** Version 1's page as its scripts drew it: a heading, two claims, and a chart. */
const FIRST: CanvasPageText = {
  lines: [
    { text: "Harbour report", heading: true },
    { text: SUPPORTED, heading: false },
    { text: CONTRADICTED, heading: false },
  ],
  charts: 1,
};

/** Version 2's: the first claim, and a new one in place of the one Tides contradicts. */
const SECOND: CanvasPageText = {
  lines: [
    { text: "Harbour report", heading: true },
    { text: SUPPORTED, heading: false },
    { text: NEW_CLAIM, heading: false },
  ],
  charts: 0,
};

/** A core with Tides in "Coast", and a Canvas an agent published there and then updated. */
async function setUp() {
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const { core } = await startAgentsCore(checkingModel(PLANS), { canvasFiles });
  const sources = await createTempDataFolder();
  const [tides] = await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
  if (!tides) throw new Error("Tides wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(tides.id, coast.id);
  await core.setAgentsEnabled(true);
  const agent = await connectLegacyAgent(
    (await core.connectAgent({ name: "Claude Code", folderIds: [coast.id], propose: true })).launch,
  );
  const published = await agent.callTool({
    name: "publish_canvas",
    arguments: { title: "Harbour report", html: "<p>Harbour report</p>", folderId: coast.id },
  });
  const { canvasId } = (published as { structuredContent?: { canvasId?: string } })
    .structuredContent ?? { canvasId: undefined };
  if (!canvasId) throw new Error(resultText(published));
  const updated = await agent.callTool({
    name: "update_canvas",
    arguments: { canvasId, version: 1, html: "<p>Harbour report, again</p>" },
  });
  expect(resultText(updated)).toContain('"version":2');
  return { core, canvasId };
}

/** The check of a version: each sentence's mark state, and the check's settings. */
async function readCheck(core: Awaited<ReturnType<typeof setUp>>["core"], item: CanvasItem) {
  const found = await core.readCheckDoc(item);
  if (!found) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, found.state);
  const verification = verificationOf(doc);
  doc.destroy();
  return { ...found, verification };
}

type CanvasItem = { kind: "canvas"; canvasId: string; version: number };

describe("a Canvas's Check (#4170)", () => {
  test("each version is checked from the text its page shows and kept with it, and no Note is made", async () => {
    const { core, canvasId } = await setUp();
    const first: CanvasItem = { kind: "canvas", canvasId, version: 1 };
    const second: CanvasItem = { kind: "canvas", canvasId, version: 2 };
    const notesBefore = (await core.listMinds()).length;

    expect(await core.checkStates([first, second])).toMatchObject([
      { kind: "not-checked", targetId: null },
      { kind: "not-checked", targetId: null },
    ]);
    // Its first press needs the page's text: the core never reads the HTML for it.
    await expect(core.checkItem({ item: first })).rejects.toThrow();

    const ran = appResult(await core.checkItem({ item: first, page: FIRST }));
    expect(ran).toMatchObject({ kind: "checked" });
    const [checkedFirst, notCheckedSecond] = await core.checkStates([first, second]);
    expect(checkedFirst).toMatchObject({ kind: "checked", total: 2, look: 1 });
    expect(notCheckedSecond).toMatchObject({ kind: "not-checked" });

    const kept = await readCheck(core, first);
    expect(kept?.of).toEqual({ kind: "canvas", canvasId, version: 1 });
    expect(kept?.verification).toMatchObject({ documentName: "Harbour report" });
    expect(kept?.verification?.canvas).toEqual({ charts: 1 });
    expect(await core.readCheckDoc(second)).toBeNull();

    appResult(await core.checkItem({ item: second, page: SECOND }));
    const [stillFirst, nowSecond] = await core.checkStates([first, second]);
    expect(stillFirst).toMatchObject({ kind: "checked", total: 2, look: 1 });
    expect(nowSecond).toMatchObject({ kind: "checked", total: 2, look: 1 });
    expect(nowSecond?.targetId).not.toBe(stillFirst?.targetId);
    expect((await readCheck(core, second))?.verification?.canvas).toEqual({ charts: 0 });

    // A version checked before is checked again without its text: it is kept.
    appResult(await core.checkItem({ item: first }));
    expect((await core.checkStates([first]))[0]?.targetId).toBe(stillFirst?.targetId);

    expect((await core.listMinds()).length).toBe(notesBefore);
    await expect(
      core.checkItem({ item: { kind: "canvas", canvasId, version: 3 }, page: FIRST }),
    ).rejects.toThrow();
  });
});
