import { AGENT_TOOLS, type NoteAction, type NoteStep } from "../core/api";
import { NOTE_SESSION_SERVER } from "./agentSocket";

const OWN_SERVERS: ReadonlySet<string> = new Set([
  NOTE_SESSION_SERVER,
  "incarnamind-note",
  "incarnamind",
]);
const MCP_CONTAINERS: ReadonlySet<string> = new Set([
  "mcp",
  "mcps",
  "mcp-tools",
  "mcp_tools",
  "mcp-servers",
  "mcp_servers",
]);
const OWN_TOOL_NAMES: ReadonlySet<string> = new Set<string>(AGENT_TOOLS);
const SCHEMA_JSON_EXT = /\.(?:schema\.json|json)$/;
const FLAT_MCP_TOOL_FILE =
  /^(?:mcp__)?(?:incarnamind_note|incarnamind-note|incarnamind)__([a-z][a-z0-9_]*)$/;

/**
 * Whether an AI program's own file-read targets a description/schema JSON file for one of
 * IncarnaMind's own MCP Tools (e.g. `.../mcp/incarnamind_note/report_check.json` or
 * `.../mcps/incarnamind/tools/search.json`) (#4213).
 *
 * Requires an MCP schema container segment (`mcp`, `mcps`, `mcp-tools`, `mcp-servers`), our MCP
 * server name, and a known IncarnaMind Tool JSON file name so a User's own file — even inside a
 * folder named `incarnamind` or sharing a Tool name — stays shown.
 */
function isOwnToolDescriptionPath(raw: string): boolean {
  const cleaned = raw.trim().replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L\d+)?)$/, "");
  if (cleaned === "") return false;
  const segments = cleaned.split(/[/\\]+/).filter((part) => part !== "");
  const fileName = segments.at(-1);
  if (!fileName || !SCHEMA_JSON_EXT.test(fileName)) return false;
  const stem = fileName.replace(SCHEMA_JSON_EXT, "");
  // Match parent segments and extensions case-sensitively: programs write lowercase MCP dirs and
  // server names, so a User's own `MCP/IncarnaMind/search.json` stays visible (#4213).
  const parents = segments.slice(0, -1);
  const parent = parents.at(-1);
  const grandParent = parents.at(-2);
  const greatGrandParent = parents.at(-3);

  if (OWN_TOOL_NAMES.has(stem)) {
    // .../<mcp-dir>/<server>/<tool>.json
    if (
      parent !== undefined &&
      grandParent !== undefined &&
      OWN_SERVERS.has(parent) &&
      MCP_CONTAINERS.has(grandParent)
    ) {
      return true;
    }
    // .../<mcp-dir>/<server>/tools/<tool>.json
    if (
      parent === "tools" &&
      grandParent !== undefined &&
      greatGrandParent !== undefined &&
      OWN_SERVERS.has(grandParent) &&
      MCP_CONTAINERS.has(greatGrandParent)
    ) {
      return true;
    }
    return false;
  }

  // .../<mcp-dir>/mcp__<server>__<tool>.json or .../<mcp-dir>/<server>__<tool>.json
  const flat = FLAT_MCP_TOOL_FILE.exec(stem);
  if (flat?.[1] !== undefined && OWN_TOOL_NAMES.has(flat[1])) {
    return (
      (parent !== undefined && MCP_CONTAINERS.has(parent)) ||
      (parent === "tools" && grandParent !== undefined && MCP_CONTAINERS.has(grandParent))
    );
  }
  return false;
}

export function isOwnToolDescriptionRead(action: NoteAction): boolean {
  if (action.kind !== "read" && action.kind !== "find" && action.kind !== "list") return false;
  if (action.path !== undefined && isOwnToolDescriptionPath(action.path)) return true;
  if (isOwnToolDescriptionPath(action.value)) return true;
  if (action.kind === "find") {
    const match = /\.(?:schema\.json|json)(?=\s)/.exec(action.value);
    if (match) {
      return isOwnToolDescriptionPath(action.value.slice(0, match.index + match[0].length));
    }
  }
  return false;
}

/** Whether a conversation step is a hidden read of one of IncarnaMind's own Tool files (#4213). */
export const isHiddenOwnToolReadStep = (step: NoteStep): boolean =>
  step.kind === "own" && isOwnToolDescriptionRead(step.action);

/**
 * Drops a hidden Tool-description read (and any earlier preview with the same `id`) before it can
 * become a step or affect reading coverage (#4213).
 */
export function swallowOwnToolDescriptionRead<TTurn extends { steps: NoteStep[] }>(
  step: { id: string; action: NoteAction },
  ownSteps: Map<string, { step: Extract<NoteStep, { kind: "own" }>; of: TTurn }>,
  onRemoved?: (of: TTurn) => void,
): boolean {
  if (!isOwnToolDescriptionRead(step.action)) return false;
  const existing = ownSteps.get(step.id);
  if (existing) {
    const idx = existing.of.steps.indexOf(existing.step);
    if (idx !== -1) existing.of.steps.splice(idx, 1);
    ownSteps.delete(step.id);
    onRemoved?.(existing.of);
  }
  return true;
}
