import { StringDecoder } from "node:string_decoder";
import crossSpawn from "cross-spawn";
import type { StandaloneToolRecord } from "./everydayScoring";
import { claudeStandalone, claudeStandaloneArgs } from "./nativeClaudeStandalone";
import { CODEX_STANDALONE_ARGS, codexStandalone } from "./nativeCodexStandalone";
import {
  type NativePermissionAsk,
  type NativeProtocolContext,
  type NativeStandaloneOptions,
  type ObjectValue,
  object,
} from "./nativeProtocol";
import type { WireEvent } from "./stretches";

export type { NativePermissionAsk } from "./nativeProtocol";

export interface NativeStandaloneResult {
  startedAtMs: number;
  finishedAtMs: number;
  firstWordsMs: number | null;
  reply: string;
  toolCalls: StandaloneToolRecord[];
  wireEvents: WireEvent[];
  permissionAsks: NativePermissionAsk[];
  errors: string[];
}

export async function runNativeStandalone(
  options: NativeStandaloneOptions,
): Promise<NativeStandaloneResult> {
  const startedAtMs = Date.now();
  const wireEvents: WireEvent[] = [];
  const errors: string[] = [];
  const toolCalls: StandaloneToolRecord[] = [];
  const permissionAsks: NativePermissionAsk[] = [];
  let firstWordsMs: number | null = null;
  let reply = "";
  let finished = false;
  let finishedAtMs = startedAtMs;
  let stderr = "";
  const emit = (kind: string, extra: Partial<WireEvent> = {}) =>
    wireEvents.push({ tsMs: Date.now(), kind, mode: "standalone", ...extra });
  const args =
    options.program === "claude-code" ? claudeStandaloneArgs(options.model) : CODEX_STANDALONE_ARGS;
  const child = crossSpawn(options.command, [...(options.commandPrefix ?? []), ...args], {
    cwd: options.cwd,
    env: { ...process.env, INCARNAMIND_LIVE_TAP_MODE: "standalone" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = new Promise<void>((resolveClosed) => child.once("close", () => resolveClosed()));
  const send = (value: ObjectValue) => {
    child.stdin.write(`${JSON.stringify(value)}\n`);
  };
  const words = (delta: string) => {
    if (!delta) return;
    if (firstWordsMs === null && delta.trim()) firstWordsMs = Date.now() - startedAtMs;
    reply += delta;
    emit("agent_message_chunk", { chars: delta.length });
  };
  emit("proc.spawn");
  await new Promise<void>((done) => {
    const end = (error?: string) => {
      if (finished) return;
      finished = true;
      finishedAtMs = Date.now();
      if (error) errors.push(error);
      emit("response:session/prompt");
      done();
    };
    const timer = setTimeout(
      () => end(`Timeout after ${Math.round(options.timeoutMs / 1000)}s`),
      options.timeoutMs,
    );
    const conclude = (error?: string) => {
      clearTimeout(timer);
      end(error);
    };
    const context: NativeProtocolContext = {
      options,
      send,
      emit,
      words,
      reply: () => reply,
      setReply: (value) => {
        reply = value;
      },
      conclude,
      errors,
      toolCalls,
      permissionAsks,
    };
    const protocol =
      options.program === "claude-code" ? claudeStandalone(context) : codexStandalone(context);
    child.on("error", (error) => conclude(`Standalone spawn failed: ${error.message}`));
    child.stdin.on("error", (error) => conclude(`Standalone stdin failed: ${error.message}`));
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(0, 1000);
    });
    child.on("close", (code) => {
      if (!finished) conclude(`Standalone exited (${code}): ${stderr.trim()}`);
    });
    let buffer = "";
    const decoder = new StringDecoder("utf8");
    child.stdout.on("data", (chunk: Buffer) => {
      if (finished) return;
      buffer += decoder.write(chunk);
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let frame: ObjectValue;
        try {
          frame = object(JSON.parse(line));
        } catch {
          if (line.trimStart().startsWith("{")) conclude("Standalone program sent invalid JSON");
          continue;
        }
        try {
          protocol.handle(frame);
          if (finished) return;
        } catch (error) {
          conclude(
            `Standalone response failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    });
    protocol.start();
  });
  child.stdin.end();
  if (child.exitCode === null) child.kill("SIGTERM");
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  const stopped = await Promise.race([
    closed.then(() => true),
    new Promise<false>((resolveTimeout) => {
      stopTimer = setTimeout(() => resolveTimeout(false), 5000);
    }),
  ]);
  if (stopTimer) clearTimeout(stopTimer);
  if (!stopped) {
    child.kill("SIGKILL");
    errors.push("Standalone process did not stop after cancellation");
  }
  if (!reply.trim() && errors.length === 0) errors.push("Standalone turn produced empty reply");
  return {
    startedAtMs,
    finishedAtMs,
    firstWordsMs,
    reply,
    toolCalls,
    wireEvents,
    permissionAsks,
    errors,
  };
}
