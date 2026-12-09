export type LiveProgramId =
  | "claude-code"
  | "codex"
  | "opencode"
  | "qwen-code"
  | "antigravity"
  | "goose"
  | "custom-acp"
  | "gemini-cli"
  | "cursor-cli"
  | "copilot-cli";

export interface ProgramSpec {
  id: LiveProgramId;
  title: string;
  /** Default command name looked up on PATH (empty for custom-acp). */
  binaryName: string;
  /** Alternative binary names accepted on PATH (e.g. Cursor CLI's `agent`). */
  altBinaryNames?: readonly string[];
  /** Default ACP command-line arguments appended when running standalone. */
  acpArgs: readonly string[];
  /** Key in `createOwnAi(...)` options for source mode (absent for custom-acp). */
  ownAiOptionKey?: string;
  /** Environment variable read by `--mode test` Electron builds (absent for custom-acp). */
  testEnvVar?: string;
  /** Supports sealed background Checks in `ownRun.ts` (whole-Note and one-sentence). */
  sealedCheck?: true;
}

export const PROGRAM_SPECS: Record<LiveProgramId, ProgramSpec> = {
  "claude-code": {
    id: "claude-code",
    title: "Claude Code",
    binaryName: "claude",
    acpArgs: [],
    ownAiOptionKey: "command",
    testEnvVar: "INCARNAMIND_TEST_OWN_AI",
    sealedCheck: true,
  },
  codex: {
    id: "codex",
    title: "Codex CLI",
    binaryName: "codex",
    acpArgs: [],
    ownAiOptionKey: "codexCommand",
    testEnvVar: "INCARNAMIND_TEST_OWN_CODEX",
    sealedCheck: true,
  },
  opencode: {
    id: "opencode",
    title: "OpenCode",
    binaryName: "opencode",
    acpArgs: ["acp"],
    ownAiOptionKey: "opencodeCommand",
    testEnvVar: "INCARNAMIND_TEST_OWN_OPENCODE",
    sealedCheck: true,
  },
  "qwen-code": {
    id: "qwen-code",
    title: "Qwen Code",
    binaryName: "qwen",
    acpArgs: ["--acp"],
    ownAiOptionKey: "qwenCommand",
    testEnvVar: "INCARNAMIND_TEST_OWN_QWEN",
    sealedCheck: true,
  },
  antigravity: {
    id: "antigravity",
    title: "Antigravity CLI",
    binaryName: "agy",
    acpArgs: ["acp"],
    ownAiOptionKey: "antigravityCommand",
    testEnvVar: "INCARNAMIND_TEST_OWN_ANTIGRAVITY",
  },
  goose: {
    id: "goose",
    title: "Goose CLI",
    binaryName: "goose",
    acpArgs: ["acp"],
    ownAiOptionKey: "gooseCommand",
    testEnvVar: "INCARNAMIND_TEST_OWN_GOOSE",
  },
  "custom-acp": {
    id: "custom-acp",
    title: "Another program (custom ACP)",
    binaryName: "",
    acpArgs: [],
  },
  "gemini-cli": {
    id: "gemini-cli",
    title: "Gemini CLI",
    binaryName: "gemini",
    acpArgs: ["--acp"],
    ownAiOptionKey: "geminiCommand",
    testEnvVar: "INCARNAMIND_TEST_OWN_GEMINI",
  },
  "cursor-cli": {
    id: "cursor-cli",
    title: "Cursor CLI",
    binaryName: "cursor-agent",
    altBinaryNames: ["agent"],
    acpArgs: ["acp"],
    ownAiOptionKey: "cursorCliCommand",
    testEnvVar: "INCARNAMIND_TEST_OWN_CURSOR_CLI",
  },
  "copilot-cli": {
    id: "copilot-cli",
    title: "GitHub Copilot CLI",
    binaryName: "copilot",
    acpArgs: ["--acp", "--stdio"],
    ownAiOptionKey: "copilotCliCommand",
    testEnvVar: "INCARNAMIND_TEST_OWN_COPILOT_CLI",
  },
};

export interface FixtureDocument {
  filename: string;
  content: string;
}

