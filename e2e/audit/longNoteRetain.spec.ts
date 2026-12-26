/**
 * Long-day retention audit (read-only measurement spec, no src/ changes):
 * 1. Opens, types in, and closes a 500-claim checked Note 10 times with forced GC before each
 *    reading (CDP HeapProfiler.collectGarbage, Memory.getDOMCounters, Runtime.getHeapUsage),
 *    plus reproduces versions.audit.ts's 3-open switch pattern, and parses V8 heap snapshots
 *    whenever anything grows to identify exact retainer chains.
 * 2. Measures 10 open/close rounds (with forced GC) for the surfaces not covered by #5168:
 *    Word viewer, Word imported as a Note, Conversation column, Settings, and Canvas.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  type CDPSession,
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { ALL_SHARED_ID, type Citation, type Document } from "../../src/core/api";
import { docxOf } from "../../tests/helpers/office";
import { allItemByKey } from "../all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  fromConversationMenu,
  launchApp,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "../app";
import { connectCanvasAgent, publishCanvas, showCanvasTab } from "../canvases";
import { installProgram, programAt } from "../program";
import { writeCorpus } from "../upgrade/corpus";
import { viaCore } from "../upgrade/layout";
import { type CheckState, noteUpdate, type PlannedBlock } from "../upgrade/notes";

const LONG = 500;
const ROUNDS = 10;
const OUT_DIR = resolve(__dirname, "..", "..", "test-results", "long-note-retain");

interface Sample {
  documents: number;
  nodes: number;
  jsEventListeners: number;
  perfNodes: number;
  connectedNodes: number;
  detachedEst: number;
  heapUsedMB: number;
  heapTotalMB: number;
  tabMB: number;
  browserMB: number;
  totalMB: number;
}

interface SnapshotSummary {
  totalNodes: number;
  totalSelfMB: number;
  detachedCount: number;
  detachedByClass: Record<string, number>;
  byName: Record<string, { count: number; selfBytes: number }>;
  retainerPaths: { target: string; count: number; path: string[] }[];
}

async function openCdp(window: Page): Promise<CDPSession> {
  const session = await window.context().newCDPSession(window);
  await session.send("HeapProfiler.enable");
  await session.send("Performance.enable");
  return session;
}

async function forceGc(session: CDPSession): Promise<void> {
  await session.send("HeapProfiler.collectGarbage");
  await new Promise((r) => setTimeout(r, 80));
  await session.send("HeapProfiler.collectGarbage");
  await new Promise((r) => setTimeout(r, 50));
}

async function sample(
  app: ElectronApplication,
  window: Page,
  session: CDPSession,
  gc: boolean,
): Promise<Sample> {
  if (gc) await forceGc(session);
  const [domCounters, heapUsage, perf, connectedNodes, procMetrics] = await Promise.all([
    session.send("Memory.getDOMCounters") as Promise<{
      documents: number;
      nodes: number;
      jsEventListeners: number;
    }>,
    session.send("Runtime.getHeapUsage") as Promise<{ usedSize: number; totalSize: number }>,
    session.send("Performance.getMetrics") as Promise<{
      metrics: { name: string; value: number }[];
    }>,
    window.evaluate(() => document.querySelectorAll("*").length),
    app.evaluate(({ app: electronApp }) =>
      electronApp.getAppMetrics().map((each) => ({
        type: each.type,
        mb: each.memory.workingSetSize / 1024,
      })),
    ),
  ]);
  const perfNodes = Math.round(perf.metrics.find((m) => m.name === "Nodes")?.value ?? 0);
  const sum = (pred: (t: string) => boolean) =>
    Math.round(procMetrics.filter((m) => pred(m.type)).reduce((s, m) => s + m.mb, 0) * 10) / 10;
  return {
    documents: domCounters.documents,
    nodes: domCounters.nodes,
    jsEventListeners: domCounters.jsEventListeners,
    perfNodes,
    connectedNodes,
    detachedEst: domCounters.nodes - connectedNodes,
    heapUsedMB: Math.round((heapUsage.usedSize / 1048576) * 10) / 10,
    heapTotalMB: Math.round((heapUsage.totalSize / 1048576) * 10) / 10,
    tabMB: sum((t) => t === "Tab"),
    browserMB: sum((t) => t === "Browser"),
    totalMB: sum(() => true),
  };
}

async function captureHeapSnapshot(session: CDPSession): Promise<string> {
  const chunks: string[] = [];
  const onChunk = (params: { chunk: string }) => {
    chunks.push(params.chunk);
  };
  session.on("HeapProfiler.addHeapSnapshotChunk", onChunk);
  try {
    await session.send("HeapProfiler.takeHeapSnapshot", {
      reportProgress: false,
      treatGlobalObjectsAsRoots: true,
    });
  } finally {
    session.off("HeapProfiler.addHeapSnapshotChunk", onChunk);
  }
  return chunks.join("");
}

/**
 * Lightweight V8 heap snapshot analyzer: counts objects by constructor/name, finds detached DOM
 * nodes, and traces shortest retainer paths from GC roots for targets of interest.
 */
