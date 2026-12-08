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
const LONG_FLAG = /^--[a-z][a-z0-9-]*$/;
const WEB_FETCH_TOOLS = new Set(["web_fetch", "webfetch"]);
const FORBIDDEN_WORD_CHAR = /[\s()*$`|;&<>\r\n]/;

function toolNameOf(toolCall: Record<string, unknown> | undefined): string {
  if (!toolCall) return "";
  if (typeof toolCall.name === "string" && toolCall.name !== "") return toolCall.name;
  const meta = toolCall._meta;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return "";
  const record = meta as Record<string, unknown>;
  return typeof record.toolName === "string" && record.toolName !== ""
    ? record.toolName
    : typeof record.tool === "string"
      ? record.tool
      : "";
}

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
  if (cwd === undefined) recordedQwenProjectRules.clear();
  else {
    recordedQwenProjectRules.delete(qwenCwdKey(cwd));
    recordedQwenProjectRules.delete(resolve(cwd));
  }
}

interface ShellToken {
  text: string;
  quoted: boolean;
}

function parseSimpleCommands(command: string): ShellToken[][] | null {
  const commands: ShellToken[][] = [];
  let tokens: ShellToken[] = [];
  let buf = "";
  let inToken = false;
  let quoted = false;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  const flushToken = () => {
    if (!inToken) return;
    tokens.push({ text: buf, quoted });
    buf = "";
    inToken = false;
    quoted = false;
  };
  const flushCommand = () => {
    flushToken();
    if (tokens.length > 0) {
      commands.push(tokens);
      tokens = [];
    }
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? "";
    if (escaped) {
      buf += ch;
      inToken = true;
      escaped = false;
      continue;
    }
    if (!inSingle && ch === "\\") {
      escaped = inToken = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      inToken = quoted = true;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      inToken = quoted = true;
      continue;
    }
    if (inDouble && (ch === "`" || (ch === "$" && command[i + 1] === "("))) return null;
    if (!inSingle && !inDouble) {
      if ("()`{}".includes(ch)) return null;
      if (ch === "#" && !inToken) {
        while (i + 1 < command.length && command[i + 1] !== "\n" && command[i + 1] !== "\r") i++;
        continue;
      }
      if (";\n\r&|".includes(ch)) {
        if ((ch === "&" || ch === "|") && command[i + 1] === ch) i++;
        flushCommand();
        continue;
      }
      if (ch === " " || ch === "\t") {
        flushToken();
        continue;
      }
    }
    buf += ch;
    inToken = true;
  }
  if (inSingle || inDouble || escaped) return null;
  flushCommand();
  return commands;
}

const isSafeSub = (tok: ShellToken | undefined): tok is ShellToken =>
  tok !== undefined &&
  !tok.quoted &&
  tok.text !== "" &&
  !tok.text.startsWith("-") &&
  !FORBIDDEN_WORD_CHAR.test(tok.text);

function extractCommandCandidates(command: string): string[] | null {
  const commands = parseSimpleCommands(command);
  if (!commands || commands.length === 0) return null;
  const seen = new Set<string>();
  for (const tokens of commands) {
    let idx = 0;
    while (idx < tokens.length && !tokens[idx]?.quoted && ENV_ASSIGN.test(tokens[idx]?.text ?? ""))
      idx++;
    const wordTok = tokens[idx];
    const word = wordTok?.text ?? "";
    if (!wordTok || wordTok.quoted || word === "" || FORBIDDEN_WORD_CHAR.test(word)) return null;
    seen.add(word);
    seen.add(`${word} *`);
    let subIdx = idx + 1;
    while (
      subIdx < tokens.length &&
      !tokens[subIdx]?.quoted &&
      LONG_FLAG.test(tokens[subIdx]?.text ?? "")
    ) {
      subIdx++;
    }
    const subTok = tokens[subIdx];
    if (isSafeSub(subTok)) {
      seen.add(`${word} ${subTok.text}`);
      seen.add(`${word} ${subTok.text} *`);
    }
  }
  return seen.size > 0 ? [...seen] : null;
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
  const inputs = [action.value.trim(), action.host ? `http://${action.host.trim()}` : ""];
  for (const candidate of inputs) {
    if (!candidate) continue;
    try {
      const host = new URL(candidate).hostname.trim().toLowerCase();
      if (host && SAFE_HOST.test(host)) return host;
    } catch {}
  }
  return null;
}

