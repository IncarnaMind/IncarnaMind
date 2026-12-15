import { AGENT_TOOLS, type NoteAction, type NoteStep } from "../core/api";
import { NOTE_SESSION_SERVER } from "./agentSocket";

const SESSION_SERVERS: ReadonlySet<string> = new Set([NOTE_SESSION_SERVER, "incarnamind-note"]);
const STANDING_SERVER = "incarnamind";
const OWN_TOOL_NAMES: ReadonlySet<string> = new Set<string>(AGENT_TOOLS);
const SCHEMA_EXTENSIONS = /\.(?:schema\.json|json|md|txt|ya?ml)$/i;
const FLAT_TOOL_FILE =
  /^(?:mcp_+)?(?:incarnamind_note|incarnamind-note|incarnamind)(?:__|_|-)([a-z][a-z0-9_]*)$/;

/**
 * Whether an AI program's own file-read targets a description/schema file for one of IncarnaMind's
 * own MCP Tools (e.g. `.../mcp/incarnamind_note/report_check.json`) (#4213).
 *
 * Requires both our MCP server name and a known IncarnaMind Tool name in the path so a User's own
 * file that merely shares a Tool name (e.g. `report_check.json` in a Linked folder) stays shown.
 */
export function isOwnToolDescriptionRead(action: NoteAction): boolean {
  if (action.kind !== "read") return false;
  const cleaned = action.value.trim().replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L\d+)?)$/, "");
  if (cleaned === "") return false;
  const segments = cleaned.split(/[/\\]+/).filter((part) => part !== "");
  const fileName = segments.at(-1);
  if (!fileName) return false;
  const stem = fileName.replace(SCHEMA_EXTENSIONS, "");
  if (OWN_TOOL_NAMES.has(stem)) {
    const parents = segments.slice(0, -1);
    if (parents.at(-1) === STANDING_SERVER) return true;
    return parents.some((segment) => SESSION_SERVERS.has(segment));
  }
  const flat = FLAT_TOOL_FILE.exec(stem);
  return flat?.[1] !== undefined && OWN_TOOL_NAMES.has(flat[1]);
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
