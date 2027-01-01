import type { StandaloneToolRecord } from "./everydayScoring";
import type { WireEvent } from "./stretches";

export type ObjectValue = Record<string, unknown>;
export const object = (value: unknown): ObjectValue =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as ObjectValue) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");

export interface NativeStandaloneOptions {
  program: "claude-code" | "codex";
  command: string;
  commandPrefix?: readonly string[];
  cwd: string;
  prompt: string;
  model?: string;
  timeoutMs: number;
}

export interface NativePermissionAsk {
  method: string;
  request: ObjectValue;
  answer: "allow_once" | "decline";
  askedAtMs: number;
  answeredAtMs: number;
}

export interface NativeProtocolContext {
  options: NativeStandaloneOptions;
  send(message: ObjectValue): void;
  emit(kind: string, extra?: Partial<WireEvent>): void;
  words(value: string): void;
  reply(): string;
  setReply(value: string): void;
  conclude(error?: string): void;
  errors: string[];
  toolCalls: StandaloneToolRecord[];
  permissionAsks: NativePermissionAsk[];
}

export interface NativeProtocol {
  start(): void;
  handle(frame: ObjectValue): void;
}
