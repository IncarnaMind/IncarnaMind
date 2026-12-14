/**
 * Start-window guard for unsure-word quotes (#4346): when a scanned Passage's matching unsure-word
 * quote already ends within the first PASSAGE_CHARS (1,200) characters, keeping the Passage start
 * window (0..1,200) preserves an earlier qualifying half (e.g. a handover line near the start)
 * while quotes beyond 1,200 characters still centre on the matching line.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, NO_MODEL_FILES } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

const EN_SCAN = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

const SENTENCE = "The Berth 4 shore-power upgrade cost £2.4 million and was completed on schedule.";
const HANDOVER = "Handover to the harbour master took place on schedule on 18 October 2026.";
const FIGURE = "The Berth 4 shore-power upgrade cost £2.4 million.";

const FILLER_1 =
  "Routine quay inspection log 101: bollard clearance, crane rail alignment, and fender tolerance verified across the northern apron. Pilotage roster and tug standby logs confirmed normal tidal swing during spring tide windows. Dredging soundings along the approach channel remained within published chart margins throughout the quarter. Mooring line handlers completed scheduled safety drills without incident on every shift.";
const FILLER_2 =
  "Routine quay inspection log 102: bonded gate manifests, chassis queues, and gantry crane lifts operated within terminal capacity targets. Weather visibility records and harbour radar sweeps logged light swell and clear approaches across all operating shifts. Ballast water tallies, hatch inspections, and customs clearance stamps matched daily port authority filings. Slipway winch cables and pontoon anchorages passed annual load testing.";
const TRAILING_FILLERS = Array.from(
  { length: 4 },
  (_, i) =>
    `Routine quay inspection log ${200 + i}: container stack tallies, reefer power sockets, forklift charging bays, and beacon signals remained within port operating standards. Survey vessels completed hydrographic checks along the anchorage fairway and recorded stable channel depths across all berths.`,
);

interface TaskPassage {
  document: string;
  text: string;
}

async function drawPassages(
  lines: readonly (string | { text: string; unsure: string[] })[],
): Promise<TaskPassage[]> {
  let mindId = "";
  let passages: TaskPassage[] = [];
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        const res = (await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        })) as {
          structuredContent?: {
            task?: string;
            sentences?: { n: number }[];
            passages?: TaskPassage[];
          };
        };
        passages = res.structuredContent?.passages ?? [];
        const tId = res.structuredContent?.task;
        const sNum = res.structuredContent?.sentences?.[0]?.n;
        if (tId && sNum !== undefined) {
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: tId,
              results: [{ n: sNum, verdict: "not found" }],
            },
          });
        }
        return { kind: "finished", reply: "Done." };
      } finally {
        await agent.close();
      }
    },
  };
  const scans: FakeScanScript = { pages: { "1": { lines: [...lines] } } };
  const canvasDir = await createTempDataFolder();
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      canvasFiles: createCanvasFiles(join(canvasDir, "Canvases")),
      ownAi,
      textRecognizer: createFakeTextRecognizer({ script: scans }),
      textRecognitionModelSource: NO_MODEL_FILES,
    },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  try {
    const folder = await core.createLibraryGroup({ name: "Berth 4", description: "" });
    const added = await addAndProcess(core, [
      await writeSourceFile(sources, "Final-Account.pdf", buildPdf([{ scan: EN_SCAN }])),
      await writeSourceFile(
        sources,
        "Estimate-1.md",
        "# Cost Estimate 1\n\nThe Berth 4 shore-power upgrade cost £3.1 million according to the 2025 estimate, and the estimate was approved.",
      ),
    ]);
    for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Berth 4 review", folderId: folder.id });
    mindId = mind.id;
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(SENTENCE)]);
    await client.settled();
    const done = new Promise<void>((resolve) => {
      const off = core.on("agents.ownCheck", (ev) => {
        if (ev.mindId === mind.id) {
          off();
          resolve();
        }
      });
    });
    await core.checkItem({ item: { kind: "note", mindId: mind.id } });
    await done;
    client.doc.destroy();
    return passages;
  } finally {
    await core.close();
  }
}

describe("unsure-word Passage start window (#4346)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  // protects=when a scanned Passage starts with a handover line, two filler paragraphs, and an unsure-word figure line ending within PASSAGE_CHARS (1,200), keeping the start window shows both halves (#4346); fails_when=centring an in-window unsure-word quote clips the start of the Passage and drops the handover line
  it("keeps the Passage start window so handover first + two paragraphs + unsure-word figure line shows both halves", async () => {
    const lines: (string | { text: string; unsure: string[] })[] = [
      "Harbour Programme Review — Final Account, Section 4 Summary and Closeout Record",
      HANDOVER,
      FILLER_1,
      FILLER_2,
      { text: FIGURE, unsure: ["£2.4"] },
      ...TRAILING_FILLERS,
    ];
    // Verify geometry: handover near the start, unsure-word figure ends past the midpoint (600) yet within 1,200.
    const joined = lines.map((l) => (typeof l === "string" ? l : l.text)).join("\n\n");
    const handoverAt = joined.indexOf(HANDOVER);
    const figureAt = joined.indexOf(FIGURE);
    expect(handoverAt).toBeGreaterThanOrEqual(70);
    expect(handoverAt).toBeLessThan(120);
    expect(figureAt).toBeGreaterThan(950);
    expect(figureAt + FIGURE.length).toBeLessThanOrEqual(1200);

    const passages = await drawPassages(lines);
    const finalAccount = passages.filter((p) => p.document === "Final-Account");
    expect(finalAccount.some((p) => p.text.includes("£2.4 million"))).toBe(true);
    expect(finalAccount.some((p) => p.text.includes(HANDOVER))).toBe(true);
  }, 60_000);

  // protects=when an unsure-word quote sits beyond the first PASSAGE_CHARS (1,200) characters, the Passage still centres around the matching figure line (#4346); fails_when=unsure-word quotes beyond 1,200 fall back to the start of the Passage
  it("still centres on an unsure-word quote that ends beyond the first 1,200 characters", async () => {
    const lines: (string | { text: string; unsure: string[] })[] = [
      "Harbour Programme Review — Final Account",
      FILLER_1,
      FILLER_2,
      ...TRAILING_FILLERS.slice(0, 2),
      { text: FIGURE, unsure: ["£2.4"] },
      ...TRAILING_FILLERS.slice(2),
    ];
    const joined = lines.map((l) => (typeof l === "string" ? l : l.text)).join("\n\n");
    expect(joined.indexOf(FIGURE) + FIGURE.length).toBeGreaterThan(1200);

    const passages = await drawPassages(lines);
    const finalAccount = passages.filter((p) => p.document === "Final-Account");
    expect(finalAccount.some((p) => p.text.includes("£2.4 million"))).toBe(true);
  }, 60_000);
});
