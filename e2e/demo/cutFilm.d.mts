import type { ParsedStreamEvent } from "./terminalPane.mjs";

export const OUT_WIDTH: number;
export const OUT_HEIGHT: number;
export const OUT_FPS: number;
export const GIF_WIDTH: number;
export const GIF_FPS: number;
export const MAX_GIF_BYTES: number;

export interface CutSegmentSpec {
  id: string;
  label: string;
  part: "agent-side" | "agent-main" | "meeting";
  from: { mark: string; offset?: number };
  to: { mark: string; offset?: number };
  compressIdle?: { maxGapSeconds: number; keepGapSeconds: number };
  maxDuration?: number;
}

export interface ResolvedCutSegment {
  id: string;
  label: string;
  part: "agent-side" | "agent-main" | "meeting";
  framing: "side-by-side" | "app-alone";
  spans: [number, number][];
  outStart: number;
  outEnd: number;
  duration: number;
}

export interface ResolvedCutPlan {
  totalSeconds: number;
  segments: ResolvedCutSegment[];
}

export const CUT_SEGMENTS: readonly CutSegmentSpec[];

export function compressIdleSpans(
  start: number,
  end: number,
  activityTimes: readonly number[],
  options: { maxGapSeconds: number; keepGapSeconds: number },
): [number, number][];

export interface TakeInput {
  language?: string;
  outcome?: string;
  started?: number;
  marks?: Record<string, number>;
}

export function validateTakeMarks(
  take: TakeInput | null | undefined,
  label: string,
  expectedOutcome: string,
  parts: readonly string[],
): void;

export function resolveCutPlan(
  agentTake: TakeInput | null,
  meetingTake: TakeInput | null,
  streamEvents?: readonly ParsedStreamEvent[],
): ResolvedCutPlan;

export function cutLanguageTake(options: {
  takeDir: string;
  outDir?: string;
  prefix?: string;
  ffmpeg?: string;
}): Promise<{
  language: string;
  totalSeconds: number;
  segments: number;
  mp4Path: string;
  mp4Bytes: number;
  gifPath: string;
  gifBytes: number;
  gifColors: number;
  planPath: string;
}>;