const projectLabelSuffix = (label: string): string =>
  /^always allow in project:\s*(.+)$/i.exec(label.trim())?.[1]?.trim() ?? "";

export function qwenProjectRulesFromChoice(
  option: NoteAskOption,
  action: NoteAction,
  mergedToolCall?: Record<string, unknown>,
): string[] {
  if (action.kind === "command") {
    const suffix = projectLabelSuffix(option.label);
    const candidates = suffix ? extractCommandCandidates(action.value) : null;
    const aligned = candidates ? matchLabelToCandidates(suffix, candidates) : null;
    return aligned ? aligned.map((pattern) => `Bash(${pattern})`) : [];
  }
  if (action.kind === "web") {
    if (!WEB_FETCH_TOOLS.has(toolNameOf(mergedToolCall).trim().toLowerCase())) return [];
    const host = webFetchHostOf(action);
    return host ? [`WebFetch(${host})`] : [];
  }
  if (action.kind === "search") return ["WebSearch"];
  if (action.kind === "tool") {
    if (action.server && SAFE_RULE_NAME.test(action.server) && SAFE_RULE_NAME.test(action.value)) {
      const full = `mcp__${action.server}__${action.value}`;
      const suffix = projectLabelSuffix(option.label);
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
  mergedToolCall?: Record<string, unknown>,
): void {
  if (!cwd) return;
  const rules = qwenProjectRulesFromChoice(option, action, mergedToolCall);
  if (rules.length === 0) return;
  const key = qwenCwdKey(cwd);
  const dirStat = statSync(key, { throwIfNoEntry: false });
  if (!dirStat) return;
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

const qwenAbsPathPattern = (pathStr: string, globSuffix: string): string =>
  `//${pathStr.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\/+/, "")}${globSuffix}`;

const realOrParent = async (resolved: string): Promise<string> =>
  (await realpath(resolved).catch(() => null)) ??
  (await realpath(dirname(resolved))
    .then((parent) => join(parent, basename(resolved)))
    .catch(() => resolved));

/**
 * Deny rules written into `<conversation>/.qwen/settings.json` on every turn so `Allow All Edits`
 * (`auto-edit`) cannot overwrite `~/.qwen`, `~/.env`, or `<conversation>/.qwen`.
 */
export async function qwenProtectedSettingsDenyRules(
  cwd: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<string[]> {
  const patterns = new Set<string>(["~/.qwen/**", "~/.env", ".qwen/**"]);
  const addPath = async (target: string | undefined, globSuffix: string, base?: string) => {
    const trimmed = target?.trim();
    if (!trimmed) return;
    const resolved = base ? resolve(base, trimmed) : resolve(trimmed);
    patterns.add(qwenAbsPathPattern(resolved, globSuffix));
    const real = await realOrParent(resolved);
    if (real !== resolved) patterns.add(qwenAbsPathPattern(real, globSuffix));
  };
  const home = environment.HOME?.trim() || environment.USERPROFILE?.trim() || homedir();
  const realCwd = await realpath(cwd).catch(() => resolve(cwd));
  await addPath(join(home, ".qwen"), "/**");
  await addPath(join(home, ".env"), "");
  const qwenHome = environment.QWEN_HOME?.trim();
  if (qwenHome) {
    if (/^~(?:[/\\]|$)/.test(qwenHome)) {
      const segs = qwenHome
        .slice(2)
        .split(/[/\\]+/)
        .filter(Boolean);
      patterns.add(segs.length > 0 ? `~/${segs.join("/")}/**` : "~/**");
      await addPath(join(home, ...segs), "/**");
    } else {
      await addPath(qwenHome, "/**", realCwd);
    }
  }
  await addPath(join(realCwd, ".qwen"), "/**");
  return [...patterns].flatMap((pattern) => [`Edit(${pattern})`, `Write(${pattern})`]);
}
