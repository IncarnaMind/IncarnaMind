import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { type Document, MIND_CONTENT_FIELD, type MindContentSnapshot } from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { readOpinionSentences } from "../../src/shared/opinions";
import type { LiveCoreHost } from "./hostTypes";

const mindSchema = getSchema(noteExtensions());

export type NoteTruthExpected = "supported" | "contradicted" | "not-found" | "own-view";

export interface NoteTruthItem {
  readonly index: number;
  readonly blockId: string;
  readonly text: string;
  readonly expected: NoteTruthExpected;
}

export interface NoteTruthGrade {
  readonly total: number;
  readonly right: number;
  readonly wrong: number;
  readonly neverReported: number;
  readonly byExpected: Record<
    NoteTruthExpected,
    { total: number; right: number; wrong: number; neverReported: number }
  >;
  readonly sampleMismatches: {
    index: number;
    expected: NoteTruthExpected;
    actual: string;
    text: string;
  }[];
}

export interface CheckTraceMetrics {
  readonly requestsByTool: Record<string, number>;
  readonly firstDrawSentences: number | null;
  readonly firstDrawBytes: number | null;
  readonly firstDrawWireBytes: number | null;
  readonly reportCheckEndMs: number[];
}

export interface MarkTimingSummary {
  readonly firstMarkMs: number | null;
  readonly longestGapMs: number;
  readonly totalMs: number;
  readonly markLandingsMs: number[];
}

function toBytes(state: MindContentSnapshot["state"]): Uint8Array {
  return state instanceof Uint8Array ? state : Uint8Array.from(state);
}

/** Counts settled verdict marks on a Note snapshot — never counts `"checking"` marks (#4036). */
export function countSettledMarks(snapshot: MindContentSnapshot | null): number {
  if (!snapshot) return 0;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, toBytes(snapshot.state));
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const pmDoc = yXmlFragmentToProseMirrorRootNode(fragment, mindSchema);
    let count = 0;
    for (const span of claimSpans(pmDoc, null)) {
      if (span.check.state !== "checking") count += 1;
    }
    return count;
  } finally {
    doc.destroy();
  }
}

/** The longest time with no new mark, from the start to the end, and when it began. */
export function longestGapOf(landingsMs: readonly number[], totalMs: number) {
  const clamped = (ms: number) => Math.max(0, Math.round(ms));
  let longest = { ms: 0, fromMs: 0 };
  let from = 0;
  for (const at of [...landingsMs.map(clamped).sort((a, b) => a - b), clamped(totalMs)]) {
    if (at - from > longest.ms) longest = { ms: at - from, fromMs: from };
    from = at;
  }
  return longest;
}

export const computeLongestGapMs = (landingsMs: readonly number[], totalMs: number): number =>
  longestGapOf(landingsMs, totalMs).ms;

/**
 * Tracks when settled verdict marks actually land on the Note via `mind.update` (#4036).
 * Only settled marks (`state !== "checking"`) advance the counter; `"checking"` spinners are never
 * counted as a first mark.
 */
export async function startMarkLandingTracker(
  host: LiveCoreHost,
  mindId: string,
  startedAtMs: number,
  initialSettled = 0,
): Promise<{
  stop(): Promise<void>;
  summary(totalMs: number, fallbackLandingsMs?: readonly number[]): MarkTimingSummary;
}> {
  const landingsMs: number[] = [];
  let maxSettled = initialSettled;
  let pendingRead: Promise<void> = Promise.resolve();
  let stopped = false;

  const inspectAt = (observedAtMs: number) => {
    if (stopped) return;
    pendingRead = pendingRead.then(async () => {
      try {
        const snap = await host.readMindSnapshot(mindId);
        const settled = countSettledMarks(snap);
        if (settled > maxSettled) {
          maxSettled = settled;
          landingsMs.push(Math.max(0, Math.round(observedAtMs - startedAtMs)));
        }
      } catch {
        // Host closed mid-read; ignore.
      }
    });
  };

  const unsub = host.onMindUpdate
    ? await host.onMindUpdate((ev) => {
        if (ev.mindId === mindId) inspectAt(Date.now());
      })
    : () => undefined;

  return {
    async stop() {
      stopped = true;
      unsub();
      await pendingRead;
    },
    summary(totalMs: number, fallbackLandingsMs?: readonly number[]): MarkTimingSummary {
      const effective =
        landingsMs.length > 0
          ? landingsMs
          : (fallbackLandingsMs ?? []).map((ms) => Math.max(0, Math.round(ms)));
      const sorted = [...effective].sort((a, b) => a - b);
      return {
        firstMarkMs: sorted[0] ?? null,
        longestGapMs: computeLongestGapMs(sorted, totalMs),
        totalMs: Math.max(0, Math.round(totalMs)),
        markLandingsMs: sorted,
      };
    },
  };
}

