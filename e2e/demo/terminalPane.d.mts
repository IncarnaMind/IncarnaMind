export const TERMINAL_WIDTH: number;
export const TERMINAL_HEIGHT: number;

export interface ParsedStreamEvent {
  at: number;
  kind: "tool" | "text";
  text: string;
}

export interface TerminalState {
  promptShown: string;
  typing: boolean;
  elapsedLabel: string;
  lines: Array<{ kind: "tool" | "text"; text: string }>;
}

export function parseStreamEvents(streamJsonl: string, times?: number[]): ParsedStreamEvent[];

export function terminalStateAt(
  prompt: string,
  events: readonly ParsedStreamEvent[],
  elapsedSeconds: number,
  options?: { promptDuration?: number },
): TerminalState;

export function renderTerminalPng(
  state: TerminalState,
  options?: { width?: number; height?: number },
): Buffer;
