export const MAX_TOOL_INPUT_CHARS: number;

export function clipToolInputText(raw: string): string | null;

export function extractToolCallInputText(input: {
  readonly name?: string | null;
  readonly title?: string | null;
  readonly toolKind?: string | null;
  readonly metaToolName?: string | null;
  readonly rawInput?: unknown;
  readonly locations?: unknown;
}): string | null;
