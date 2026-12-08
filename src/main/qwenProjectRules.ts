/**
 * Main-process record of Qwen Code project allow rules chosen on a Note's approval card (#4228).
 * Never trusts `<conversation>/.qwen/settings.json` on disk: every turn overwrites that file whole
 * with `permissions.deny` protecting `~/.qwen` and `<conversation>/.qwen`, plus only the project
 * allow rules IncarnaMind itself derived from the card's action and confirmed against its label.
 */
import { realpathSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { NoteAskOption } from "../core/agents/noteAskOptions";
import type { NoteAction } from "../core/api";

interface RecordedEntry {
  dev: number;
  ino: number;
  rules: Set<string>;
}

const MAX_RECORDED_CONVERSATIONS = 512;
const recordedQwenProjectRules = new Map<string, RecordedEntry>();

const SAFE_RULE_NAME = /^[A-Za-z0-9_.-]+$/;
const SAFE_HOST = /^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])$/;
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const FORBIDDEN_WORD_CHAR = /[\s()*$`|;&<>\r\n]/;

const qwenCwdKey = (cwd: string): string => {
  try {
    return realpathSync(cwd);
  } catch {
    const resolved = resolve(cwd);
    try {
      return join(realpathSync(dirname(resolved)), basename(resolved));
    } catch {
      return resolved;
    }
  }
};

/** Clears IncarnaMind's in-memory record of Qwen project allow rules (deletion and tests). */
export function clearRecordedQwenProjectRules(cwd?: string): void {
  if (cwd === undefined) {
    recordedQwenProjectRules.clear();
    return;
  }
  recordedQwenProjectRules.delete(qwenCwdKey(cwd));
  recordedQwenProjectRules.delete(resolve(cwd));
}

function splitSimpleCommands(command: string): string[] | null {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? "";
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (!inSingle && ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (inDouble && (ch === "`" || (ch === "$" && command[i + 1] === "("))) return null;
    if (!inSingle && !inDouble) {
      if (ch === "(" || ch === ")" || ch === "`" || ch === "{" || ch === "}") return null;
      if (ch === ";" || ch === "\n" || ch === "\r" || ch === "&" || ch === "|") {
        if ((ch === "&" || ch === "|") && command[i + 1] === ch) i++;
        segments.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (inSingle || inDouble || escaped) return null;
  segments.push(current);
  return segments;
}

function tokenizeSimpleCommand(segment: string): Array<{ text: string; quoted: boolean }> | null {
  const tokens: Array<{ text: string; quoted: boolean }> = [];
  let buf = "";
  let inToken = false;
  let quoted = false;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i] ?? "";
    if (escaped) {
      buf += ch;
      inToken = true;
      escaped = false;
      continue;
    }
    if (!inSingle && ch === "\\") {
      escaped = true;
      inToken = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      inToken = true;
      quoted = true;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      inToken = true;
      quoted = true;
      continue;
    }
    if (!inSingle && !inDouble && (ch === " " || ch === "\t")) {
      if (inToken) {
        tokens.push({ text: buf, quoted });
        buf = "";
        inToken = false;
        quoted = false;
      }
      continue;
    }
    buf += ch;
    inToken = true;
  }
  if (inSingle || inDouble || escaped) return null;
  if (inToken) tokens.push({ text: buf, quoted });
  return tokens;
}

function extractCommandFirstWords(command: string): string[] | null {
  const segments = splitSimpleCommands(command);
  if (!segments) return null;
  const words: string[] = [];
  const seen = new Set<string>();
  for (const segment of segments) {
    if (segment.trim() === "") continue;
    const tokens = tokenizeSimpleCommand(segment);
    if (!tokens || tokens.length === 0) return null;
    let idx = 0;
    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (!tok || tok.quoted || !ENV_ASSIGN.test(tok.text)) break;
      idx++;
    }
    const word = tokens[idx]?.text ?? "";
    if (word === "" || FORBIDDEN_WORD_CHAR.test(word)) return null;
    if (!seen.has(word)) {
      seen.add(word);
      words.push(word);
    }
  }
  return words.length > 0 ? words : null;
}

function matchLabelToCandidates(suffix: string, candidates: readonly string[]): string[] | null {
  if (suffix === "" || candidates.length === 0) return null;
  const matched: string[] = [];
  const memo = new Set<number>();
  const dfs = (pos: number): boolean => {
    if (pos === suffix.length) return true;
    if (memo.has(pos)) return false;
    memo.add(pos);
    for (const candidate of candidates) {
      if (!suffix.startsWith(candidate, pos)) continue;
      const next = pos + candidate.length;
      if (next === suffix.length) {
        matched.push(candidate);
        return true;
      }
      if (suffix.startsWith(", ", next)) {
        matched.push(candidate);
        if (dfs(next + 2)) return true;
        matched.pop();
      }
    }
    return false;
  };
  return dfs(0) ? [...new Set(matched)] : null;
}

