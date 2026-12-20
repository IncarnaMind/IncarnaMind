/**
 * Per-Tool Document disclosure declarations (#4050). Every Tool registered in `AGENT_TOOLS` and
 * served by MCP declares either:
 * - `"records"`: its result can show Document text, excerpts, names, or second-order check reasons,
 *   and the Tool returns every disclosed Document id (or `readsUnknown: true`).
 * - `"shows-nothing"`: its result never shows any Document text, excerpt, or name.
 *
 * A Tool absent from this table makes the session's read set unknown (the safe side under a wall).
 */

import type { AgentToolName } from "../api";

export type ToolDisclosure = "records" | "shows-nothing";

export const AGENT_TOOL_DISCLOSURE = {
  search: "records",
  read_passages: "records",
  cite: "records",
  check_citations: "records",
  show_citation: "records",
  list_minds: "records",
  read_mind: "records",
  propose_changes: "records",
  start_writing: "shows-nothing",
  create_mind: "records",
  check_mind: "records",
  check_this_note: "shows-nothing",
  check_mind_yourself: "records",
  report_check: "records",
  // Kept for AgentToolName activity-history compatibility; not registered as MCP Tools, so they show no Document text.
  ask: "shows-nothing",
  calculate: "shows-nothing",
  list_sorting: "shows-nothing",
  propose_sorting: "shows-nothing",
  run_analysis: "records",
  publish_canvas: "records",
  read_canvas: "records",
  update_canvas: "records",
  read_request: "records",
  hand_over_file: "records",
  save_as_word: "records",
  read_deck: "records",
  propose_deck_changes: "records",
} as const satisfies Readonly<Record<AgentToolName, ToolDisclosure>>;

const DISCLOSURE_BY_NAME: ReadonlyMap<string, ToolDisclosure> = new Map(
  Object.entries(AGENT_TOOL_DISCLOSURE),
);

export function toolDisclosureOf(tool: string): ToolDisclosure | undefined {
  return DISCLOSURE_BY_NAME.get(tool);
}

/** Verifies at registration time that an MCP Tool declares its Document disclosure behavior (#4050). */
export function assertToolDeclared<T extends AgentToolName>(tool: T): T {
  if (toolDisclosureOf(tool) === undefined) {
    throw new Error(`Agent Tool "${tool}" has no Document disclosure declaration.`);
  }
  return tool;
}

export interface ToolDisclosureOutcome {
  documentIds: readonly string[];
  disclosedDocumentIds?: readonly string[];
  readsUnknown?: boolean;
}

/**
 * Applies a Tool's disclosure declaration to the active session's read set: `"shows-nothing"` does
 * nothing, `"records"` records every shown Document id (or marks the session unknown when a shown
 * result rested on an unknown read set), and any undeclared Tool marks the session unknown (#4050).
 */
export function recordToolDisclosure(
  tool: string,
  outcome: ToolDisclosureOutcome,
  session: { noteRead(documentIds: readonly string[]): void; markUnknown(): void },
): void {
  const disclosure = toolDisclosureOf(tool);
  if (disclosure === undefined) {
    session.markUnknown();
    return;
  }
  if (disclosure === "shows-nothing") return;
  const disclosed = outcome.disclosedDocumentIds
    ? [...outcome.documentIds, ...outcome.disclosedDocumentIds]
    : outcome.documentIds;
  if (disclosed.length > 0) session.noteRead(disclosed);
  if (outcome.readsUnknown) session.markUnknown();
}
