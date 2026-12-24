/**
 * What a background Check asked of the AI, from `wireTap.mjs`'s record (#4036). Each session is
 * one program the app started; each request sends its whole session again, so the figures are per
 * request, not per session. Only Claude Code says them for each request.
 */
import type { RawWireEntry } from "./checkOne";

export interface TokenUse {
  /** Sent for the first time and not kept. */
  fresh: number;
  /** Sent for the first time and kept by the AI service. */
  written: number;
  /** Sent before, read from what the service kept. */
  cached: number;
  output: number;
}

export interface CheckUse {
  sessions: { requests: number; first: TokenUse }[];
  /** Programs that were started and never asked their AI anything. */
  idlePrograms: number;
  requests: number;
  tokens: TokenUse;
  /** Requests whose whole output wasn't said, so `tokens.output` is less than the truth. */
  outputUnknown: number;
  models: string[];
}

const NONE: TokenUse = { fresh: 0, written: 0, cached: 0, output: 0 };

const numberIn = (usage: RawWireEntry["usage"], key: string): number => {
  const value = usage?.[key];
  return typeof value === "number" ? value : 0;
};

const isCheckProgram = ({ kind, args }: RawWireEntry) =>
  kind === "proc.spawn" && Boolean(args?.includes("-p"));

export function readCheckUse(entries: readonly RawWireEntry[]): CheckUse {
  const started = new Set<number>();
  const requests = new Map<string, { pid: number; tokens: TokenUse }>();
  const outputs = new Map<string, number>();
  const models = new Set<string>();
  for (const entry of entries) {
    const pid = entry.pid ?? 0;
    if (isCheckProgram(entry)) started.add(pid);
    if (!entry.messageId || !entry.usage) continue;
    const key = `${pid} ${entry.messageId}`;
    const output = numberIn(entry.usage, "output_tokens");
    if (entry.kind === "claude.messageDelta") outputs.set(key, output);
    if (entry.kind !== "claude.assistant") continue;
    if (entry.model) models.add(entry.model);
    requests.set(key, {
      pid,
      tokens: {
        fresh: numberIn(entry.usage, "input_tokens"),
        written: numberIn(entry.usage, "cache_creation_input_tokens"),
        cached: numberIn(entry.usage, "cache_read_input_tokens"),
        output,
      },
    });
  }
  for (const [key, request] of requests)
    request.tokens.output = outputs.get(key) ?? request.tokens.output;
  const sessions = new Map<number, { requests: number; first: TokenUse }>();
  const tokens = { ...NONE };
  for (const { pid, tokens: each } of requests.values()) {
    const session = sessions.get(pid) ?? { requests: 0, first: each };
    session.requests += 1;
    sessions.set(pid, session);
    for (const key of ["fresh", "written", "cached", "output"] as const) tokens[key] += each[key];
  }
  return {
    sessions: [...sessions.values()],
    idlePrograms: [...started].filter((pid) => !sessions.has(pid)).length,
    requests: requests.size,
    tokens,
    outputUnknown: [...requests.keys()].filter((key) => !outputs.has(key)).length,
    models: [...models],
  };
}

export const totalTokens = ({ fresh, written, cached, output }: TokenUse): number =>
  fresh + written + cached + output;

/** Tokens weighed as their prices are to each other, which is how a plan's limit counts them. */
export const weighedUse = ({ fresh, written, cached, output }: TokenUse): number =>
  Math.round((fresh + written) * 1.25 + cached * 0.1 + output * 5);
