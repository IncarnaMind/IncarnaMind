/**
 * Sends one request to Claude Code launched as IncarnaMind launches a turn with no tools, and
 * returns its reply: for the request-size ladder of `resultLimitProbe.ts` (#4341).
 */
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  buildClaudeCodeArgs,
  claudeCodeEnvOf,
  claudeUserMessage,
  SYSTEM_PROMPT_FILE,
} from "../../src/main/claudeCode";

export interface ClaudeCodeRequestResult {
  reply: string;
  model: string | null;
  version: string | null;
  error?: string;
}

const SYSTEM_PROMPT = "Answer the request exactly as it asks.";

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((part) =>
          part && typeof part === "object" && (part as { type?: unknown }).type === "text"
            ? String((part as { text?: unknown }).text ?? "")
            : "",
        )
        .join("")
    : typeof content === "string"
      ? content
      : "";

export async function sendClaudeCodeRequest(options: {
  command: string;
  prefixArgs?: readonly string[];
  prompt: string;
  cwd: string;
  scratch: string;
  env: NodeJS.ProcessEnv;
  model?: string;
  timeoutMs: number;
}): Promise<ClaudeCodeRequestResult> {
  await writeFile(join(options.scratch, SYSTEM_PROMPT_FILE), SYSTEM_PROMPT, { mode: 0o600 });
  const args = buildClaudeCodeArgs({
    scratch: options.scratch,
    ...(options.model ? { model: options.model } : {}),
  });
  const child = spawn(options.command, [...(options.prefixArgs ?? []), ...args], {
    cwd: options.cwd,
    env: { ...options.env, ...claudeCodeEnvOf({}) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const result: ClaudeCodeRequestResult = { reply: "", model: null, version: null };
  const stderr: string[] = [];
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.join("").length < 4_000) stderr.push(chunk.toString("utf8"));
  });
  child.stdin.on("error", () => undefined);
  let finished = false;
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      result.error ??= `No answer within ${Math.round(options.timeoutMs / 1000)}s.`;
      child.kill("SIGKILL");
      resolve();
    }, options.timeoutMs);
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (message.type === "system" && message.subtype === "init") {
        if (typeof message.model === "string") result.model = message.model;
        if (typeof message.claude_code_version === "string") {
          result.version = message.claude_code_version;
        }
      } else if (message.type === "assistant") {
        result.reply += textOf((message.message as { content?: unknown } | undefined)?.content);
      } else if (message.type === "result") {
        finished = true;
        if (message.is_error === true || message.subtype !== "success") {
          result.error = String(message.result ?? message.subtype ?? "Claude Code failed.");
        } else if (!result.reply && typeof message.result === "string") {
          result.reply = message.result;
        }
        child.stdin.end();
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (!finished && !result.error) {
        result.error = `Claude Code exited (${code ?? "signal"}) with no result: ${stderr.join("").trim().slice(0, 300)}`;
      }
      resolve();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      result.error = error.message;
      resolve();
    });
  });
  child.stdin.write(`${JSON.stringify(claudeUserMessage(options.prompt))}\n`);
  await done;
  return result;
}
