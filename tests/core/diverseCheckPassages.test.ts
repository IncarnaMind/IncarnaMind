/**
 * Document-diverse Passage selection for own-AI Checks (#4322):
 *
 * - `pickDiversePassages` selects up to 3 searched Passages: the best-ranked Passage from each of
 *   the top two matching Documents, then the best Document's next-ranked Passage so it keeps its
 *   neighbour (the one after it when that is an overlapping copy of the first), and a third
 *   Document only when the best Document has no second Passage to give.
 * - Integration tests pin:
 *   1. The packaged 300-page Operations Manual + 45-section Audit Report + Budget Workbook corpus
 *      in `en` and `zh-CN` (Audit Report + Manual p. 238 + Audit Report neighbour; count stays 3).
 *   2. Both reviewer mutants (`maxDocuments: 2` and `maxWindowsPerDocument: 1`) go red.
 *   3. Reach filtering runs before picking; cited Passages remain first.
 *   4. Reviewer sweep-2 split-support probe (two facts in neighbouring Passages of Document A with
 *      0 to 4 other Documents on the subject), including the shape where the first fact sits in the
 *      overlap of two Passages and the second repeats none of the claim's other words.
 *   5. The same shape with Document A a scanned page whose figure has a word the reader was unsure
 *      of, so a Passage whose best sentence is that figure is shown from its start (#4346).
 */
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createJourneyCorpus, type JourneyLanguage } from "../../e2e/packaged/firstHourFixtures";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { pickDiversePassages } from "../../src/core/agents/diversePassages";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, NO_MODEL_FILES } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

interface CheckTaskPayload {
  task: string;
  sentences: { n: number; text: string; passages?: string[]; cited?: string[] }[];
  passages: { ref: string; document: string; documentId: string; text: string }[];
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

function makeInspectRunner(
  getMindId: () => string,
  onTask: (task: CheckTaskPayload) => void,
): OwnAiRunner {
  return {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        const task = structured<CheckTaskPayload>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: getMindId() },
          }),
        );
        onTask(task);
        return { kind: "finished", reply: "Done." };
      } finally {
        await agent.close();
      }
    },
  };
}