function analyzeHeapSnapshot(raw: string, extraTargets: readonly string[] = []): SnapshotSummary {
  const parsed = JSON.parse(raw) as {
    snapshot: {
      meta: {
        node_fields: string[];
        node_types: (string | string[])[];
        edge_fields: string[];
        edge_types: (string | string[])[];
      };
      node_count: number;
    };
    nodes: number[];
    edges: number[];
    strings: string[];
  };
  const { meta } = parsed.snapshot;
  const nodeFields = meta.node_fields;
  const edgeFields = meta.edge_fields;
  const nodeFieldCount = nodeFields.length;
  const edgeFieldCount = edgeFields.length;
  const nodeTypeNames = meta.node_types[0] as string[];
  const edgeTypeNames = meta.edge_types[0] as string[];
  const typeIdx = nodeFields.indexOf("type");
  const nameIdx = nodeFields.indexOf("name");
  const selfSizeIdx = nodeFields.indexOf("self_size");
  const edgeCountIdx = nodeFields.indexOf("edge_count");
  const edgeTypeIdx = edgeFields.indexOf("type");
  const edgeNameIdx = edgeFields.indexOf("name_or_index");
  const edgeToIdx = edgeFields.indexOf("to_node");

  const { nodes, edges, strings } = parsed;
  const nodeCount = Math.floor(nodes.length / nodeFieldCount);

  const byName: Record<string, { count: number; selfBytes: number }> = {};
  const detachedByClass: Record<string, number> = {};
  let detachedCount = 0;
  let totalSelfBytes = 0;

  // Build reverse edges for retainer-path BFS (skip weak edges).
  const revCount = new Int32Array(nodeCount);
  let edgeOffset = 0;
  for (let i = 0; i < nodeCount; i++) {
    const base = i * nodeFieldCount;
    const type = nodeTypeNames[nodes[base + typeIdx] ?? 0] ?? "";
    const name = strings[nodes[base + nameIdx] ?? 0] ?? "";
    const selfSize = nodes[base + selfSizeIdx] ?? 0;
    const ec = nodes[base + edgeCountIdx] ?? 0;
    totalSelfBytes += selfSize;
    const key =
      type === "object" || type === "native" || type === "closure" ? `${type}:${name}` : type;
    const prev = byName[key];
    if (prev) {
      prev.count++;
      prev.selfBytes += selfSize;
    } else {
      byName[key] = { count: 1, selfBytes: selfSize };
    }
    if (name.startsWith("Detached ")) {
      detachedCount++;
      detachedByClass[name] = (detachedByClass[name] ?? 0) + 1;
    }
    for (let e = 0; e < ec; e++) {
      const eb = edgeOffset + e * edgeFieldCount;
      const et = edgeTypeNames[edges[eb + edgeTypeIdx] ?? 0] ?? "";
      if (et !== "weak") {
        const toNode = Math.floor((edges[eb + edgeToIdx] ?? 0) / nodeFieldCount);
        if (toNode >= 0 && toNode < nodeCount) revCount[toNode] = (revCount[toNode] ?? 0) + 1;
      }
    }
    edgeOffset += ec * edgeFieldCount;
  }

  const revStart = new Int32Array(nodeCount + 1);
  for (let i = 0; i < nodeCount; i++) revStart[i + 1] = (revStart[i] ?? 0) + (revCount[i] ?? 0);
  const revFrom = new Int32Array(revStart[nodeCount] ?? 0);
  const revEdgeLabel = new Int32Array(revStart[nodeCount] ?? 0);
  const revEdgeType = new Uint8Array(revStart[nodeCount] ?? 0);
  const revCursor = new Int32Array(revStart);

  edgeOffset = 0;
  for (let i = 0; i < nodeCount; i++) {
    const ec = nodes[i * nodeFieldCount + edgeCountIdx] ?? 0;
    for (let e = 0; e < ec; e++) {
      const eb = edgeOffset + e * edgeFieldCount;
      const etNum = edges[eb + edgeTypeIdx] ?? 0;
      const et = edgeTypeNames[etNum] ?? "";
      if (et !== "weak") {
        const toNode = Math.floor((edges[eb + edgeToIdx] ?? 0) / nodeFieldCount);
        if (toNode >= 0 && toNode < nodeCount) {
          const pos = revCursor[toNode] ?? 0;
          revCursor[toNode] = pos + 1;
          revFrom[pos] = i;
          revEdgeLabel[pos] = edges[eb + edgeNameIdx] ?? 0;
          revEdgeType[pos] = etNum;
        }
      }
    }
    edgeOffset += ec * edgeFieldCount;
  }

  const nodeLabel = (idx: number) => {
    const base = idx * nodeFieldCount;
    const type = nodeTypeNames[nodes[base + typeIdx] ?? 0] ?? "";
    const name = strings[nodes[base + nameIdx] ?? 0] ?? "";
    return `${type}:${name}`;
  };
  const edgeLabel = (etNum: number, nameOrIdx: number) => {
    const et = edgeTypeNames[etNum] ?? "";
    if (et === "element" || et === "hidden") return `[${nameOrIdx}]`;
    return `${et}:${strings[nameOrIdx] ?? nameOrIdx}`;
  };

  // Pick representative targets: top detached classes + any extraTargets.
  const targetNames = new Set<string>([
    ...Object.entries(detachedByClass)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([n]) => n),
    ...extraTargets,
  ]);

  const retainerPaths: { target: string; count: number; path: string[] }[] = [];
  for (const target of targetNames) {
    const matching: number[] = [];
    for (let i = 0; i < nodeCount; i++) {
      const name = strings[nodes[i * nodeFieldCount + nameIdx] ?? 0] ?? "";
      if (name === target) matching.push(i);
    }
    if (matching.length === 0) continue;
    // BFS backwards from a representative instance (pick the last one = most recently allocated).
    const startIdx = matching[matching.length - 1] ?? 0;
    const visited = new Uint8Array(nodeCount);
    const parent = new Int32Array(nodeCount).fill(-1);
    const viaEdge = new Int32Array(nodeCount).fill(-1);
    const queue: number[] = [startIdx];
    visited[startIdx] = 1;
    let foundRoot = -1;
    let head = 0;
    while (head < queue.length && head < 50_000) {
      const cur = queue[head++] ?? 0;
      const curBase = cur * nodeFieldCount;
      const curName = strings[nodes[curBase + nameIdx] ?? 0] ?? "";
      const curType = nodeTypeNames[nodes[curBase + typeIdx] ?? 0] ?? "";
      if (
        cur === 0 ||
        (curType === "synthetic" &&
          (curName === "(GC roots)" ||
            curName === "(Global handles)" ||
            curName === "(Strong roots)")) ||
        curName === "Window"
      ) {
        foundRoot = cur;
        break;
      }
      const from = revStart[cur] ?? 0;
      const to = revStart[cur + 1] ?? 0;
      for (let p = from; p < to; p++) {
        const next = revFrom[p] ?? 0;
        if (visited[next]) continue;
        visited[next] = 1;
        parent[next] = cur;
        viaEdge[next] = p;
        queue.push(next);
      }
    }
    const path: string[] = [];
    if (foundRoot !== -1) {
      let cur = foundRoot;
      let guard = 0;
      while (cur !== -1 && guard++ < 25) {
        const p = viaEdge[cur] ?? -1;
        const step =
          p >= 0
            ? `${nodeLabel(cur)} --(${edgeLabel(revEdgeType[p] ?? 0, revEdgeLabel[p] ?? 0)})-->`
            : nodeLabel(cur);
        path.push(step);
        cur = parent[cur] ?? -1;
      }
    } else {
      path.push("(no root within 50k BFS nodes)");
    }
    retainerPaths.push({ target, count: matching.length, path });
  }

  return {
    totalNodes: nodeCount,
    totalSelfMB: Math.round((totalSelfBytes / 1048576) * 10) / 10,
    detachedCount,
    detachedByClass,
    byName,
    retainerPaths,
  };
}