export async function collectJsonlFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectJsonlFiles(full)));
    } else if (entry.name.endsWith(".jsonl")) {
      files.push(full);
    }
  }
  return files;
}

const PRELOADED_CHECK_RE = /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/g;

const isToolNamed = (toolName: string, base: string): boolean =>
  toolName === base || toolName.endsWith(`__${base}`);

function collectPreloadedCheckStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.includes("<preloaded-check-data>")) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPreloadedCheckStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const field of Object.values(value)) collectPreloadedCheckStrings(field, out);
  }
}

/**
 * Reads `request-traces` written during a Check run to report requests by Tool and the first
 * draw's sentence count and payload bytes — from either `check_mind_yourself` (background Check)
 * or `<preloaded-check-data>` in `program.send` (Note's conversation Check) (#4036).
 */
export async function readCheckTraceMetrics(
  runDataDir: string,
  sinceIso: string,
  startedAtMs?: number,
): Promise<CheckTraceMetrics> {
  const files = await collectJsonlFiles(join(runDataDir, "request-traces"));
  const requestsByTool: Record<string, number> = {};
  const firstDrawCandidates: {
    at: string;
    sentences: number;
    bytes: number;
    wireBytes: number | null;
  }[] = [];
  const reportCheckEndMs: number[] = [];

  for (const file of files) {
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let parsed: {
        at?: string;
        event?: string;
        data?: {
          name?: string;
          ok?: boolean;
          resultBytes?: number;
          result?: unknown;
        };
      };
      try {
        parsed = JSON.parse(line) as typeof parsed;
      } catch {
        continue;
      }
      if (parsed.at && parsed.at < sinceIso) continue;
      if (parsed.event === "program.send") {
        const texts: string[] = [];
        collectPreloadedCheckStrings(parsed.data, texts);
        for (const text of texts) {
          for (const match of text.matchAll(PRELOADED_CHECK_RE)) {
            const jsonText = match[1];
            if (!jsonText) continue;
            try {
              const payload = JSON.parse(jsonText) as { sentences?: unknown[] };
              if (Array.isArray(payload.sentences) && payload.sentences.length > 0) {
                firstDrawCandidates.push({
                  at: parsed.at ?? "",
                  sentences: payload.sentences.length,
                  bytes: Buffer.byteLength(jsonText, "utf8"),
                  wireBytes: Buffer.byteLength(match[0], "utf8"),
                });
              }
            } catch {
              // ignore malformed preloaded check block
            }
          }
        }
        continue;
      }
      if (parsed.event !== "tool.end") continue;
      const toolName = parsed.data?.name;
      if (!toolName) continue;
      requestsByTool[toolName] = (requestsByTool[toolName] ?? 0) + 1;

      if (
        isToolNamed(toolName, "report_check") &&
        parsed.data?.ok === true &&
        parsed.at &&
        startedAtMs !== undefined
      ) {
        const atMs = Date.parse(parsed.at);
        if (Number.isFinite(atMs)) {
          reportCheckEndMs.push(Math.max(0, Math.round(atMs - startedAtMs)));
        }
      }

      if (isToolNamed(toolName, "check_mind_yourself") && parsed.data?.ok === true) {
        type DrawPayload = { sentences?: unknown[] };
        const rawResult = parsed.data.result as
          | ({
              content?: { type?: string; text?: string }[];
              structuredContent?: DrawPayload;
            } & DrawPayload)
          | undefined;
        const textVal = rawResult?.content?.[0]?.text;
        let payload: DrawPayload | undefined = rawResult?.structuredContent ?? rawResult;
        if (!Array.isArray(payload?.sentences) && typeof textVal === "string") {
          try {
            payload = JSON.parse(textVal) as DrawPayload;
          } catch {
            payload = undefined;
          }
        }
        const sentences = payload?.sentences;
        if (Array.isArray(sentences) && sentences.length > 0) {
          const bytes =
            typeof textVal === "string"
              ? Buffer.byteLength(textVal, "utf8")
              : Buffer.byteLength(JSON.stringify(payload), "utf8");
          const wireBytes =
            typeof parsed.data.resultBytes === "number" ? parsed.data.resultBytes : null;
          firstDrawCandidates.push({
            at: parsed.at ?? "",
            sentences: sentences.length,
            bytes,
            wireBytes,
          });
        }
      }
    }
  }

  firstDrawCandidates.sort((a, b) => a.at.localeCompare(b.at));
  const first = firstDrawCandidates[0];
  reportCheckEndMs.sort((a, b) => a - b);
  return {
    requestsByTool,
    firstDrawSentences: first ? first.sentences : null,
    firstDrawBytes: first ? first.bytes : null,
    firstDrawWireBytes: first ? first.wireBytes : null,
    reportCheckEndMs,
  };
}

