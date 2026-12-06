import { AGENT_CLIENT_DEFINITIONS } from "../agents/clientDefinitions";

const CLIENT_NAMES = new Map<string, string>(AGENT_CLIENT_DEFINITIONS.map((c) => [c.id, c.name]));

export function displayAgent(
  pairingName: string | null,
  pairingClient: string | null,
  fallback: string | null,
): string {
  const named = pairingName?.trim() || fallback?.trim();
  if (named) return named;
  return (pairingClient ? CLIENT_NAMES.get(pairingClient) : undefined) ?? "";
}

export function cleanRequest(
  primary: string | null,
  secondary: string | null,
  tertiary: string | null,
): string | null {
  const raw = primary?.trim() || secondary?.trim() || tertiary?.trim() || "";
  const normalized = raw.replace(/\s+/g, " ");
  return normalized === "" ? null : normalized;
}