function diffSnapshots(before: SnapshotSummary, after: SnapshotSummary) {
  const deltas: {
    name: string;
    beforeCount: number;
    afterCount: number;
    deltaCount: number;
    deltaKB: number;
  }[] = [];
  for (const [name, afterInfo] of Object.entries(after.byName)) {
    const beforeInfo = before.byName[name] ?? { count: 0, selfBytes: 0 };
    const deltaCount = afterInfo.count - beforeInfo.count;
    const deltaKB = Math.round((afterInfo.selfBytes - beforeInfo.selfBytes) / 1024);
    if (deltaCount > 0 || deltaKB > 16) {
      deltas.push({
        name,
        beforeCount: beforeInfo.count,
        afterCount: afterInfo.count,
        deltaCount,
        deltaKB,
      });
    }
  }
  return {
    topByDeltaKB: [...deltas].sort((a, b) => b.deltaKB - a.deltaKB).slice(0, 25),
    topByDeltaCount: [...deltas].sort((a, b) => b.deltaCount - a.deltaCount).slice(0, 25),
    detachedBefore: before.detachedCount,
    detachedAfter: after.detachedCount,
    detachedByClassBefore: before.detachedByClass,
    detachedByClassAfter: after.detachedByClass,
    retainerPathsAfter: after.retainerPaths,
  };
}

