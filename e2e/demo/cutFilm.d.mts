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

export function resolveCutPlan(
  agentTake: { language?: string; started?: number; marks?: Record<string, number> } | null,
  meetingTake: { language?: string; started?: number; marks?: Record<string, number> } | null,
  streamEvents?: readonly ParsedStreamEvent[],
): ResolvedCutPlan;
