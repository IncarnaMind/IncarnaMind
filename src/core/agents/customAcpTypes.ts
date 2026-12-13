/**
 * Public result types for configuring a user-specified ACP v1 command-line AI
 * ("Another program…" in Settings › AI; #4049, ADR-0022, ADR-0026).
 */
import type { AgentSettings } from "../api";

export type CustomAcpInvalidReason = "empty" | "unterminated-quote" | "shell-syntax";

export type CustomAcpProbeResult =
  | {
      kind: "ready";
      command: string;
      program: string;
      args: readonly string[];
      name: string;
      version?: string;
    }
  | { kind: "invalid-command"; reason: CustomAcpInvalidReason }
  | { kind: "missing"; program: string }
  | { kind: "no-acp" }
  | { kind: "wrong-protocol"; found: string }
  | { kind: "no-session-server" }
  | { kind: "failed" };

export interface CustomAcpSetResult {
  result: CustomAcpProbeResult | { kind: "cleared" };
  settings: AgentSettings;
}