const STATES = (at: number): CheckState =>
  at % 25 === 12 ? "contradicted" : at % 9 === 5 ? "unsupported" : "supported";

function longNote(citations: readonly Citation[]): PlannedBlock[] {
  const blocks: PlannedBlock[] = [];
  for (let at = 0; at < LONG; at += 5) {
    if (at % 50 === 0) blocks.push({ heading: `Part ${at / 50 + 1}` });
    blocks.push({
      runs: Array.from({ length: 5 }, (_, n) => at + n).flatMap((each) => {
        const citation = citations[each % citations.length];
        if (!citation) throw new Error("No Citation to give.");
        const check = {
          id: `check-${each}`,
          state: STATES(each),
          text: citation.quote,
          evidence: citation,
        };
        return [{ check }, { citation }, { text: " " }];
      }),
    });
  }
  return blocks;
}

async function settleDocs(window: Page, count: number): Promise<Document[]> {
  let docs: Document[] = [];
  await expect
    .poll(
      async () => {
        docs = await viaCore(window, (core) => core.listDocuments(), null);
        return (
          docs.length >= count &&
          docs.every((d) => ["ready", "failed", "no-text", "unreadable"].includes(d.status))
        );
      },
      { timeout: 120_000, intervals: [1_000] },
    )
    .toBe(true);
  return docs;
}

async function buildCitations(window: Page, lines: readonly string[]): Promise<Citation[]> {
  return viaCore(
    window,
    async (core, given) => {
      const out: Citation[] = [];
      for (const line of given) {
        const results = await core.searchPassages(line);
        const hit = results.find((r) => r.text.includes(line));
        if (!hit) continue;
        const citation = await core.citePassage({ passageId: hit.passageId, text: line });
        if (citation) out.push(citation);
      }
      return out;
    },
    [...lines],
  );
}

async function closeTabFor(
  window: Page,
  match: (item: {
    kind: string;
    mindId?: string;
    documentId?: string;
    canvasId?: string;
  }) => boolean,
): Promise<boolean> {
  const layout = await viaCore(window, (core) => core.getLayout("main"), null);
  for (const group of layout.groups) {
    for (const tab of group.tabs) {
      if (
        match(tab.item as { kind: string; mindId?: string; documentId?: string; canvasId?: string })
      ) {
        await viaCore(
          window,
          (core, tabId) => core.changeLayout("main", { type: "close", tabId }),
          tab.id,
        );
        return true;
      }
    }
  }
  return false;
}

async function domBreakdown(window: Page) {
  return window.evaluate(() => {
    const all = document.querySelectorAll("*");
    const byTag: Record<string, number> = {};
    const byTestId: Record<string, number> = {};
    for (const el of all) {
      byTag[el.tagName] = (byTag[el.tagName] ?? 0) + 1;
      const tid = el.getAttribute("data-testid");
      if (tid) byTestId[tid] = (byTestId[tid] ?? 0) + 1;
    }
    const editor = document.querySelector('[data-testid="mind-editor"]');
    const claimMarks = document.querySelectorAll('[data-testid="claim-mark"]');
    const citations = document.querySelectorAll('[data-testid="citation"]');
    const topTestIds = Object.entries(byTestId)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20);
    return {
      totalConnected: all.length,
      insideMindEditor: editor ? editor.querySelectorAll("*").length : 0,
      claimMarkCount: claimMarks.length,
      nodesPerClaimMark:
        claimMarks.length > 0
          ? Math.round(
              ([...claimMarks].reduce((s, el) => s + 1 + el.querySelectorAll("*").length, 0) /
                claimMarks.length) *
                100,
            ) / 100
          : 0,
      citationCount: citations.length,
      nodesPerCitation:
        citations.length > 0
          ? Math.round(
              ([...citations].reduce((s, el) => s + 1 + el.querySelectorAll("*").length, 0) /
                citations.length) *
                100,
            ) / 100
          : 0,
      topTags: Object.entries(byTag)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12),
      topTestIds,
    };
  });
}

