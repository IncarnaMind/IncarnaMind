import { CODEX_MIN_EXEC_OUTPUT_TOKENS } from "../core/agents/resultBound";
import { object } from "./agentCommand";

/**
 * Minimum explicit `exec` `yield_time_ms` accepted as verified (matches Codex 0.170.0's own 30 s
 * default, rejecting short yield pragmas that hand output off to `wait`; #3948).
 */
export const CODEX_MIN_EXEC_YIELD_MS = 30_000;

const EXEC_PRAGMA = /^\/\/\s*@exec:\s*(\{.*\})$/;
const YIELDED_CELL = /^Script running with cell ID (\S+)/m;
const TERMINAL_CELL = /^(?:Script (?:completed|failed|terminated)\b|exec cell \S+ not found\b)/m;
const CODEX_TRUNCATION =
  /Warning:\s*truncated output\b|…\d+\s+(?:tokens|chars)\s+truncated…|<truncated\s+omitted_approx_tokens=/i;
const CODEX_TRUNCATION_COUNTS = /original token count:\s*(\d+)[^)\n]*?limit:\s*(\d+)/i;

const text = (value: unknown) => (typeof value === "string" ? value : "");

export interface CodexExecPragma {
  readonly maxOutputTokens: number | null;
  readonly yieldTimeMs: number | null;
}

/**
 * Parses Codex 0.170.0's first-line `// @exec: {...}` pragma, rejecting unknown keys and
 * non-integer or negative values just as Codex's `exec` handler does (#3948).
 */
export function parseCodexExecPragma(script: string): CodexExecPragma | null {
  const firstLine = script.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const match = EXEC_PRAGMA.exec(firstLine);
  if (!match?.[1]) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  let maxOutputTokens: number | null = null;
  let yieldTimeMs: number | null = null;
  for (const [key, value] of Object.entries(record)) {
    if (key !== "max_output_tokens" && key !== "yield_time_ms") return null;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
    if (key === "max_output_tokens") maxOutputTokens = value;
    else yieldTimeMs = value;
  }
  return { maxOutputTokens, yieldTimeMs };
}

/** Extracts plain text from a Codex `function_call_output` / `custom_tool_call_output` payload. */
function outputTextOf(output: unknown): string {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return "";
  const parts: string[] = [];
  for (const entry of output) {
    const body = text(object(entry).text);
    if (body !== "") parts.push(body);
  }
  return parts.join("\n");
}

/** Whether a Codex tool or `exec`/`wait` output carries Codex 0.170.0's truncation notice (#3948). */
export function isCodexOutputTruncated(output: string): boolean {
  return output !== "" && CODEX_TRUNCATION.test(output);
}

/** Fraction of tokens kept when Codex reports original token count and limit, else undefined. */
export function codexTruncatedKeptFraction(output: string): number | undefined {
  const match = CODEX_TRUNCATION_COUNTS.exec(output);
  if (!match?.[1] || !match[2]) return undefined;
  const original = Number(match[1]);
  const limit = Number(match[2]);
  if (!Number.isFinite(original) || !Number.isFinite(limit) || original <= 0 || limit <= 0) {
    return undefined;
  }
  return Math.min(0.99, limit / original);
}

interface OpenCall {
  readonly kind: "direct" | "exec" | "wait";
  readonly verified: boolean;
  readonly cellId?: string;
}

export interface CodexDeliveryTrackerOptions {
  /** IncarnaMind's per-run MCP server name in Codex (`incarnamind_note`). */
  server: string;
  onVerified(verified: boolean): void;
  /** Called once all open tracked calls and yielded cells finish cleanly without truncation (#3948). */
  onSettled?(): void;
  onTruncated(keptFraction?: number): void;
}

/**
 * Tracks Codex 0.170.0 `rawResponseItem/completed` events for a conversation run so larger
 * single- or multi-Document parts go out only while the active delivery path is verified to carry
 * them whole: a direct MCP call under `tool_output_token_limit`, or an `exec` script with a
 * covering `max_output_tokens`, no short `yield_time_ms`, and no yielded cell waiting on `wait`
 * (#3948).
 */