function actualCategoryOf(shownState: string): string {
  if (shownState === "supported") return "supported";
  if (shownState === "contradicted") return "contradicted";
  if (shownState === "own-view") return "own-view";
  if (shownState === "unsupported") return "not-found";
  return shownState;
}

/** Grades every planted sentence against its expected verdict (`right + wrong + neverReported === total`). */
export function gradeNoteTruth(
  snapshot: MindContentSnapshot | null,
  truth: readonly NoteTruthItem[],
  documents: readonly Document[] = [],
  folderId: string | null = null,
): NoteTruthGrade {
  const actualByBlock = new Map<string, string>();
  const versions = new Map(documents.map((d) => [d.id, d.contentHash]));
  if (snapshot) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, toBytes(snapshot.state));
      for (const opinion of readOpinionSentences(doc)) {
        if (opinion.blockId) actualByBlock.set(opinion.blockId, "own-view");
      }
      const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const pmDoc = yXmlFragmentToProseMirrorRootNode(fragment, mindSchema);
      for (const span of claimSpans(pmDoc, null)) {
        if (span.check.state === "checking") continue;
        const resolved = pmDoc.resolve(span.from);
        const blockId = String(resolved.parent.attrs?.id ?? "");
        if (!blockId) continue;
        const shown = claimCheckShown(span.check, {
          footing: "not-yet-known",
          text: span.sentence.text,
          versions,
          folderId,
          scope: null,
        });
        actualByBlock.set(blockId, actualCategoryOf(shown.state));
      }
    } finally {
      doc.destroy();
    }
  }

  const byExpected: NoteTruthGrade["byExpected"] = {
    supported: { total: 0, right: 0, wrong: 0, neverReported: 0 },
    contradicted: { total: 0, right: 0, wrong: 0, neverReported: 0 },
    "not-found": { total: 0, right: 0, wrong: 0, neverReported: 0 },
    "own-view": { total: 0, right: 0, wrong: 0, neverReported: 0 },
  };
  let right = 0;
  let wrong = 0;
  let neverReported = 0;
  const sampleMismatches: NoteTruthGrade["sampleMismatches"] = [];

  for (const item of truth) {
    const bucket = byExpected[item.expected];
    bucket.total += 1;
    const actual = actualByBlock.get(item.blockId);
    if (!actual) {
      neverReported += 1;
      bucket.neverReported += 1;
      if (sampleMismatches.length < 20) {
        sampleMismatches.push({
          index: item.index,
          expected: item.expected,
          actual: "unmarked",
          text: item.text,
        });
      }
    } else if (actual === item.expected) {
      right += 1;
      bucket.right += 1;
    } else {
      wrong += 1;
      bucket.wrong += 1;
      if (sampleMismatches.length < 20) {
        sampleMismatches.push({
          index: item.index,
          expected: item.expected,
          actual,
          text: item.text,
        });
      }
    }
  }

  return {
    total: truth.length,
    right,
    wrong,
    neverReported,
    byExpected,
    sampleMismatches,
  };
}

export function formatToolCounts(counts: Readonly<Record<string, number>>): string {
  const entries = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return "none";
  return entries.map(([name, count]) => `${name}:${count}`).join(", ");
}