describe("pickDiversePassages (#4322)", () => {
  // protects=picker order across 1, 2, 3, and 4 matching Documents: top two Documents first, then the best Document's neighbour, and a third Document only when the best Document has no second Passage; fails_when=best Document loses its neighbour to a third Document or a third Document is dropped when the best Document has only one Passage
  it("picks top two Documents then best Document's neighbour across 1, 2, 3, and 4 matching Documents", () => {
    const oneDoc = [
      { id: "a2", documentId: "doc-a", rank: 2 },
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "a1", documentId: "doc-a", rank: 1 },
      { id: "a3", documentId: "doc-a", rank: 3 },
    ];
    expect(pickDiversePassages(oneDoc, 3).map((p) => p.id)).toEqual(["a0", "a1", "a2"]);

    const twoDocs = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "a1", documentId: "doc-a", rank: 1 },
      { id: "a2", documentId: "doc-a", rank: 2 },
      { id: "b0", documentId: "doc-b", rank: 3 },
      { id: "b1", documentId: "doc-b", rank: 4 },
    ];
    expect(pickDiversePassages(twoDocs, 3).map((p) => p.id)).toEqual(["a0", "b0", "a1"]);

    const twoDocsShortFirst = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "b0", documentId: "doc-b", rank: 1 },
      { id: "b1", documentId: "doc-b", rank: 2 },
      { id: "b2", documentId: "doc-b", rank: 3 },
    ];
    expect(pickDiversePassages(twoDocsShortFirst, 3).map((p) => p.id)).toEqual(["a0", "b0", "b1"]);

    const threeDocsWithNeighbour = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "a1", documentId: "doc-a", rank: 1 },
      { id: "a2", documentId: "doc-a", rank: 2 },
      { id: "b0", documentId: "doc-b", rank: 3 },
      { id: "b1", documentId: "doc-b", rank: 4 },
      { id: "c0", documentId: "doc-c", rank: 6 },
    ];
    expect(pickDiversePassages(threeDocsWithNeighbour, 3).map((p) => p.id)).toEqual([
      "a0",
      "b0",
      "a1",
    ]);

    const threeDocsSingleFirstSecondHasNeighbour = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "b0", documentId: "doc-b", rank: 1 },
      { id: "b1", documentId: "doc-b", rank: 2 },
      { id: "c0", documentId: "doc-c", rank: 3 },
    ];
    expect(pickDiversePassages(threeDocsSingleFirstSecondHasNeighbour, 3).map((p) => p.id)).toEqual(
      ["a0", "b0", "b1"],
    );

    const threeDocsSingleTopTwo = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "b0", documentId: "doc-b", rank: 1 },
      { id: "c0", documentId: "doc-c", rank: 2 },
    ];
    expect(pickDiversePassages(threeDocsSingleTopTwo, 3).map((p) => p.id)).toEqual([
      "a0",
      "b0",
      "c0",
    ]);

    const fourDocsWithNeighbour = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "a1", documentId: "doc-a", rank: 1 },
      { id: "b0", documentId: "doc-b", rank: 2 },
      { id: "c0", documentId: "doc-c", rank: 3 },
      { id: "d0", documentId: "doc-d", rank: 4 },
    ];
    expect(pickDiversePassages(fourDocsWithNeighbour, 3).map((p) => p.id)).toEqual([
      "a0",
      "b0",
      "a1",
    ]);

    const fourDocsSingleFirst = [
      { id: "a0", documentId: "doc-a", rank: 0 },
      { id: "b0", documentId: "doc-b", rank: 1 },
      { id: "c0", documentId: "doc-c", rank: 2 },
      { id: "d0", documentId: "doc-d", rank: 3 },
    ];
    expect(pickDiversePassages(fourDocsSingleFirst, 3).map((p) => p.id)).toEqual([
      "a0",
      "b0",
      "c0",
    ]);
  });

  // protects=empty input or non-positive limit returns empty array without throwing; fails_when=edge inputs return items or throw
  it("handles empty inputs and zero limits", () => {
    expect(pickDiversePassages([], 3)).toEqual([]);
    expect(pickDiversePassages([{ id: "a0", documentId: "doc-a", rank: 0 }], 0)).toEqual([]);
  });
});

