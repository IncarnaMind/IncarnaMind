/**
 * Extracts a compact, single-line input preview (at most 300 characters) for an ACP tool call
 * without ever reading or leaking environment variables or secrets (#4392).
 */
export const MAX_TOOL_INPUT_CHARS = 300;

const ENV_KEYS = new Set([
  "env",
  "environment",
  "envvar",
  "envvars",
  "environmentvariables",
  "processenv",
  "shellenv",
]);

const SECRET_KEY_RE =
  /secret|token|password|passwd|apikey|accesskey|privatekey|authorization|credential|cookie/;

const RUN_COMMAND_TOOLS = new Set([
  "run_command",
  "bash",
  "shell",
  "execute",
  "execute_command",
  "run_shell_command",
  "terminal",
]);

const READ_FILE_TOOLS = new Set(["read_file", "view_file", "read", "open_file", "cat"]);

/** @param {string} key */
function isSensitiveOrEnvKey(key) {
  const compact = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return ENV_KEYS.has(compact) || SECRET_KEY_RE.test(compact);
}

/** @param {unknown} value @param {number} [depth] @returns {unknown} */
function sanitizeInputValue(value, depth = 0) {
  if (depth > 6 || value === undefined) return undefined;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const cleaned = sanitizeInputValue(item, depth + 1);
      if (cleaned !== undefined) out.push(cleaned);
    }
    return out;
  }
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (isSensitiveOrEnvKey(k)) continue;
    const cleaned = sanitizeInputValue(v, depth + 1);
    if (cleaned !== undefined) out[k] = cleaned;
  }
  return out;
}

/** @param {string} raw @returns {string | null} */
export function clipToolInputText(raw) {
  const normalized = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return null;
  if (normalized.length <= MAX_TOOL_INPUT_CHARS) return normalized;
  return `${normalized.slice(0, MAX_TOOL_INPUT_CHARS - 3).trimEnd()}...`;
}

/** @param {Record<string, unknown>} obj @param {readonly string[]} keys @returns {string | null} */
function firstStringField(obj, keys) {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return null;
}

/** @param {unknown} locations @returns {string | null} */
function firstLocationPath(locations) {
  if (!Array.isArray(locations)) return null;
  for (const loc of locations) {
    if (loc && typeof loc === "object" && typeof loc.path === "string" && loc.path.trim()) {
      return loc.path;
    }
  }
  return null;
}

/** @param {string | null | undefined} raw @returns {string} */
function normalizeToolId(raw) {
  if (!raw) return "";
  const stripped = raw
    .trim()
    .replace(/^Run\s+/i, "")
    .replace(/^mcp_incarnamind_note_/, "")
    .replace(/^mcp__incarnamind__/, "")
    .replace(/^incarnamind_note__/, "")
    .replace(/^incarnamind_note_/, "")
    .replace(/^incarnamind__/, "")
    .replace(/^incarnamind_/, "")
    .replace(/^mcp__/, "")
    .replace(/^mcp_/, "");
  return (stripped.split(/\s+/)[0] ?? "").toLowerCase();
}

/**
 * Extracts a safe single-line summary of a program tool call's input:
 * - `run_command` / execute tools: command line only
 * - `read_file` / read tools: file path only
 * - `call_mcp_tool`: `<toolName> <sanitized arguments>`
 * - other tools: sanitized JSON arguments (never env or secret fields)
 *
 * @param {{
 *   name?: string | null;
 *   title?: string | null;
 *   toolKind?: string | null;
 *   metaToolName?: string | null;
 *   rawInput?: unknown;
 *   locations?: unknown;
 * }} input
 * @returns {string | null}
 */
export function extractToolCallInputText(input) {
  const { name, title, toolKind, metaToolName, rawInput, locations } = input;
  const toolId = normalizeToolId(metaToolName || name || title);
  const inputObj =
    rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
      ? /** @type {Record<string, unknown>} */ (rawInput)
      : null;

  if (RUN_COMMAND_TOOLS.has(toolId) || toolKind === "execute") {
    if (typeof rawInput === "string") return clipToolInputText(rawInput);
    if (inputObj) {
      const cmdStr = firstStringField(inputObj, [
        "CommandLine",
        "command",
        "cmd",
        "script",
        "commandLine",
        "command_line",
      ]);
      if (cmdStr) return clipToolInputText(cmdStr);
      const cmdArr = Array.isArray(inputObj.cmd)
        ? inputObj.cmd
        : Array.isArray(inputObj.command)
          ? inputObj.command
          : null;
      if (cmdArr) {
        const joined = cmdArr.filter((part) => typeof part === "string").join(" ");
        if (joined.trim()) return clipToolInputText(joined);
      }
    }
  }

  if (READ_FILE_TOOLS.has(toolId) || toolKind === "read") {
    if (typeof rawInput === "string") return clipToolInputText(rawInput);
    if (inputObj) {
      const filePath = firstStringField(inputObj, [
        "Path",
        "path",
        "file_path",
        "filePath",
        "AbsolutePath",
        "absolutePath",
        "TargetFile",
        "targetFile",
        "uri",
        "file",
      ]);
      if (filePath) return clipToolInputText(filePath);
    }
    const locPath = firstLocationPath(locations);
    if (locPath) return clipToolInputText(locPath);
  }

  if (
    toolId === "call_mcp_tool" ||
    (inputObj !== null &&
      firstStringField(inputObj, ["ToolName", "toolName"]) !== null &&
      ("Arguments" in inputObj ||
        "arguments" in inputObj ||
        "args" in inputObj ||
        "ServerName" in inputObj ||
        "serverName" in inputObj))
  ) {
    if (inputObj) {
      const mcpTool = firstStringField(inputObj, ["ToolName", "toolName", "tool", "name"]);
      const rawArgs =
        "Arguments" in inputObj
          ? inputObj.Arguments
          : "arguments" in inputObj
            ? inputObj.arguments
            : "args" in inputObj
              ? inputObj.args
              : undefined;
      if (mcpTool) {
        if (rawArgs !== undefined && rawArgs !== null) {
          let argValue = rawArgs;
          if (typeof rawArgs === "string") {
            const trimmed = rawArgs.trim();
            if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
              try {
                argValue = JSON.parse(trimmed);
              } catch {
                argValue = rawArgs;
              }
            }
          }
          const sanitized = sanitizeInputValue(argValue);
          const argsStr =
            typeof sanitized === "string" ? sanitized : JSON.stringify(sanitized ?? {});
          return clipToolInputText(argsStr ? `${mcpTool} ${argsStr}` : mcpTool);
        }
        return clipToolInputText(mcpTool);
      }
    }
  }

  if (typeof rawInput === "string") return clipToolInputText(rawInput);
  if (inputObj) {
    const sanitized = /** @type {Record<string, unknown>} */ (sanitizeInputValue(inputObj));
    if (Object.keys(sanitized).length > 0) {
      return clipToolInputText(JSON.stringify(sanitized));
    }
  } else if (Array.isArray(rawInput) && rawInput.length > 0) {
    return clipToolInputText(JSON.stringify(sanitizeInputValue(rawInput)));
  }

  const locPath = firstLocationPath(locations);
  if (locPath) return clipToolInputText(locPath);
  return null;
}
