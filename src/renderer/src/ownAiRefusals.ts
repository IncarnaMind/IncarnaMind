/**
 * What a file's or a Canvas's card says when the User's own AI is asked to check it and refuses
 * before anything runs (#4244): it opens with what the User can do, in the built-in check's
 * sentence where it has one, and keeps the Check pill unless the program itself can't start (#4995).
 */
import type { FileCheckResult, OwnAiCheckProblem, OwnAiCheckStart } from "../../core/api";
import { runnerName } from "./askedAgent";

/** The User's own AI said, before it ran, why it can't check this item. */
export interface OwnAiRefusal {
  kind: "own-ai-refused";
  problem: OwnAiCheckProblem;
  /** The AI's name, as its lines name it. */
  agent: string;
  client: string | null;
  versions?: { found: string; lowest: string };
}

const REFUSALS: ReadonlySet<OwnAiCheckProblem> = new Set<OwnAiCheckProblem>([
  "no-documents",
  "reading",
  "missing",
  "signed-out",
  "git-bash",
  "too-old",
  "settings-unreadable",
  "settings-invalid",
  "bad-config",
  "unreachable",
  "no-answer",
  "check-unsupported",
  "managed-settings",
]);

/** What a refused start says in a file's card; null for a start that isn't such a refusal. */
export function ownAiRefusalOf(
  start: OwnAiCheckStart,
): Exclude<FileCheckResult, { kind: "cancelled" }> | OwnAiRefusal | null {
  if (start.kind !== "problem" || !REFUSALS.has(start.problem)) return null;
  if (start.problem === "no-documents") {
    return {
      kind: "no-documents",
      folderId: start.folderId ?? null,
      ...(start.unsearchable && { unsearchable: start.unsearchable }),
      ...(start.sharedText && { sharedText: start.sharedText }),
    };
  }
  if (start.problem === "reading") {
    return { kind: "no-documents", folderId: null, unsearchable: "reading" };
  }
  return {
    kind: "own-ai-refused",
    problem: start.problem,
    agent: runnerName({ agent: start.pairing, background: true }),
    client: start.pairing.client,
    ...(start.versions && { versions: start.versions }),
  };
}