test.describe("Long-day retention audit", () => {
  let dataDir = "";
  let corpusDir = "";
  let binDir = "";

  test.beforeEach(async () => {
    dataDir = await createDataFolder();
    corpusDir = await createDataFolder();
    binDir = await createDataFolder();
    await mkdir(OUT_DIR, { recursive: true });
  });

  test.afterEach(async () => {
    for (const dir of [dataDir, corpusDir, binDir]) {
      if (dir) await removeDataFolder(dir);
    }
  });

  test("Part 1: Long Note 10x open/type/close with forced GC + 3x switch pattern", async () => {
    test.setTimeout(15 * 60_000);
    const { app, window } = await launchApp(dataDir);
    const cdpSession = await openCdp(window);
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);

      // Build 50 corpus files (~600 lines) -> 500 real Citations -> 500-claim Long Note.
      const files = await writeCorpus(corpusDir, { first: 1, count: 50, lines: 12 });
      await viaCore(
        window,
        (core, paths) => core.addDocuments(paths),
        files.map((f) => join(corpusDir, f.path)),
      );
      await settleDocs(window, 50);
      const lines = files.flatMap((f) => f.lines).slice(0, LONG);
      const citations = await buildCitations(window, lines);
      expect(citations.length).toBeGreaterThan(400);

      const makeMind = async (title: string, blocks: PlannedBlock[]) =>
        viaCore(
          window,
          async (core, [name, bytes]) => {
            const mind = await core.createMind({ title: name });
            await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
            await core.saveCheckpoint(mind.id, "idle");
            await core.closeMind(mind.id);
            return mind.id;
          },
          [title, Array.from(noteUpdate(blocks))] as const,
        );

      const elsewhereId = await makeMind("Elsewhere note", [
        { heading: "Short note" },
        { runs: [{ text: "Kept open in tab 1 while the long note opens and closes." }] },
      ]);
      const longId = await makeMind("Harbour plan, checked", longNote(citations));

      // Open elsewhere in Tab 1 so closing Long Note leaves a clean base tab.
      await viaCore(
        window,
        (core, id) =>
          core.changeLayout("main", {
            type: "open",
            item: { kind: "mind", mindId: id },
            where: { in: "place" },
          }),
        elsewhereId,
      );
      await expect(window.locator(`article[data-mind-id="${elsewhereId}"]`)).toBeVisible();
      await window.waitForTimeout(500);

      const baseline = await sample(app, window, cdpSession, true);
      const openCloseRounds: {
        round: number;
        openBeforeGc: Sample;
        openAfterGc: Sample;
        closedBeforeGc: Sample;
        closedAfterGc: Sample;
      }[] = [];

      let snapClosed2: SnapshotSummary | null = null;
      let snapClosed10: SnapshotSummary | null = null;
      let openDomBreakdown: Awaited<ReturnType<typeof domBreakdown>> | null = null;
      const marksSelector = `article[data-mind-id="${longId}"] [data-testid="claim-mark"]:not([data-check="checking"])`;

      for (let round = 1; round <= ROUNDS; round++) {
        await viaCore(
          window,
          (core, id) =>
            core.changeLayout("main", {
              type: "open",
              item: { kind: "mind", mindId: id },
            }),
          longId,
        );
        await expect(window.locator(marksSelector)).toHaveCount(LONG, { timeout: 30_000 });
        const middle = window.locator(`article[data-mind-id="${longId}"] .ProseMirror > p`).nth(50);
        await middle.scrollIntoViewIfNeeded();
        await pointAndClick(window, middle);
        await window.keyboard.press("End");
        await window.keyboard.type("a");
        await window.waitForTimeout(150);

        const openBeforeGc = await sample(app, window, cdpSession, false);
        const openAfterGc = await sample(app, window, cdpSession, true);
        if (round === 1) openDomBreakdown = await domBreakdown(window);

        const closed = await closeTabFor(window, (i) => i.kind === "mind" && i.mindId === longId);
        expect(closed).toBe(true);
        await expect(window.locator(`article[data-mind-id="${longId}"]`)).toHaveCount(0);
        await window.waitForTimeout(300);

        const closedBeforeGc = await sample(app, window, cdpSession, false);
        const closedAfterGc = await sample(app, window, cdpSession, true);

        openCloseRounds.push({
          round,
          openBeforeGc,
          openAfterGc,
          closedBeforeGc,
          closedAfterGc,
        });

        if (round === 2) {
          const raw = await captureHeapSnapshot(cdpSession);
          snapClosed2 = analyzeHeapSnapshot(raw, [
            "Editor",
            "EditorView",
            "YDoc",
            "Doc",
            "UndoManager",
            "FiberNode",
            "MutationObserver",
            "ResizeObserver",
          ]);
        }
        if (round === ROUNDS) {
          const raw = await captureHeapSnapshot(cdpSession);
          snapClosed10 = analyzeHeapSnapshot(raw, [
            "Editor",
            "EditorView",
            "YDoc",
            "Doc",
            "UndoManager",
            "FiberNode",
            "MutationObserver",
            "ResizeObserver",
          ]);
        }
      }

      // Phase B: Reproduce versions.audit.ts's 3-open switch pattern (long Note stays open in tab strip).
      const switchRounds: { round: number; beforeGc: Sample; afterGc: Sample }[] = [];
      for (let n = 1; n <= 3; n++) {
        await viaCore(
          window,
          (core, id) =>
            core.changeLayout("main", {
              type: "open",
              item: { kind: "mind", mindId: id },
              where: { in: "place" },
            }),
          elsewhereId,
        );
        await window.getByTestId("sidebar-all").click();
        await window.waitForTimeout(400);
        const item = allItemByKey(window, `mind:${longId}`);
        await expect(item).toBeVisible({ timeout: 15_000 });
        await pointAndClick(window, item.getByTestId("all-open"));
        await expect(window.locator(marksSelector)).toHaveCount(LONG, { timeout: 30_000 });
        await window.waitForTimeout(1_000);
        const beforeGc = await sample(app, window, cdpSession, false);
        const afterGc = await sample(app, window, cdpSession, true);
        switchRounds.push({ round: n, beforeGc, afterGc });
      }
      const switchOpenBreakdown = await domBreakdown(window);
      await closeTabFor(window, (i) => i.kind === "mind" && i.mindId === longId);
      await closeTabFor(window, (i) => i.kind === "library");
      await window.waitForTimeout(300);
      const afterSwitchClosed = await sample(app, window, cdpSession, true);

      const snapshotDiff =
        snapClosed2 && snapClosed10 ? diffSnapshots(snapClosed2, snapClosed10) : null;

      const report = {
        baseline,
        openCloseRounds,
        openDomBreakdown,
        switchRounds,
        switchOpenBreakdown,
        afterSwitchClosed,
        snapshotDiff,
      };
      await writeFile(join(OUT_DIR, "part1-long-note.json"), JSON.stringify(report, null, 2));

      console.log("\n=== PART 1: LONG NOTE 10x OPEN/TYPE/CLOSE (AFTER FORCED GC) ===");
      console.log("Baseline:", JSON.stringify(baseline));
      for (const r of openCloseRounds) {
        console.log(
          `R${r.round} OPEN(gc): nodes=${r.openAfterGc.nodes} conn=${r.openAfterGc.connectedNodes} det=${r.openAfterGc.detachedEst} listeners=${r.openAfterGc.jsEventListeners} heap=${r.openAfterGc.heapUsedMB}MB tab=${r.openAfterGc.tabMB}MB brw=${r.openAfterGc.browserMB}MB | CLOSED(gc): nodes=${r.closedAfterGc.nodes} conn=${r.closedAfterGc.connectedNodes} det=${r.closedAfterGc.detachedEst} listeners=${r.closedAfterGc.jsEventListeners} heap=${r.closedAfterGc.heapUsedMB}MB tab=${r.closedAfterGc.tabMB}MB brw=${r.closedAfterGc.browserMB}MB`,
        );
      }
      console.log("=== PART 1B: 3x SWITCH (versions.audit.ts pattern) ===");
      for (const s of switchRounds) {
        console.log(
          `Switch R${s.round} BEFORE-GC: nodes=${s.beforeGc.nodes} conn=${s.beforeGc.connectedNodes} heap=${s.beforeGc.heapUsedMB}MB tab=${s.beforeGc.tabMB}MB | AFTER-GC: nodes=${s.afterGc.nodes} conn=${s.afterGc.connectedNodes} heap=${s.afterGc.heapUsedMB}MB tab=${s.afterGc.tabMB}MB`,
        );
      }
      console.log("After closing switch tabs (gc):", JSON.stringify(afterSwitchClosed));
      console.log("Open DOM breakdown:", JSON.stringify(openDomBreakdown));
      if (snapshotDiff) {
        console.log(
          "Snapshot diff R2->R10 closed: detached",
          snapshotDiff.detachedBefore,
          "->",
          snapshotDiff.detachedAfter,
        );
        console.log("Top delta KB:", JSON.stringify(snapshotDiff.topByDeltaKB.slice(0, 12)));
        console.log("Top delta count:", JSON.stringify(snapshotDiff.topByDeltaCount.slice(0, 12)));
        console.log("Retainers:", JSON.stringify(snapshotDiff.retainerPathsAfter, null, 2));
      }
    } finally {
      await cdpSession.detach().catch(() => undefined);
      await app.close();
    }
  });

  test("Part 2 (gaps not in #5168): Word viewer, Word as Note, Conversation column, Settings, Canvas (10x each)", async () => {
    test.setTimeout(15 * 60_000);
    await installProgram(
      programAt(binDir, "claude"),
      join(__dirname, "..", "fixtures", "fakeClaudeCode.mjs"),
    );
    await writeFile(join(binDir, "mode"), "plan");
    const { app, window } = await launchApp(dataDir, {
      ownAi: programAt(binDir, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(binDir, "mode") },
    });
    const cdpSession = await openCdp(window);
    const results: Record<
      string,
      { baseline: Sample; rounds: { round: number; closed: Sample }[]; snapDiff?: unknown }
    > = {};

    try {
      await acceptPlainTextKeys(window);
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);

      // Prepare Word file, base Note, Word-imported Note, and Canvas.
      const docxPath = join(corpusDir, "Harbour memo.docx");
      await writeFile(
        docxPath,
        docxOf(
          Array.from({ length: 40 }, (_, i) => ({
            text: `Section ${i + 1}: Harbour ferry traffic reached ${1200 + i * 15} trips.`,
          })),
        ),
      );
      await viaCore(window, (core, p) => core.addDocuments([p]), docxPath);
      const [wordDoc] = await settleDocs(window, 1);
      expect(wordDoc).toBeDefined();

      const baseMindId = await viaCore(
        window,
        async (core) => (await core.createMind({ title: "Base note" })).id,
        null,
      );
      const wordMindId = await viaCore(
        window,
        async (core, p) => {
          const imported = await core.importWordFile({ path: p, origin: "own" });
          if (!imported.ok) throw new Error(`Word import refused: ${imported.refusal}`);
          return imported.mind.id;
        },
        docxPath,
      );
      await viaCore(window, (core, id) => core.closeMind(id), wordMindId);

      // Connect stand-in Claude Code (reading all folders so Base note can ask) & publish one Canvas.
      const agent = await connectCanvasAgent(window, "Claude Code", "claude-code");
      const canvasId = await publishCanvas(
        agent,
        "Harbour summary",
        "<html><body><h1>Harbour summary</h1><p>Ferry trips rose 12%.</p></body></html>",
      );
      await agent.close();
      await viaCore(
        window,
        async (core, allId) => {
          const [pairing] = (await core.getAgents()).pairings;
          if (pairing) await core.updateAgent(pairing.id, { folderIds: [allId], propose: true });
        },
        ALL_SHARED_ID,
      );
      await closeTabFor(window, (i) => i.kind === "canvas" && i.canvasId === canvasId);

      await viaCore(
        window,
        (core, id) =>
          core.changeLayout("main", {
            type: "open",
            item: { kind: "mind", mindId: id },
            where: { in: "place" },
          }),
        baseMindId,
      );
      await expect(window.locator(`article[data-mind-id="${baseMindId}"]`)).toBeVisible();

      const measureSurface = async (
        name: string,
        openOnce: () => Promise<void>,
        closeOnce: () => Promise<void>,
      ) => {
        await window.waitForTimeout(250);
        const baseline = await sample(app, window, cdpSession, true);
        const rounds: { round: number; closed: Sample }[] = [];
        let snap2: SnapshotSummary | null = null;
        let snap10: SnapshotSummary | null = null;
        for (let r = 1; r <= ROUNDS; r++) {
          await openOnce();
          await window.waitForTimeout(150);
          await closeOnce();
          await window.waitForTimeout(250);
          const closed = await sample(app, window, cdpSession, true);
          rounds.push({ round: r, closed });
          if (r === 2) snap2 = analyzeHeapSnapshot(await captureHeapSnapshot(cdpSession));
          if (r === ROUNDS) snap10 = analyzeHeapSnapshot(await captureHeapSnapshot(cdpSession));
        }
        const r2 = rounds[1]?.closed;
        const r10 = rounds[ROUNDS - 1]?.closed;
        const grew =
          r2 &&
          r10 &&
          (r10.nodes - r2.nodes > 50 ||
            r10.jsEventListeners - r2.jsEventListeners > 20 ||
            r10.heapUsedMB - r2.heapUsedMB > 5);
        const snapDiff = grew && snap2 && snap10 ? diffSnapshots(snap2, snap10) : undefined;
        results[name] = { baseline, rounds, ...(snapDiff && { snapDiff }) };
        console.log(
          `[Surface ${name}] base=(n:${baseline.nodes},conn:${baseline.connectedNodes},l:${baseline.jsEventListeners},h:${baseline.heapUsedMB}MB) r2=(n:${r2?.nodes},conn:${r2?.connectedNodes},l:${r2?.jsEventListeners},h:${r2?.heapUsedMB}MB) r10=(n:${r10?.nodes},conn:${r10?.connectedNodes},l:${r10?.jsEventListeners},h:${r10?.heapUsedMB}MB) tab=${r10?.tabMB}MB brw=${r10?.browserMB}MB`,
        );
        if (r2 && r10 && r10.nodes !== r2.nodes) {
          console.log(
            `[Surface ${name} ROUNDS]`,
            rounds
              .map(
                (each) =>
                  `R${each.round}:${each.closed.nodes}(c${each.closed.connectedNodes},l${each.closed.jsEventListeners})`,
              )
              .join(" "),
          );
        }
        if (snapDiff) {
          console.log(
            `[Surface ${name} DIFF] detached ${snapDiff.detachedBefore}->${snapDiff.detachedAfter}`,
            JSON.stringify(snapDiff.topByDeltaKB.slice(0, 8)),
          );
          if (snapDiff.retainerPathsAfter.length > 0) {
            console.log(
              `[Surface ${name} RETAINERS]`,
              JSON.stringify(snapDiff.retainerPathsAfter.slice(0, 4)),
            );
          }
        }
      };

      // 1. Word file in viewer
      await measureSurface(
        "word-viewer",
        async () => {
          await viaCore(
            window,
            (core, id) =>
              core.changeLayout("main", {
                type: "open",
                item: { kind: "document", documentId: id },
              }),
            wordDoc?.id ?? "",
          );
          await expect(window.locator(".docx-view .docx-wrapper")).toBeVisible({ timeout: 20_000 });
        },
        async () => {
          await closeTabFor(window, (i) => i.kind === "document" && i.documentId === wordDoc?.id);
          await expect(window.locator(".docx-view")).toHaveCount(0);
        },
      );

      // 2. Word file as a Note
      await measureSurface(
        "word-as-note",
        async () => {
          await viaCore(
            window,
            (core, id) =>
              core.changeLayout("main", {
                type: "open",
                item: { kind: "mind", mindId: id },
              }),
            wordMindId,
          );
          const editor = window
            .locator(`article[data-mind-id="${wordMindId}"] .ProseMirror > p`)
            .first();
          await expect(editor).toBeVisible({ timeout: 20_000 });
          await pointAndClick(window, editor);
          await window.keyboard.press("End");
          await window.keyboard.type("x");
        },
        async () => {
          await closeTabFor(window, (i) => i.kind === "mind" && i.mindId === wordMindId);
          await expect(window.locator(`article[data-mind-id="${wordMindId}"]`)).toHaveCount(0);
        },
      );

      // 3. Conversation column opened and closed (send one turn first so the conversation has turns)
      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const input = group.getByTestId("note-ask-input");
      await pointAndClick(window, input);
      await window.keyboard.type("Summarise the harbour memo");
      await window.keyboard.press("Enter");
      await expect
        .poll(
          async () => {
            const turns = await viaCore(
              window,
              (core, id) => core.noteTurnsForMind(id),
              baseMindId,
            );
            return turns.length > 0 && turns.at(-1)?.outcome === "landed";
          },
          { timeout: 30_000 },
        )
        .toBe(true);

      // Move conversation to the left column once so each round opens and closes the column cleanly.
      await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
      await expect(group.getByTestId("note-ask-panel")).toBeVisible({ timeout: 10_000 });
      await fromConversationMenu(window, group, "conversation-move-left");
      await expect(window.getByTestId("note-column")).toBeVisible({ timeout: 10_000 });
      await fromConversationMenu(window, window.getByTestId("note-column"), "note-column-close");
      await expect(window.getByTestId("note-column")).toHaveCount(0);

      await measureSurface(
        "conversation-column",
        async () => {
          await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
          await expect(window.getByTestId("note-column")).toBeVisible({ timeout: 10_000 });
        },
        async () => {
          await fromConversationMenu(
            window,
            window.getByTestId("note-column"),
            "note-column-close",
          );
          await expect(window.getByTestId("note-column")).toHaveCount(0);
        },
      );

      // 4. Settings opened and closed
      await measureSurface(
        "settings",
        async () => {
          const settings = await openSettings(window, "ai");
          await settings.getByTestId("settings-nav-general").click();
        },
        async () => {
          await window.getByTestId("settings-close").click();
          await expect(window.getByTestId("settings")).toHaveCount(0);
        },
      );

      // 5. Canvas page opened and closed
      await measureSurface(
        "canvas",
        async () => {
          await viaCore(
            window,
            (core, id) =>
              core.changeLayout("main", {
                type: "open",
                item: { kind: "canvas", canvasId: id },
              }),
            canvasId,
          );
          await showCanvasTab(window, canvasId);
        },
        async () => {
          await closeTabFor(window, (i) => i.kind === "canvas" && i.canvasId === canvasId);
          await expect(
            window.locator(`[data-testid="canvas-tab"][data-canvas-id="${canvasId}"]`),
          ).toHaveCount(0);
        },
      );

      await writeFile(join(OUT_DIR, "part2-surfaces.json"), JSON.stringify(results, null, 2));
    } finally {
      await cdpSession.detach().catch(() => undefined);
      await app.close();
    }
  });
});