export function createCodexDeliveryTracker(options: CodexDeliveryTrackerOptions) {
  const directNamespace = `mcp__${options.server}`;
  const directPrefix = `${directNamespace}__`;
  const openCalls = new Map<string, OpenCall>();
  const yieldedCells = new Set<string>();
  let sawRelevantInTurn = false;
  let truncated = false;
  let lastVerified = false;

  const computeVerified = (): boolean => {
    if (truncated || yieldedCells.size > 0 || openCalls.size === 0) return false;
    for (const call of openCalls.values()) {
      if (!call.verified) return false;
    }
    return true;
  };

  const sync = () => {
    const now = computeVerified();
    if (now === lastVerified) return;
    lastVerified = now;
    options.onVerified(now);
  };

  const parseWaitCellId = (rawArgs: string): string | undefined => {
    if (rawArgs === "") return undefined;
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      const cell = object(parsed).cell_id;
      if (typeof cell === "string" && cell !== "") return cell;
      if (typeof cell === "number" && Number.isFinite(cell)) return String(cell);
    } catch {
      return undefined;
    }
    return undefined;
  };

  return {
    isVerified: () => lastVerified,

    onRawResponseItem(item: Record<string, unknown>): void {
      const type = text(item.type);
      if (type === "function_call") {
        const callId = text(item.call_id);
        if (callId === "") return;
        const name = text(item.name);
        const namespace = text(item.namespace);
        if (namespace === directNamespace || name.startsWith(directPrefix)) {
          sawRelevantInTurn = true;
          openCalls.set(callId, { kind: "direct", verified: true });
          sync();
        } else if (name === "wait" && (namespace === "" || namespace === "functions")) {
          sawRelevantInTurn = true;
          const cellId = parseWaitCellId(text(item.arguments));
          openCalls.set(callId, {
            kind: "wait",
            verified: false,
            ...(cellId !== undefined && { cellId }),
          });
          sync();
        }
        return;
      }

      if (type === "custom_tool_call" && text(item.name) === "exec") {
        const callId = text(item.call_id);
        if (callId === "") return;
        sawRelevantInTurn = true;
        const pragma = parseCodexExecPragma(text(item.input));
        const verified =
          pragma !== null &&
          pragma.maxOutputTokens !== null &&
          pragma.maxOutputTokens >= CODEX_MIN_EXEC_OUTPUT_TOKENS &&
          (pragma.yieldTimeMs === null || pragma.yieldTimeMs >= CODEX_MIN_EXEC_YIELD_MS);
        openCalls.set(callId, { kind: "exec", verified });
        sync();
        return;
      }

      if (type === "custom_tool_call_output" || type === "function_call_output") {
        const callId = text(item.call_id);
        const prior = callId !== "" ? openCalls.get(callId) : undefined;
        if (callId !== "") openCalls.delete(callId);
        const output = outputTextOf(item.output);
        const yielded = YIELDED_CELL.exec(output)?.[1];
        if (yielded) {
          yieldedCells.add(yielded);
        } else if (prior?.kind === "wait" && prior.cellId && TERMINAL_CELL.test(output)) {
          yieldedCells.delete(prior.cellId);
        }
        const ours = prior !== undefined || (callId === "" && sawRelevantInTurn);
        if (!truncated && ours && isCodexOutputTruncated(output)) {
          truncated = true;
          sync();
          options.onTruncated(codexTruncatedKeptFraction(output));
          return;
        }
        sync();
        if (!truncated && prior !== undefined && openCalls.size === 0 && yieldedCells.size === 0) {
          options.onSettled?.();
        }
      }
    },

    onTurnReset(): void {
      openCalls.clear();
      yieldedCells.clear();
      sawRelevantInTurn = false;
      sync();
    },
  };
}
