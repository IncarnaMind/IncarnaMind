import type { ChildProcess } from "node:child_process";
import type { OwnAiStatus } from "../core/adapters";
import type { ClaudeCodeAdapterInstallResult } from "../core/agents/claudeCodeInstaller";
import { mentionsMissingGitBash } from "../shared/claudeCodeGitBash";
import type { Short } from "./agentCommand";

const MAX_STDERR_CHARS = 4096;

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

/**
 * Watches a spawned Claude Code process's stderr (and any non-JSON stdout line) for Anthropic's
 * missing Git Bash message, throwing `ClaudeCodeGitBashError` if the run fails after printing it.
 */
export async function withClaudeGitBash<T>(
  child: ChildProcess,
  signal: AbortSignal,
  traceUnreadable: ((line: string) => void) | undefined,
  run: (unreadable: (line: string) => void) => Promise<T>,
): Promise<T> {
  let matched = false;
  let captured = "";
  const onStderr = (chunk: Buffer) => {
    if (matched || captured.length >= MAX_STDERR_CHARS) return;
    captured += chunk.toString("utf8");
    if (mentionsMissingGitBash(captured)) matched = true;
  };
  child.stderr?.on("data", onStderr);
  try {
    return await run((line) => {
      traceUnreadable?.(line);
      if (!matched && mentionsMissingGitBash(line)) matched = true;
    });
  } catch (error) {
    if (!signal.aborted && matched) throw new ClaudeCodeGitBashError();
    throw error;
  } finally {
    child.stderr?.removeListener("data", onStderr);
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