export const TEST_DOCUMENTS: readonly FixtureDocument[] = [
  {
    filename: "Northwind-Q3-2026-Results.md",
    content: [
      "# Northwind Logistics — Q3 2026 Financial Results / 2026 年第三季度财报",
      "",
      "Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.",
      "Operating margin in Q3 2026 reached 18.4%, compared with 16.0% in Q3 2025.",
      "Cold-chain freight accounted for $19.6 million of total quarterly revenue.",
      "",
      "Northwind 物流 2026 年第三季度营收为 4820 万美元，同比增长 11.5%。",
      "2026 年第三季度营业利润率达到 18.4%，高于 2025 年第三季度的 16.0%。",
      "冷链货运贡献了 1960 万美元的季度营收。",
    ].join("\n"),
  },
  {
    filename: "Northwind-Facilities-Summary.md",
    content: [
      "# Northwind Logistics — Facilities & Staffing / 站点与人员概况",
      "",
      "Northwind operates 3 regional hubs in Seattle, Rotterdam, and Singapore with 1,420 total staff.",
      "The Rotterdam hub completed its solar roof upgrade on August 14, 2026, cutting electricity use by 22%.",
      "Fleet on-time delivery stood at 96.7% across all three hubs during Q3 2026.",
      "",
      "Northwind 在西雅图、鹿特丹和新加坡运营 3 个区域中心，总员工人数为 1,420 人。",
      "鹿特丹中心于 2026 年 8 月 14 日完成屋顶光伏改造，用电量下降 22%。",
      "2026 年第三季度，三个中心的车队准时交付率为 96.7%。",
    ].join("\n"),
  },
];

export type PromptLang = "en" | "zh";
export type PromptShape = "question" | "summary" | "check" | "check-one" | "meeting-templates";

/** Outside-Folder Document used by `check-one` so Search all Documents finds support beyond the Note's Folder. */
export const CHECK_ONE_ARCHIVE_DOC: FixtureDocument = {
  filename: "Northwind-Archive-Annex.md",
  content: [
    "# Northwind Logistics — Archive Annex",
    "",
    "Northwind opened its Yokohama cold-storage depot on March 12, 2025 with 640 pallet bays.",
    "The Yokohama depot holds backup refrigeration units rated for 72 hours of grid outage.",
  ].join("\n"),
};

export interface LiveShapeCase {
  lang: PromptLang;
  shape: PromptShape;
  label: string;
  notePrompt: string;
  standalonePrompt: string;
}

export const LIVE_CASES: readonly LiveShapeCase[] = [
  {
    lang: "en",
    shape: "question",
    label: "1: Question + Citations",
    notePrompt:
      "What were Northwind's Q3 2026 revenue, operating margin, and total staff across its three hubs? Answer briefly with Citations.",
    standalonePrompt:
      "Using the two Northwind Markdown files in this folder, what were Northwind's Q3 2026 revenue, operating margin, and total staff across its three hubs? Answer briefly and cite the filenames.",
  },
  {
    lang: "en",
    shape: "summary",
    label: "2: 3-point summary -> Note",
    notePrompt:
      "Write a three-point summary of the two shared Northwind Documents directly into this Note, citing each figure.",
    standalonePrompt:
      "Using the two Northwind Markdown files in this folder, write a concise three-point summary citing each figure.",
  },
  {
    lang: "en",
    shape: "check",
    label: "3: Check Note",
    notePrompt:
      "Check every claim in this Note against the shared Documents using check_mind_yourself and report_check, then report the verdict counts.",
    standalonePrompt:
      "Check every claim in your three-point summary against the two Northwind Markdown files in this folder and report how many claims are supported, contradicted, or unsupported.",
  },
  {
    lang: "zh",
    shape: "question",
    label: "1: Question + Citations",
    notePrompt:
      "Northwind 2026 年第三季度的营收、营业利润率以及三个中心的总员工人数分别是多少？请简明回答并附带引用。",
    standalonePrompt:
      "根据当前文件夹里的两份 Northwind Markdown 文档，Northwind 2026 年第三季度的营收、营业利润率以及三个中心的总员工人数分别是多少？请简明回答并注明文件名。",
  },
  {
    lang: "zh",
    shape: "summary",
    label: "2: 3-point summary -> Note",
    notePrompt:
      "请把两份共享的 Northwind 文档整理成三点摘要直接写入这篇笔记，并为每项数据附带引用。",
    standalonePrompt:
      "根据当前文件夹里的两份 Northwind Markdown 文档，整理一段简明的三点摘要并为每项数据注明来源。",
  },
  {
    lang: "zh",
    shape: "check",
    label: "3: Check Note",
    notePrompt:
      "请使用 check_mind_yourself 和 report_check 对照共享文档核对这篇笔记里的每一条说法，然后汇报各项核对数量。",
    standalonePrompt:
      "对照当前文件夹里的两份 Northwind Markdown 文档，核对你刚才写的三点摘要里的每一条说法，并汇报支持、矛盾和未支持的条数。",
  },
];
