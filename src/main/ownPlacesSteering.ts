/**
 * Per-agent steering file and command matchers used by `agentSteering` in `./ownPlaces` (#3653, #4049).
 */
import { join } from "node:path";
import type { NoteAction } from "../core/api";
import type { SteeringNames } from "./ownPlaces";

type Steered = NonNullable<NoteAction["steers"]>;

const expandHome = (value: string, home: string): string =>
  value === "~"
    ? home
    : value.startsWith("~/") || value.startsWith("~\\")
      ? join(home, value.slice(2))
      : value;

const asPattern = (text: string) => {
  const windows = process.platform === "win32" || /^[A-Za-z]:[\\/]|^\\\\/.test(text);
  return text
    .split(windows ? /[/\\]/ : "/")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(windows ? "[/\\\\]" : "/");
};

export const steeringLists = (
  home: string,
  codexHome: string,
  opencodeConfig: string,
  opencodeData: string,
  opencodeConfigFile: string | undefined,
  opencodeDb: string | undefined,
  kimiHome: string,
  geminiHome: string,
  copilotHome: string,
): [Steered, SteeringNames][] => [
  [
    "claude-code",
    {
      files: new Set(["claude.md", "claude.local.md", ".mcp.json", ".claude.json"]),
      folders: new Set([".claude"]),
      near: ["CLAUDE.md", "CLAUDE.local.md", ".mcp.json", ".claude"],
      own: () => [join(home, ".claude"), join(home, ".claude.json")],
      named: new RegExp(
        [
          String.raw`claude(?:\.local)?\.md|\.mcp\.json|\.claude\.json|\.claude(?:$|[^\w.-])`,
          "CLAUDE_CONFIG_DIR",
          String.raw`\bclaude\s+(?:mcp|plugins?|features|config|login|logout)\b`,
        ].join("|"),
        "i",
      ),
      readBack: {
        home,
        below:
          /^\.claude\/projects\/[\w-]+\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/tool-results\/[\w-]+(?:\.\w+)?$/,
      },
    },
  ],
  [
    "codex",
    {
      files: new Set(),
      folders: new Set([".codex", ".agents"]),
      near: [".codex", ".agents"],
      own: () => [codexHome],
      named: new RegExp(
        [
          String.raw`\.codex(?:$|[^\w.-])|\.agents(?:$|[^\w.-])`,
          "CODEX_HOME",
          String.raw`\bcodex\s+(?:mcp|plugins?|features|config|login|logout)\b`,
          asPattern(codexHome),
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "opencode",
    {
      files: new Set(["opencode.json", "opencode.jsonc", "opencode.db"]),
      folders: new Set([".opencode"]),
      near: ["opencode.json", "opencode.jsonc", ".opencode"],
      own: () => [
        ...new Set([
          opencodeConfig,
          join(opencodeData, "opencode.db"),
          join(home, ".config", "opencode"),
          join(home, ".local", "share", "opencode", "opencode.db"),
          ...(opencodeConfigFile ? [expandHome(opencodeConfigFile, home)] : []),
          ...(opencodeDb ? [expandHome(opencodeDb, home)] : []),
        ]),
      ],
      named: new RegExp(
        [
          String.raw`opencode\.jsonc?|opencode\.db|\.opencode(?:$|[^\w.-])`,
          String.raw`\.config[\\/]opencode(?:$|[^\w.-])`,
          String.raw`\.local[\\/]share[\\/]opencode[\\/]opencode\.db`,
          String.raw`\bXDG_CONFIG_HOME\b[^\s;|&]*[\\/]opencode(?:$|[^\w.-])`,
          String.raw`\bXDG_DATA_HOME\b[^\s;|&]*[\\/]opencode(?:$|[^\w.-])`,
          "OPENCODE_CONFIG_DIR",
          String.raw`\bOPENCODE_CONFIG\b`,
          String.raw`\bOPENCODE_DB\b`,
          String.raw`\bopencode\s+(?:mcp|plugins?|auth|service)\b`,
          asPattern(opencodeConfig),
          asPattern(join(opencodeData, "opencode.db")),
          ...(opencodeConfigFile ? [asPattern(expandHome(opencodeConfigFile, home))] : []),
          ...(opencodeDb ? [asPattern(expandHome(opencodeDb, home))] : []),
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "qwen-code",
    {
      files: new Set(["qwen.md"]),
      folders: new Set([".qwen"]),
      near: ["QWEN.md", ".qwen"],
      own: () => [join(home, ".qwen")],
      named: new RegExp(
        [
          String.raw`qwen\.md|\.qwen(?:$|[^\w.-])`,
          "QWEN_HOME",
          "QWEN_CODE_SYSTEM_SETTINGS_PATH",
          "QWEN_CODE_SYSTEM_DEFAULTS_PATH",
          String.raw`\bqwen\s+(?:mcp|extensions?|skills?)\b`,
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "kimi-code",
    {
      files: new Set(["agents.md"]),
      folders: new Set([".kimi-code"]),
      near: ["AGENTS.md", ".kimi-code"],
      own: () => [...new Set([kimiHome, join(home, ".kimi-code")])],
      named: new RegExp(
        [
          String.raw`agents\.md|\.kimi-code(?:$|[^\w.-])`,
          "KIMI_CODE_HOME",
          String.raw`\bkimi\s+(?:provider|login|migrate)\b`,
          asPattern(kimiHome),
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "gemini-shared",
    {
      files: new Set(["gemini.md"]),
      folders: new Set([".gemini"]),
      near: ["GEMINI.md", ".gemini"],
      own: () => [...new Set([geminiHome, join(home, ".gemini")])],
      named: new RegExp(
        [
          String.raw`gemini\.md|\.gemini(?:$|[^\w.-])`,
          String.raw`\bagy\s+acp\b`,
          "GEMINI_CLI_HOME",
          "GEMINI_CLI_SYSTEM_SETTINGS_PATH",
          String.raw`\bgemini\s+(?:mcp|extensions?|skills?)\b`,
          asPattern(geminiHome),
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "goose",
    {
      files: new Set([".goosehints"]),
      folders: new Set([".goose"]),
      near: [".goosehints", ".goose"],
      own: () => [join(home, ".config", "goose")],
      named: new RegExp(
        [
          String.raw`\.goosehints|\.goose(?:$|[^\w.-])`,
          String.raw`\.config[\\/]goose(?:$|[^\w.-])`,
          "GOOSE_MODE",
          String.raw`\bgoose\s+(?:configure|acp|mcp)\b`,
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "copilot-cli",
    {
      files: new Set(["copilot-instructions.md"]),
      folders: new Set([".copilot"]),
      matches: (parts) => {
        const lower = parts.map((part) => part.toLowerCase());
        return lower.some((part, index) => {
          if (part !== ".github") return false;
          const next = lower[index + 1];
          if (next === "mcp.json") return index + 1 === lower.length - 1;
          if (
            next === "hooks" ||
            next === "extensions" ||
            next === "skills" ||
            next === "agents" ||
            next === "prompts" ||
            next === "copilot"
          ) {
            return index + 1 < lower.length;
          }
          return next === "instructions" && (lower.at(-1)?.endsWith(".instructions.md") ?? false);
        });
      },
      near: [
        "copilot-instructions.md",
        ".copilot",
        join(".github", "copilot-instructions.md"),
        join(".github", "hooks"),
        join(".github", "extensions"),
        join(".github", "instructions"),
        join(".github", "skills"),
        join(".github", "agents"),
        join(".github", "prompts"),
        join(".github", "copilot"),
        join(".github", "mcp.json"),
      ],
      own: () => [...new Set([copilotHome, join(home, ".copilot")])],
      named: new RegExp(
        [
          String.raw`copilot-instructions\.md|\.copilot(?:$|[^\w.-])`,
          String.raw`\.github[\\/](?:hooks|extensions|instructions|skills|agents|prompts|copilot)(?:$|[^\w.-])`,
          String.raw`\.github[\\/]mcp\.json(?:$|[^\w.-])`,
          String.raw`\.instructions\.md(?:$|[^\w.-])`,
          "(?<![A-Z0-9_])COPILOT_HOME(?![A-Z0-9_])",
          String.raw`\bcopilot\s+(?:mcp|config|login|plugin|skill|instruction)\b`,
          `${asPattern(copilotHome)}(?:$|[^\\w.-])`,
        ].join("|"),
        "i",
      ),
    },
  ],
];
