import type { ChildProcess } from "node:child_process";
import type { OwnAiStatus } from "../core/adapters";
import type { ClaudeCodeAdapterInstallResult } from "../core/agents/claudeCodeInstaller";
import { mentionsMissingGitBash } from "../shared/claudeCodeGitBash";
import type { Short } from "./agentCommand";

/** Tail kept across stream chunks so a Git Bash error split across chunks still matches in O(1) memory. */
const CHUNK_OVERLAP_CHARS = 256;

const NETWORK_ERROR_RE =
  /curl:|wget:|Invoke-RestMethod|Invoke-WebRequest|Could not resolve|Connection refused|Download failed|unreachable|timed out|not available in your region|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|ERR_PROXY|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED/i;
const CHECKSUM_ERROR_RE = /Checksum verification failed/i;
const UNSUPPORTED_ERROR_RE =
  /Unsupported operating system|Unsupported architecture|32-bit Windows/i;

/** Claude Code on Windows exited because Git for Windows (Git Bash) is not installed. */
export class ClaudeCodeGitBashError extends Error {
  constructor() {
    super("Claude Code on Windows requires Git for Windows.");
    this.name = "ClaudeCodeGitBashError";
  }
}

export type ClaudeInstallFailureKind = Extract<
  ClaudeCodeAdapterInstallResult,
  { kind: "failed" }
>["reason"];

export function classifyClaudeInstallFailure(
  text: string,
): Exclude<ClaudeInstallFailureKind, "root"> {
  if (mentionsMissingGitBash(text)) return "git-bash";
  if (CHECKSUM_ERROR_RE.test(text)) return "checksum";
  if (UNSUPPORTED_ERROR_RE.test(text)) return "unsupported";
  if (NETWORK_ERROR_RE.test(text)) return "network";
  return "failed";
}

interface ArmedWatcher {
  saw(): boolean;
  checkLine(line: string): void;
  stop(): void;
}

const armedWatchers = new WeakMap<ChildProcess, ArmedWatcher>();

/**
 * Arms missing-Git-Bash detection immediately after `spawn` so startup stderr or non-JSON stdout
 * arriving before a persistent reader attaches its first turn is never lost.
 */
export function armClaudeGitBash(child: ChildProcess): ArmedWatcher {
  const existing = armedWatchers.get(child);
  if (existing) return existing;
  let matched = false;
  let stderrTail = "";
  let stdoutTail = "";
  let sawJsonStdout = false;
  const scan = (tail: string, chunk: string): string => {
    const window = tail + chunk;
    if (mentionsMissingGitBash(window)) matched = true;
    return window.length > CHUNK_OVERLAP_CHARS ? window.slice(-CHUNK_OVERLAP_CHARS) : window;
  };
  const onStderr = (chunk: Buffer) => {
    if (!matched) stderrTail = scan(stderrTail, chunk.toString("utf8"));
  };
  const onStdout = (chunk: Buffer) => {
    if (matched || sawJsonStdout) return;
    const text = chunk.toString("utf8");
    const trimmed = text.trimStart();
    if (trimmed.startsWith("{")) {
      sawJsonStdout = true;
      child.stdout?.removeListener("data", onStdout);
      return;
    }
    stdoutTail = scan(stdoutTail, text);
  };
  const stop = () => {
    child.stderr?.removeListener("data", onStderr);
    child.stdout?.removeListener("data", onStdout);
  };
  child.stderr?.on("data", onStderr);
  child.stdout?.on("data", onStdout);
  child.once("close", stop);
  const watcher: ArmedWatcher = {
    saw: () => matched,
    checkLine(line: string) {
      if (!matched && mentionsMissingGitBash(line)) matched = true;
    },
    stop,
  };
  armedWatchers.set(child, watcher);
  return watcher;
}

/**
 * Runs a Claude Code turn while watching its stderr and non-JSON stdout for Anthropic's missing
 * Git Bash message, throwing `ClaudeCodeGitBashError` if the turn fails after printing it.
 */
export async function withClaudeGitBash<T>(
  child: ChildProcess,
  signal: AbortSignal,
  traceUnreadable: ((line: string) => void) | undefined,
  run: (unreadable: (line: string) => void) => Promise<T>,
): Promise<T> {
  const preArmed = armedWatchers.has(child);
  const watcher = armClaudeGitBash(child);
  try {
    return await run((line) => {
      traceUnreadable?.(line);
      watcher.checkLine(line);
    });
  } catch (error) {
    if (!signal.aborted && watcher.saw()) throw new ClaudeCodeGitBashError();
    throw error;
  } finally {
    if (!preArmed) watcher.stop();
  }
}

export const claudeUserMessage = (content: string) => ({
  type: "user",
  message: { role: "user", content },
  parent_tool_use_id: null,
  session_id: "",
});

/** Shared fingerprint for warm Claude Code session reuse. */
export const warmClaudeFingerprint = (request: {
  command?: string;
  cwd: string;
  session?: { id: string };
  model?: string;
  leaseKey: string;
}) =>
  [
    request.command ?? "claude",
    request.cwd,
    request.session?.id ?? "",
    request.model ?? "",
    request.leaseKey,
  ].join("\u0000");

/** Classifies a `claude --version` / `claude auth status` probe pair, catching missing Git Bash. */
export async function probeClaudeCodeStatus(
  executable: string,
  short: (command: string, args: string[]) => Promise<Short>,
  lowest: string,
  older: (found: string, lowest: string) => boolean,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await short(executable, ["--version"]);
  if (version.kind === "no-answer") return { status: { kind: "unknown" } };
  if (version.kind === "exited" && version.code !== 0 && mentionsMissingGitBash(version.out)) {
    return { status: { kind: "git-bash" } };
  }
  if (version.kind === "absent" || version.code !== 0) return { status: { kind: "missing" } };
  const found = version.out.match(/\d+\.\d+\.\d+/)?.[0];
  if (!found || older(found, lowest)) {
    return { status: { kind: "too-old", found: found ?? "", lowest } };
  }
  const signedIn = await short(executable, ["auth", "status"]);
  if (signedIn.kind === "exited" && signedIn.code === 0) {
    return { status: { kind: "ready" }, version: found };
  }
  if (signedIn.kind === "exited" && signedIn.code !== 0 && mentionsMissingGitBash(signedIn.out)) {
    return { status: { kind: "git-bash" }, version: found };
  }
  if (signedIn.kind === "exited" && signedIn.code === 1) {
    return { status: { kind: "signed-out" }, version: found };
  }
  return { status: { kind: "unknown" }, version: found };
}
