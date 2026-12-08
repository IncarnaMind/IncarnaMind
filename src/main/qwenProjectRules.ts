/**
 * Main-process record of Qwen Code project allow rules chosen on a Note's approval card (#4228).
 * Never trusts `<conversation>/.qwen/settings.json` on disk: every turn overwrites that file whole
 * with only the project rules IncarnaMind itself recorded from explicit card answers.
 */
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { NoteAskOption } from "../core/agents/noteAskOptions";
import type { NoteAction } from "../core/api";

const MAX_RECORDED_CONVERSATIONS = 512;
const recordedQwenProjectRules = new Map<string, Set<string>>();

const SAFE_RULE_NAME = /^[A-Za-z0-9_.-]+$/;
const EXPLICIT_TOOL_RULE = /^([A-Za-z0-9_.-]+)\(([^()]+)\)$/;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const qwenCwdKey = (cwd: string): string => {
  try {
    return realpathSync(cwd);
  } catch {
    return resolve(cwd);
  }
};

/** Clears IncarnaMind's in-memory record of Qwen project allow rules (tests and teardown). */
export function clearRecordedQwenProjectRules(cwd?: string): void {
  if (cwd === undefined) {
    recordedQwenProjectRules.clear();
    return;
  }
  recordedQwenProjectRules.delete(qwenCwdKey(cwd));
}

export function qwenProjectRulesFromChoice(
  option: NoteAskOption,
  action: NoteAction,
  mergedToolCall: Record<string, unknown>,
): string[] {
  const suffixMatch = /^always allow in project:\s*(.+)$/i.exec(option.label.trim());
  const suffix = suffixMatch?.[1]?.trim() ?? "";
  if (action.kind === "command") {
    const rules: string[] = [];
    if (suffix !== "") {
      for (const rawPart of suffix.split(",")) {
        const part = rawPart.trim();
        if (part === "" || /^[\s*]+$/.test(part)) continue;
        const explicit = EXPLICIT_TOOL_RULE.exec(part);
        if (explicit) {
          const inner = explicit[2]?.trim() ?? "";
          if (inner !== "" && !/^[\s*]+$/.test(inner)) rules.push(`${explicit[1]}(${inner})`);
          continue;
        }
        if (!part.includes("(") && !part.includes(")")) rules.push(`Bash(${part})`);
      }
    }
    if (rules.length > 0) return rules;
    const first = action.value.trim().split(/\s+/)[0] ?? "";
    if (first !== "" && /^[A-Za-z0-9_./-]+$/.test(first)) return [`Bash(${first} *)`];
    return [];
  }
  if (action.kind === "tool") {
    if (action.server && SAFE_RULE_NAME.test(action.server) && SAFE_RULE_NAME.test(action.value)) {
      return [`mcp__${action.server}__${action.value}`];
    }
    const rawName = text(mergedToolCall.name).trim();
    return SAFE_RULE_NAME.test(rawName) ? [rawName] : [];
  }
  if (action.kind === "search") return ["WebSearch"];
  if (action.kind === "web") return ["WebFetch"];
  if (SAFE_RULE_NAME.test(suffix)) return [suffix];
  const rawName = text(mergedToolCall.name).trim();
  return SAFE_RULE_NAME.test(rawName) ? [rawName] : [];
}

export function recordQwenProjectChoice(
  cwd: string | undefined,
  option: NoteAskOption,
  action: NoteAction,
  mergedToolCall: Record<string, unknown>,
): void {
  if (!cwd) return;
  const rules = qwenProjectRulesFromChoice(option, action, mergedToolCall);
  if (rules.length === 0) return;
  const key = qwenCwdKey(cwd);
  let kept = recordedQwenProjectRules.get(key);
  if (!kept) {
    if (recordedQwenProjectRules.size >= MAX_RECORDED_CONVERSATIONS) {
      const oldest = recordedQwenProjectRules.keys().next().value;
      if (oldest !== undefined) recordedQwenProjectRules.delete(oldest);
    }
    kept = new Set<string>();
    recordedQwenProjectRules.set(key, kept);
  }
  for (const rule of rules) kept.add(rule);
}

export async function recordedQwenProjectRulesFor(cwd: string): Promise<string[] | undefined> {
  const key = await realpath(cwd).catch(() => resolve(cwd));
  const kept = recordedQwenProjectRules.get(key);
  return kept && kept.size > 0 ? [...kept] : undefined;
}
