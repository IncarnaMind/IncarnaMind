import { readFile } from "node:fs/promises";
import { object } from "./agentCommand";

export type ManagedSettingsCheck =
  | { kind: "none" }
  | { kind: "allow"; hasMcpAllowed: boolean }
  | { kind: "blocked"; reason: string };

/**
 * Reads an existing managed system settings file (if present) without modifying or replacing it.
 * Fails closed (`blocked`) when the file exists but cannot be read/parsed or when an administrator
 * control disables MCP or blocks `serverName`.
 */
export async function inspectManagedSystemSettings(
  filePath: string,
  serverName: string,
): Promise<ManagedSettingsCheck> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "none" };
    return { kind: "blocked", reason: `unreadable system settings (${code || "error"})` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "blocked", reason: "invalid system settings JSON" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "blocked", reason: "system settings is not a JSON object" };
  }
  const mcp = object(object(parsed).mcp);
  if (mcp.enabled === false) return { kind: "blocked", reason: "system settings disables MCP" };
  if (Array.isArray(mcp.excluded)) {
    const excluded = mcp.excluded.filter((each): each is string => typeof each === "string");
    if (excluded.includes("*") || excluded.includes(serverName)) {
      return { kind: "blocked", reason: `system settings excludes ${serverName}` };
    }
  }
  if (Array.isArray(mcp.allowed)) {
    const allowed = mcp.allowed.filter((each): each is string => typeof each === "string");
    if (!allowed.includes("*") && !allowed.includes(serverName)) {
      return { kind: "blocked", reason: `system settings mcp.allowed omits ${serverName}` };
    }
    return { kind: "allow", hasMcpAllowed: true };
  }
  return { kind: "allow", hasMcpAllowed: false };
}

/** Delivers multi-line Note instructions in the first JSON-RPC prompt rather than on argv. */
export function formatAcpFirstPrompt(instructions: string, prompt: string): string {
  const trimmed = instructions.trim();
  if (trimmed === "") return prompt;
  return `<instructions>\n${trimmed}\n</instructions>\n\n${prompt}`;
}