function webFetchHostOf(action: NoteAction): string | null {
  if (action.kind !== "web") return null;
  const raw = action.value.trim();
  if (raw !== "") {
    try {
      const host = new URL(raw).hostname.trim().toLowerCase();
      if (host !== "" && SAFE_HOST.test(host)) return host;
    } catch {
      // Fall through to action.host.
    }
  }
  const fallback = (action.host ?? "").trim().toLowerCase();
  if (fallback === "") return null;
  try {
    const host = new URL(`http://${fallback}`).hostname.trim().toLowerCase();
    return host !== "" && SAFE_HOST.test(host) ? host : null;
  } catch {
    return null;
  }
}

export function qwenProjectRulesFromChoice(option: NoteAskOption, action: NoteAction): string[] {
  const label = option.label.trim();
  if (action.kind === "command") {
    const suffixMatch = /^always allow in project:\s*(.+)$/i.exec(label);
    const suffix = suffixMatch?.[1]?.trim() ?? "";
    if (suffix === "") return [];
    const words = extractCommandFirstWords(action.value);
    if (!words) return [];
    const candidates = words.map((word) => `${word} *`);
    const aligned = matchLabelToCandidates(suffix, candidates);
    return aligned ? aligned.map((pattern) => `Bash(${pattern})`) : [];
  }
  if (action.kind === "web") {
    const host = webFetchHostOf(action);
    return host ? [`WebFetch(${host})`] : [];
  }
  if (action.kind === "search") {
    return ["WebSearch"];
  }
  if (action.kind === "tool") {
    if (action.server && SAFE_RULE_NAME.test(action.server) && SAFE_RULE_NAME.test(action.value)) {
      const full = `mcp__${action.server}__${action.value}`;
      const suffixMatch = /^always allow in project:\s*(.+)$/i.exec(label);
      const suffix = suffixMatch?.[1]?.trim() ?? "";
      if (suffix === "" || suffix === action.value || suffix === full) return [full];
    }
    return [];
  }
  return [];
}

export function recordQwenProjectChoice(
  cwd: string | undefined,
  option: NoteAskOption,
  action: NoteAction,
): void {
  if (!cwd) return;
  const rules = qwenProjectRulesFromChoice(option, action);
  if (rules.length === 0) return;
  const key = qwenCwdKey(cwd);
  let dirStat: ReturnType<typeof statSync>;
  try {
    dirStat = statSync(key);
  } catch {
    return;
  }
  let entry = recordedQwenProjectRules.get(key);
  if (!entry || entry.dev !== dirStat.dev || entry.ino !== dirStat.ino) {
    if (!entry && recordedQwenProjectRules.size >= MAX_RECORDED_CONVERSATIONS) {
      const oldest = recordedQwenProjectRules.keys().next().value;
      if (oldest !== undefined) recordedQwenProjectRules.delete(oldest);
    }
    entry = { dev: dirStat.dev, ino: dirStat.ino, rules: new Set<string>() };
    recordedQwenProjectRules.set(key, entry);
  }
  for (const rule of rules) entry.rules.add(rule);
}

export async function recordedQwenProjectRulesFor(cwd: string): Promise<string[] | undefined> {
  const key = await realpath(cwd).catch(() => qwenCwdKey(cwd));
  const entry = recordedQwenProjectRules.get(key);
  if (!entry) return undefined;
  const dirStat = await stat(key).catch(() => null);
  if (!dirStat || dirStat.dev !== entry.dev || dirStat.ino !== entry.ino) {
    recordedQwenProjectRules.delete(key);
    return undefined;
  }
  return entry.rules.size > 0 ? [...entry.rules] : undefined;
}

const qwenAbsDirPattern = (dir: string): string =>
  `//${dir.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\/+/, "")}/**`;

/**
 * Deny rules written into `<conversation>/.qwen/settings.json` on every turn so `Allow All Edits`
 * (`auto-edit`) cannot overwrite `~/.qwen/settings.json` (or `<conversation>/.qwen/settings.json`).
 */
export async function qwenProtectedSettingsDenyRules(
  cwd: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<string[]> {
  const patterns = new Set<string>(["~/.qwen/**", ".qwen/**"]);
  const addDir = async (dir: string | undefined) => {
    const trimmed = dir?.trim();
    if (!trimmed) return;
    const resolved = resolve(trimmed);
    patterns.add(qwenAbsDirPattern(resolved));
    const real = await realpath(resolved).catch(() => resolved);
    if (real !== resolved) patterns.add(qwenAbsDirPattern(real));
  };
  const home = environment.HOME?.trim() || environment.USERPROFILE?.trim() || homedir();
  await addDir(join(home, ".qwen"));
  if (environment.QWEN_HOME?.trim()) await addDir(environment.QWEN_HOME.trim());
  await addDir(join(await realpath(cwd).catch(() => resolve(cwd)), ".qwen"));
  const rules: string[] = [];
  for (const pattern of patterns) rules.push(`Edit(${pattern})`, `Write(${pattern})`);
  return rules;
}
