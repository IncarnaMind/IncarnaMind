import type { DryRunExtractedHandle } from "./shapeRegistry";

export interface WorkbookDryRunEntry {
  handle: DryRunExtractedHandle["token"];
  line: string;
}

export function extractWorkbookHandles(
  passages: readonly unknown[],
  preferredRefs?: readonly string[],
): WorkbookDryRunEntry[];

export function cacheLibraryRows(
  handles: readonly DryRunExtractedHandle[],
  rowCache: Map<string, WorkbookDryRunEntry>,
): void;

export function judgeWorkbookCell(
  sentence: Record<string, unknown>,
  batchPassages: readonly unknown[],
  rowCache: Map<string, WorkbookDryRunEntry>,
): Record<string, unknown>;
