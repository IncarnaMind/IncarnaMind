import { AGENT_CLIENT_DEFINITIONS } from "../agents/clientDefinitions";
import type { CheckItemState } from "../api";
import type { VersionCheckState } from "./types";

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

/** Converts a core `CheckItemState` into the version list's `VersionCheckState` pill. */
export function checkStateFromItem(
  state: CheckItemState | undefined,
  includeUnchecked = true,
): VersionCheckState | null {
  if (!state) return includeUnchecked ? { status: "unchecked" } : null;
  if (state.kind === "checked") {
    if (state.look > 0) return { status: "issues", count: state.look };
    if (state.partly) return { status: "partly" };
    if (state.notFound && state.notFound > 0) return { status: "notFound", count: state.notFound };
    return { status: "checked" };
  }
  if (state.kind === "checking" && state.look > 0) {
    return { status: "issues", count: state.look };
  }
  return includeUnchecked ? { status: "unchecked" } : null;
}
