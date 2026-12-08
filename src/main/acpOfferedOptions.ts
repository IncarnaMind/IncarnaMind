/*
 * Adapted from stablyai/orca (commit 3a2e4b5f11b61e9a4b871b7d1f3d4f5f21b9a0b4),
 * licensed under the MIT License. See NOTICE in the repository root.
 */
/**
 * Parses and answers offered ACP `session/request_permission` options verbatim (#4049).
 */
import {
  isAllowOptionKind,
  isLastingOptionKind,
  isNoteOptionAnswer,
  isRejectOptionKind,
  type NoteAskOption,
  type NoteAskOptionKind,
  optionAnswerId,
  plainAllowOnceOption,
} from "../core/agents/noteAskOptions";
import type { NoteAction, NoteAnswer } from "../core/api";
import { object } from "./agentCommand";

const STANDARD_KINDS: ReadonlySet<NoteAskOptionKind> = new Set([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);
const MAX_WARNING_CHARS = 512;

const text = (value: unknown) => (typeof value === "string" ? value : "");

const isStandardKind = (value: string): value is NoteAskOptionKind =>
  STANDARD_KINDS.has(value as NoteAskOptionKind);

const trimWarning = (value: string): string | undefined => {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed === "") return undefined;
  return collapsed.length > MAX_WARNING_CHARS
    ? `${collapsed.slice(0, MAX_WARNING_CHARS - 1).trimEnd()}…`
    : collapsed;
};

/** Reads Antigravity's `_meta["agy.security.warning"]` string or `{ title?, message? }` object. */
function warningFromMeta(meta: unknown): string | undefined {
  const raw = object(meta)["agy.security.warning"];
  if (typeof raw === "string") return trimWarning(raw);
  const rec = object(raw);
  const message = text(rec.message).trim();
  const title = text(rec.title).trim();
  if (message !== "" && title !== "" && !message.startsWith(title)) {
    return trimWarning(`${title}: ${message}`);
  }
  return trimWarning(message || title);
}

/**
 * Extracts every permission option an ACP program offered in its own order.
 * Fails closed (`null`) if options are empty, any `optionId` is blank/duplicated, any `kind` is
 * outside the four standard ACP permission kinds, or no allow option is offered.
 */
export function offeredOptionsOfAcp(params: Record<string, unknown>): NoteAskOption[] | null {
  if (!Array.isArray(params.options) || params.options.length === 0) return null;
  const seen = new Set<string>();
  const requestWarning = warningFromMeta(params._meta);
  const hasLasting = params.options.some((each) =>
    isLastingOptionKind(text(object(each).kind) as NoteAskOptionKind),
  );
  const offered: NoteAskOption[] = [];
  for (const each of params.options) {
    const rec = object(each);
    const id = text(rec.optionId);
    const kind = text(rec.kind);
    if (id.trim() === "" || seen.has(id) || !isStandardKind(kind)) return null;
    seen.add(id);
    const rawName = text(rec.name).trim();
    const label = rawName === "" || isStandardKind(rawName) ? "" : rawName;
    const optionWarning = warningFromMeta(rec._meta);
    const warning =
      optionWarning ??
      (requestWarning && (isLastingOptionKind(kind) || (!hasLasting && isAllowOptionKind(kind)))
        ? requestWarning
        : undefined);
    offered.push({
      id,
      label,
      kind,
      ...(warning !== undefined && { warning }),
    });
  }
  if (!offered.some((each) => isAllowOptionKind(each.kind))) return null;
  return offered;
}

/**
 * Builds the ACP `session/request_permission` response for a chosen answer. Accepts only an
 * offered `option:<id>` (or `"once"` for an offered `allow_once`, `"deny"` for refusal); anything
 * unoffered fails closed to `reject_once` if offered, else `cancelled`.
 */
export function answerOfferedOption(
  offered: readonly NoteAskOption[],
  given: NoteAnswer,
): Record<string, unknown> {
  const rejectOnce = offered.find((each) => each.kind === "reject_once");
  const refuse = () =>
    rejectOnce
      ? { outcome: { outcome: "selected", optionId: rejectOnce.id } }
      : { outcome: { outcome: "cancelled" } };
  if (isNoteOptionAnswer(given)) {
    const id = optionAnswerId(given);
    return offered.some((each) => each.id === id)
      ? { outcome: { outcome: "selected", optionId: id } }
      : refuse();
  }
  if (given === "once") {
    const allowOnce = plainAllowOnceOption(offered);
    return allowOnce ? { outcome: { outcome: "selected", optionId: allowOnce.id } } : refuse();
  }
  return refuse();
}

/** Classifies a resolved Note answer for an ACP permission card as `"allow"`, `"deny"`, or `"other"`. */
export function acpAnswerOutcome(
  given: NoteAnswer,
  options?: readonly NoteAskOption[],
): "allow" | "deny" | "other" {
  if (given === "deny") return "deny";
  if (given === "once") return "allow";
  if (!isNoteOptionAnswer(given)) return "other";
  const chosen = options?.find((each) => each.id === optionAnswerId(given));
  if (!chosen) return "other";
  if (isRejectOptionKind(chosen.kind)) return "deny";
  if (isAllowOptionKind(chosen.kind)) return "allow";
  return "other";
}

/** True when a tool action writes/runs against an AI's own steering files or an unreadable symlink. */
export const isSteeringAcpAction = (action: NoteAction | null): boolean =>
  action?.steers !== undefined || action?.unsure === true;
