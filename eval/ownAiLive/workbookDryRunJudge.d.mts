export interface WorkbookDryRunEntry {
  handle: string;
  line: string;
}

export function extractWorkbookHandles(
  passages: readonly unknown[],
  preferredRefs?: readonly string[],
): WorkbookDryRunEntry[];

export function judgeWorkbookCell(
  sentence: Record<string, unknown>,
  batchPassages: readonly unknown[],
  rowCache: Map<string, WorkbookDryRunEntry>,
  searchFn?: (query: string) => Promise<Record<string, unknown> | null>,
  readPassageFn?: (passageId: string) => Promise<Record<string, unknown> | null>,
): Promise<Record<string, unknown>>;