describe("long-Document conflicting Passages and neighbour retention in check_mind_yourself (#4322)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  const cases: {
    language: JourneyLanguage;
    agreeingFigure: string;
    disagreeingFigure: string;
  }[] = [
    { language: "en", agreeingFigure: "2.4 million", disagreeingFigure: "3.1 million" },
    { language: "zh-CN", agreeingFigure: "240万英镑", disagreeingFigure: "310万英镑" },
  ];

  for (const { language, agreeingFigure, disagreeingFigure } of cases) {
    // protects=on the packaged 300-page Operations Manual + 45-section Audit Report + Budget Workbook corpus in en and zh-CN, check_mind_yourself hands the AI the Audit Report hit, the 300-page Manual p. 238 hit, and the Audit Report's neighbour Passage while keeping the per-sentence count at 3; fails_when=the Audit Report crowds out the 300-page Manual, the best Document loses its neighbour, or more than 3 Passages are given
    it(`gives Audit Report, 300-page Operations Manual p. 238, and Audit Report neighbour in ${language}`, async () => {
      const corpusDir = await mkdtemp(join(tmpdir(), "im-4322-corpus-"));
      let targetMindId = "";
      let captured: CheckTaskPayload | null = null;
      const ownAi = makeInspectRunner(
        () => targetMindId,
        (task) => {
          captured = task;
        },
      );

      const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { canvasFiles, ownAi },
        { modelSetUp: false },
      );
      try {
        const corpus = await createJourneyCorpus(corpusDir, language);
        const added = await addAndProcess(core, [corpus.pdfPath, corpus.docxPath, corpus.xlsxPath]);
        expect(added.every((d) => d.status === "ready")).toBe(true);

        const group = await core.createLibraryGroup({
          name: `Check ${language}`,
          description: language,
        });
        for (const doc of added) await core.assignDocumentGroup(doc.id, group.id);
        await core.setAgentsEnabled(true);
        await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [group.id],
          propose: false,
        });

        const mind = await core.createMind({ title: `Note ${language}`, folderId: group.id });
        targetMindId = mind.id;
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note(corpus.wordContradictedLine)]);
        await client.settled();

        const ended = new Promise<void>((resolve) => {
          const off = core.on("agents.ownCheck", (ev) => {
            if (ev.mindId === mind.id) {
              off();
              resolve();
            }
          });
        });
        expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
        await ended;

        const task = captured as CheckTaskPayload | null;
        const refs = task?.sentences[0]?.passages ?? [];
        const byRef = new Map((task?.passages ?? []).map((p) => [p.ref, p]));
        const ownPassages = refs
          .map((ref) => byRef.get(ref))
          .filter((p): p is NonNullable<typeof p> => Boolean(p));

        expect(ownPassages).toHaveLength(3);
        expect(ownPassages[0]?.document).toBe(corpus.docxName);
        expect(ownPassages[1]?.document).toBe(corpus.pdfName);
        expect(ownPassages[2]?.document).toBe(corpus.docxName);
        expect(ownPassages.some((p) => p.text.includes(agreeingFigure))).toBe(true);
        expect(ownPassages.some((p) => p.text.includes(disagreeingFigure))).toBe(true);
      } finally {
        await rm(corpusDir, { recursive: true, force: true });
      }
    }, 60_000);
  }

  // protects=maxDocuments=3 (mutant maxDocuments=2 fails), maxWindowsPerDocument=2 (mutant maxWindowsPerDocument=1 fails), reach filtering before picking, and cited Passages staying first; fails_when=any mutant survives, an out-of-reach Document leaks, or a cited Passage is displaced
  it("pins maxDocuments=3, maxWindowsPerDocument=2, reach filtering, and cited-first ordering", async () => {
    let targetMindId = "";
    let captured: CheckTaskPayload | null = null;
    const ownAi = makeInspectRunner(
      () => targetMindId,
      (task) => {
        captured = task;
      },
    );
    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { canvasFiles, ownAi },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();

    const runCheck = async (mindId: string): Promise<CheckTaskPayload> => {
      targetMindId = mindId;
      captured = null;
      const ended = new Promise<void>((resolve) => {
        const off = core.on("agents.ownCheck", (ev) => {
          if (ev.mindId === mindId) {
            off();
            resolve();
          }
        });
      });
      expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
      await ended;
      expect(captured).not.toBeNull();
      return captured as unknown as CheckTaskPayload;
    };

    const ownOf = (task: CheckTaskPayload) => {
      const refs = task.sentences[0]?.passages ?? [];
      const byRef = new Map(task.passages.map((p) => [p.ref, p]));
      return refs
        .map((ref) => byRef.get(ref))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));
    };

    const folderShort3 = await core.createLibraryGroup({ name: "Short3", description: "" });
    const folderOneDoc = await core.createLibraryGroup({ name: "OneDoc2Win", description: "" });
    const folderReach = await core.createLibraryGroup({ name: "Reach", description: "" });
    const folderWall = await core.createLibraryGroup({ name: "Walled", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folderShort3.id, folderOneDoc.id, folderReach.id],
      propose: false,
    });

    // 1. Mutant killer for maxDocuments: 3 single-Passage Documents -> all 3 must be returned.
    const shortDocs = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "short-a.md",
        "# Short A\n\nKestrel pier lantern beacon outputs 140 lumens.",
      ),
      await writeSourceFile(
        sources,
        "short-b.md",
        "# Short B\n\nKestrel pier lantern beacon outputs 180 lumens.",
      ),
      await writeSourceFile(
        sources,
        "short-c.md",
        "# Short C\n\nKestrel pier lantern beacon outputs 210 lumens.",
      ),
    ]);
    for (const d of shortDocs) await core.assignDocumentGroup(d.id, folderShort3.id);
    const mindShort = await core.createMind({ title: "Short3 Note", folderId: folderShort3.id });
    const clientShort = await connectToMind(core, mindShort.id);
    writeMind(clientShort, [note("Kestrel pier lantern beacon outputs 140 lumens.")]);
    await clientShort.settled();
    const shortOwn = ownOf(await runCheck(mindShort.id));
    expect(shortOwn).toHaveLength(3);
    expect(new Set(shortOwn.map((p) => p.document))).toEqual(
      new Set(["short-a", "short-b", "short-c"]),
    );

    // 2. Mutant killer for maxWindowsPerDocument: 1 multi-Passage Document with best hit in its
    // short last window (2 Passages) and a second distant hit in Passage 0 -> must return 3 Passages
    // including the Passage 0 hit.
    const fillerParas = Array.from({ length: 24 }, (_, i) => {
      const n = i + 1;
      return `Section ${n} archive note: routine ballast pump calibration, gangway weld check, buoy chain gauge, slipway winch lubricant sample, and radar mast tension reading completed within tolerance for period ${n}.`;
    });
    const oneDocContent = [
      "# Distant Windows Spec",
      "",
      "Alderney lighthouse foghorn reserve pressure is 6.4 bar at commissioning.",
      "",
      ...fillerParas.flatMap((p) => [p, ""]),
      "Alderney lighthouse foghorn acoustic siren delivers 128 decibels at one nautical mile.",
    ].join("\n");
    const [oneDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "distant-windows.md", oneDocContent),
    ]);
    expect(oneDoc).toBeDefined();
    if (oneDoc) await core.assignDocumentGroup(oneDoc.id, folderOneDoc.id);
    const mindOneDoc = await core.createMind({ title: "OneDoc Note", folderId: folderOneDoc.id });
    const clientOneDoc = await connectToMind(core, mindOneDoc.id);
    writeMind(clientOneDoc, [
      note(
        "Alderney lighthouse foghorn acoustic siren delivers 128 decibels at one nautical mile with 6.4 bar reserve pressure.",
      ),
    ]);
    await clientOneDoc.settled();
    const oneDocOwn = ownOf(await runCheck(mindOneDoc.id));
    expect(oneDocOwn).toHaveLength(3);
    expect(oneDocOwn.some((p) => p.text.includes("128 decibels"))).toBe(true);
    expect(oneDocOwn.some((p) => p.text.includes("6.4 bar"))).toBe(true);

    // 3. Reach filter before picker + cited Passages first.
    const [walledDoc, reachA, reachB, citedDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "walled-secret.md",
        "# Walled\n\nOsprey crane hoist rated load is 95 tonnes on jetty 7 with twin drum winches.",
      ),
      await writeSourceFile(
        sources,
        "reach-a.md",
        [
          "# Reach A",
          "",
          "Osprey crane hoist rated load is 80 tonnes on jetty 7.",
          "",
          ...Array.from(
            { length: 20 },
            (_, i) =>
              `Maintenance log ${i + 1}: structural beam deflection, hydraulic fluid viscosity, brake shoe clearance, slew ring torque, wire rope lubrication, drum flange wear, and limit switch verification recorded without exceptions across bay ${i + 1}.`,
          ).flatMap((p) => [p, ""]),
          "Osprey crane hoist twin drum winches passed load certification.",
        ].join("\n"),
      ),
      await writeSourceFile(
        sources,
        "reach-b.md",
        "# Reach B\n\nOsprey crane hoist rated load is 72 tonnes on jetty 7.",
      ),
      await writeSourceFile(
        sources,
        "cited-background.md",
        "# Cited Background\n\nOriginal tender specification note for harbour lifting equipment.",
      ),
    ]);
    if (!walledDoc || !reachA || !reachB || !citedDoc) throw new Error("Missing reach fixtures");
    await core.assignDocumentGroup(walledDoc.id, folderWall.id);
    await core.assignDocumentGroup(reachA.id, folderReach.id);
    await core.assignDocumentGroup(reachB.id, folderReach.id);
    await core.assignDocumentGroup(citedDoc.id, folderReach.id);

    const citedHits = await core.searchPassages("Original tender specification note", {
      scope: { folderIds: [], tagIds: [], documentIds: [citedDoc.id] },
      limit: 1,
    });
    const citedHit = citedHits[0];
    expect(citedHit).toBeDefined();
    if (!citedHit) throw new Error("Missing cited hit");

    const mindReach = await core.createMind({ title: "Reach Note", folderId: folderReach.id });
    const clientReach = await connectToMind(core, mindReach.id);
    writeMind(clientReach, [
      {
        type: "paragraph",
        attrs: { id: "reach-p1" },
        content: [
          {
            type: "text",
            text: "Osprey crane hoist rated load is 80 tonnes on jetty 7 with twin drum winches.",
          },
          {
            type: "citation",
            attrs: {
              passageId: citedHit.passageId,
              documentId: citedDoc.id,
              documentName: citedDoc.name,
              contentHash: citedDoc.contentHash,
              quote: "Original tender specification note for harbour lifting equipment.",
              pageFrom: citedHit.pageFrom ?? 1,
              pageTo: citedHit.pageTo ?? 1,
              location: null,
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await clientReach.settled();
    const reachTask = await runCheck(mindReach.id);
    const reachOwn = ownOf(reachTask);
    expect(reachOwn.some((p) => p.document === "walled-secret")).toBe(false);
    expect(reachOwn[0]?.document).toBe("cited-background");
    expect((reachTask.sentences[0]?.cited ?? []).length).toBeGreaterThanOrEqual(1);
    const searchedDocs = reachOwn.slice(1).map((p) => p.document);
    expect(searchedDocs).toHaveLength(3);
    expect(searchedDocs.filter((d) => d === "reach-a")).toHaveLength(2);
    expect(searchedDocs.filter((d) => d === "reach-b")).toHaveLength(1);
  }, 60_000);

  // protects=reviewer sweep-2 split-support probe: a two-part sentence supported across two neighbouring Passages of Document A with 0 to 4 other matching Documents gives both halves (plus a second Document when k >= 1) so a stand-in reading only given Passages marks it supported with zero extra search; fails_when=other Documents crowd out Document A's neighbour Passage
  it("keeps both halves of a split-support sentence with 0 to 4 other Documents on a stand-in reading only given Passages", async () => {
    const cells: SplitCell[] = [];
    for (const qual of ["before", "after"] as const) {
      for (const phase of [0, 3]) {
        for (const [k, xType] of SPLIT_OTHERS) {
          cells.push({ qual, phase, k, xType, cost: "strong", done: "repeats" });
        }
      }
    }
    await expectBothHalves(cells);
  }, 120_000);

  // protects=the 27 sweep-2 scenarios of the #4328 review: the cost half sits in the overlap of two Passages and the schedule half, in the next Passage, repeats none of the claim's other words, so the overlapping copy of the hit ranks above it; fails_when=the overlapping copy takes Document A's second place and the schedule half is not given
  it("gives the schedule half, not the overlapping copy of the hit, when the second half repeats none of the claim's words", async () => {
    const cells: SplitCell[] = [];
    for (const qual of ["before", "after"] as const) {
      for (const cost of ["mid", "strong"] as const) {
        for (const [k, xType] of SPLIT_OTHERS) {
          if (k > 0) cells.push({ qual, phase: 3, k, xType, cost, done: "handover" });
        }
      }
    }
    await expectBothHalves(cells);
  }, 180_000);

  // protects=#4346 and #4328's first-Passage fix on a scanned page whose figure has an unsure word, so a Passage whose best sentence is the figure is shown from its start: before-ph2/5/8 and after-ph7 gave the best Document's second place to a Passage holding the figure only past what it shows; before-ph3/6 lose the figure when the first Passage is judged on its best sentence's window; fails_when=a Passage is judged on more of its text than the check is shown
  it("gives the Passage that shows the figure when a scanned page's figure has an unsure word", async () => {
    const cells: SplitCell[] = [];
    for (const [qual, phase] of [
      ["before", 2],
      ["before", 3],
      ["before", 5],
      ["before", 6],
      ["before", 8],
      ["after", 7],
    ] as const) {
      for (const k of [1, 3]) {
        cells.push({ qual, phase, k, xType: "short", cost: "mid", done: "handover" });
      }
    }
    await expectBothHalves(cells, { scanned: true });
  }, 180_000);
});

const SPLIT_SENTENCE =
  "The Berth 4 shore-power upgrade cost £2.4 million and was completed on schedule.";
const SPLIT_VOCAB = [
  "harbour",
  "tide",
  "pilotage",
  "bunkering",
  "reefer",
  "stack",
  "crane",
  "rail",
  "fender",
  "dredging",
  "mooring",
  "bollard",
  "quay",
  "apron",
  "gantry",
  "lashing",
  "tally",
  "manifest",
  "customs",
  "bonded",
  "pallet",
  "forklift",
  "chassis",
  "gate",
  "truck",
  "queue",
  "weather",
  "swell",
  "fog",
  "visibility",
  "survey",
  "sounding",
  "channel",
  "buoy",
  "beacon",
  "tug",
  "line",
  "handler",
  "shift",
  "roster",
  "safety",
  "drill",
  "inspection",
  "ballast",
  "hatch",
  "cargo",
  "vessel",
  "draft",
  "anchorage",
  "pontoon",
  "slipway",
  "winch",
  "cable",
  "signal",
  "radar",
];
const SPLIT_OTHERS = [
  [0, "short"],
  [1, "short"],
  [1, "long"],
  [2, "short"],
  [2, "long"],
  [3, "short"],
  [4, "short"],
] as const;

interface SplitCell {
  qual: "before" | "after";
  phase: number;
  k: number;
  xType: "short" | "long";
  cost: "mid" | "strong";
  done: "repeats" | "handover";
}

function splitFillers(from: number, n: number, salt: number): string[] {
  let state = 12345;
  const rnd = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
  return Array.from({ length: n }, (_, i) => {
    state = (salt * 1000 + from + i) * 7919 + 17;
    const sentences: string[] = [];
    for (let s = 0; s < 8; s += 1) {
      const words: string[] = [];
      for (let w = 0; w < 8; w += 1) words.push(SPLIT_VOCAB[rnd() % SPLIT_VOCAB.length] ?? "tide");
      const first = words[0] ?? "tide";
      words[0] = first.charAt(0).toUpperCase() + first.slice(1);
      sentences.push(`${words.join(" ")}.`);
    }
    return sentences.join(" ");
  });
}

function splitDocA(cell: SplitCell): string {
  const cost =
    cell.cost === "strong"
      ? "The Berth 4 shore-power upgrade cost £2.4 million at final account."
      : "The Berth 4 shore-power upgrade cost £2.4 million.";
  const done =
    cell.done === "repeats"
      ? "The Berth 4 shore-power upgrade was completed on schedule on 18 October 2026."
      : "Handover to the harbour master took place on schedule on 18 October 2026.";
  const parts = ["# Harbour Programme Review — Final Account", ...splitFillers(100, cell.phase, 2)];
  if (cell.qual === "after") parts.push(cost, ...splitFillers(0, 4, 1), done);
  else parts.push(done, ...splitFillers(0, 4, 1), cost);
  parts.push(...splitFillers(200, 6, 3));
  return parts.join("\n\n");
}

function splitDocX(i: number, kind: "short" | "long"): { name: string; text: string } {
  const line = `The Berth 4 shore-power upgrade cost £3.${i} million according to the 2025 estimate, and the estimate was approved.`;
  return kind === "short"
    ? { name: `Estimate-${i}.md`, text: `# Cost Estimate ${i}\n\n${line}` }
    : {
        name: `Estimate-${i}.md`,
        text: [
          `# Cost Estimate ${i}`,
          ...splitFillers(300 + i * 40, 7, 4 + i),
          line,
          ...splitFillers(400 + i * 40, 12, 5 + i),
        ].join("\n\n"),
      };
}

const SCANNED_PAGE = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

/**
 * Checks `SPLIT_SENTENCE` in a Folder per cell and asserts both of Document A's halves are given;
 * `scanned` makes Document A a scanned page whose figure the reader was unsure of.
 */
async function expectBothHalves(
  cells: readonly SplitCell[],
  { scanned = false } = {},
): Promise<void> {
  let targetMindId = "";
  let seenTask: CheckTaskPayload | null = null;
  const ownAi = makeInspectRunner(
    () => targetMindId,
    (task) => {
      seenTask = task;
    },
  );
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const scans: FakeScanScript = { pages: {} };
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      canvasFiles,
      ownAi,
      textRecognizer: createFakeTextRecognizer({ script: scans }),
      textRecognitionModelSource: NO_MODEL_FILES,
    },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const groups: string[] = [];
  for (let i = 0; i < cells.length; i += 1) {
    const g = await core.createLibraryGroup({ name: `Split-${i}`, description: "" });
    groups.push(g.id);
  }
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: groups,
    propose: false,
  });

  for (const [i, cell] of cells.entries()) {
    const folderId = groups[i];
    if (!folderId) throw new Error("Missing folder");
    const paths: string[] = [];
    if (scanned) {
      const lines = splitDocA(cell).split("\n\n");
      scans.pages["1"] = {
        lines: lines.map((line) =>
          line.includes("£2.4") ? { text: line, unsure: ["£2.4"] } : line,
        ),
      };
      const page = buildPdf([{ scan: SCANNED_PAGE }]);
      paths.push(await writeSourceFile(sources, `${i}/Final-Account.pdf`, page));
    } else {
      paths.push(await writeSourceFile(sources, `${i}/Final-Account.md`, splitDocA(cell)));
    }
    for (let x = 1; x <= cell.k; x += 1) {
      const other = splitDocX(x, cell.xType);
      paths.push(await writeSourceFile(sources, `${i}/${other.name}`, other.text));
    }
    const added = await addAndProcess(core, paths);
    for (const d of added) await core.assignDocumentGroup(d.id, folderId);

    const mind = await core.createMind({ title: `Split Note ${i}`, folderId });
    targetMindId = mind.id;
    seenTask = null;
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(SPLIT_SENTENCE)]);
    await client.settled();

    const ended = new Promise<void>((resolve) => {
      const off = core.on("agents.ownCheck", (ev) => {
        if (ev.mindId === mind.id) {
          off();
          resolve();
        }
      });
    });
    expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
    await ended;

    const task = seenTask as CheckTaskPayload | null;
    const refs = task?.sentences[0]?.passages ?? [];
    const byRef = new Map((task?.passages ?? []).map((p) => [p.ref, p]));
    const given = refs
      .map((ref) => byRef.get(ref))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));

    const label = `${cell.qual}-ph${cell.phase}-${cell.cost}-${cell.done}-k${cell.k}${cell.xType[0]}`;
    expect.soft(given, label).toHaveLength(3);
    const hasCost = given.some(
      (p) => p.document === "Final-Account" && p.text.includes("£2.4 million"),
    );
    const hasDone = given.some(
      (p) => p.document === "Final-Account" && p.text.includes("on schedule on 18 October"),
    );
    expect.soft(hasCost, `${label}: missing cost half`).toBe(true);
    expect.soft(hasDone, `${label}: missing schedule half`).toBe(true);
    if (cell.k >= 1) {
      expect
        .soft(
          given.some((p) => p.document.startsWith("Estimate-")),
          `${label}: missing second Document`,
        )
        .toBe(true);
    }
  }
}
