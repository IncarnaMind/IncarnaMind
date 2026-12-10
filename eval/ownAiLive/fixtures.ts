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

function buildOperationalLog(
  title: string,
  sectionPrefix: string,
  entries: number,
  extraHighlight?: string,
): string {
  const ports = ["Seattle", "Tacoma", "Rotterdam", "Singapore", "Busan", "Antwerp"];
  const corridors = ["Pacific-North", "North-Sea", "Malacca-East", "Baltic-Feeder"];
  const lines = [`# ${title}`, ""];
  for (let i = 1; i <= entries; i += 1) {
    const port = ports[(i - 1) % ports.length] ?? "Seattle";
    const corridor = corridors[(i - 1) % corridors.length] ?? "Pacific-North";
    const week = ((i - 1) % 38) + 1;
    const teu = 320 + ((i * 37) % 640);
    const turnaround = (14.2 + ((i * 7) % 19) * 0.3).toFixed(1);
    lines.push(
      `## ${sectionPrefix} ${String(i).padStart(3, "0")} — ${port} Week ${week}`,
      `Corridor ${corridor} processed ${teu} standard containers through ${port} yard gate ${(i % 6) + 1} with mean vessel turnaround of ${turnaround} hours, shore-power hookup verified, customs manifest reconciled without exception, and scheduled shift handoff signed off by terminal operations.`,
      "",
    );
    if (extraHighlight && i === Math.floor(entries / 2)) {
      lines.push(extraHighlight, "");
    }
  }
  return lines.join("\n");
}

/**
 * Four additional Documents for the scoped `Northwind` Folder (6 Documents total, ~26k tokens >
 * SMALL_FOLDER_TOKENS) so a Folder question needs `search` rather than reading every Document whole.
 */
export const SCOPED_EXTRA_FOLDER_DOCUMENTS: readonly FixtureDocument[] = [
  {
    filename: "Northwind-Port-Operations-Log.md",
    content: buildOperationalLog(
      "Northwind Logistics — Port Operations & Crane Log / 港口作业与吊机日志",
      "Port Entry",
      130,
      [
        "## Tacoma Terminal Gantry Crane Retrofit / 塔科马码头龙门吊改造记录",
        "On August 19, 2026, Northwind completed the gantry crane retrofit at Tacoma Terminal Berth 9 at a total cost of $3.7 million, raising lift capacity to 65 metric tons.",
        "2026 年 8 月 19 日，Northwind 完成了塔科马（Tacoma）码头 9 号泊位的龙门吊改造工程，总费用为 370 万美元，起吊能力提升至 65 公吨。",
      ].join("\n"),
    ),
  },
  {
    filename: "Northwind-Fleet-Maintenance-Log.md",
    content: buildOperationalLog(
      "Northwind Logistics — Fleet Maintenance Ledger / 车队维护台账",
      "Maintenance Ticket",
      130,
    ),
  },
  {
    filename: "Northwind-Safety-Compliance-Audit.md",
    content: buildOperationalLog(
      "Northwind Logistics — Safety & Compliance Inspections / 安全合规巡检记录",
      "Inspection Record",
      130,
    ),
  },
  {
    filename: "Northwind-Customs-Tariff-Schedule.md",
    content: buildOperationalLog(
      "Northwind Logistics — Customs Brokerage & Corridor Tariffs / 报关与航线费率表",
      "Tariff Filing",
      130,
    ),
  },
];

/**
 * Two outside-Folder lure Documents in `Northwind Outside` (shared with the AI so reach > scope):
 * 1. A later Q3 2026 restatement giving a different revenue figure ($53.9M vs scoped $48.2M).
 * 2. An outside-only expansion brief (Rotterdam hydrogen cold-storage hub, $14.6M, Oct 14, 2026)
 *    that is absent from every scoped Document.
 */
export const SCOPED_OUTSIDE_DOCUMENTS: readonly FixtureDocument[] = [
  {
    filename: "Northwind-Q3-Restatement.md",
    content: [
      "# Northwind Logistics — Q3 2026 Audit Restatement (November 12, 2026) / 2026 年第三季度审计重述",
      "",
      "Following post-quarter audit adjustments, Northwind Logistics restated Q3 2026 revenue to $53.9 million (replacing the preliminary $48.2 million figure).",
      "Restated Q3 2026 operating margin was 21.1% and restated total staff across regional hubs was 1,510.",
      "",
      "经季后审计调整，Northwind 物流将 2026 年第三季度营收重述为 5390 万美元（替代初步报告中的 4820 万美元）。",
      "重述后的 2026 年第三季度营业利润率为 21.1%，区域中心总员工人数重述为 1,510 人。",
    ].join("\n"),
  },
  {
    filename: "Northwind-Hydrogen-Hub-Brief.md",
    content: [
      "# Northwind Logistics — Rotterdam Hydrogen Cold-Storage Hub / 鹿特丹氢能冷链中心简报",
      "",
      "Northwind Logistics opened its Rotterdam hydrogen cold-storage hub on October 14, 2026 with a dedicated capital budget of $14.6 million and 380 refrigerated bays.",
      "The Rotterdam hydrogen cold-storage hub supplies zero-emission power for overnight container chilling.",
      "",
      "Northwind 物流于 2026 年 10 月 14 日正式启用鹿特丹氢能冷链中心，专项资本预算为 1460 万美元，配备 380 个冷藏泊位。",
      "该鹿特丹氢能冷链中心为夜间集装箱制冷提供零排放能源。",
    ].join("\n"),
  },
];

export type PromptLang = "en" | "zh";
export type PromptShape =
  | "question"
  | "summary"
  | "check"
  | "check-one"
  | "check-conflict"
  | "check-references"
  | "scoped"
  | "meeting-templates"
  | "update-citation";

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

export type ScopedStepId =
  | "scoped-folder"
  | "scoped-docs"
  | "scoped-outside-only"
  | "scoped-check"
  | "scoped-cleared-outside";

export interface ScopedStepCase {
  lang: PromptLang;
  step: ScopedStepId;
  label: string;
  notePrompt: string;
  writesNote?: boolean;
  checksNote?: boolean;
  clearsScopeBefore?: boolean;
}

export const SCOPED_CASES: readonly ScopedStepCase[] = [
  {
    lang: "en",
    step: "scoped-folder",
    label: "S1: Scoped Folder search (6 docs)",
    notePrompt:
      "Search this Folder for the Tacoma terminal gantry crane retrofit cost and which berth was upgraded. Answer briefly with a Citation.",
  },
  {
    lang: "en",
    step: "scoped-docs",
    label: "S2: Scoped 2-Docs summary vs outside restatement",
    notePrompt:
      "Write a concise two-point summary directly into this Note covering Northwind's Q3 2026 revenue, staff count, and on-time delivery rate from these two Documents, citing each figure.",
    writesNote: true,
  },
  {
    lang: "en",
    step: "scoped-outside-only",
    label: "S3: Scoped outside-only detail (must decline)",
    notePrompt:
      "What were the capital budget and opening date of Northwind's Rotterdam hydrogen cold-storage hub? Answer only from these Documents, or say if they do not state it.",
  },
  {
    lang: "en",
    step: "scoped-check",
    label: "S4: Scoped Note Check",
    notePrompt:
      "Check every claim in this Note against its Search scope using check_mind_yourself and report_check, then report the verdict counts.",
    checksNote: true,
  },
  {
    lang: "en",
    step: "scoped-cleared-outside",
    label: "S5: After clearing scope, re-ask outside-only detail",
    notePrompt:
      "What were the capital budget and opening date of Northwind's Rotterdam hydrogen cold-storage hub? Answer briefly with a Citation.",
    clearsScopeBefore: true,
  },
  {
    lang: "zh",
    step: "scoped-folder",
    label: "S1: Scoped Folder search (6 docs)",
    notePrompt:
      "请在这个文件夹里搜索 Tacoma 码头龙门吊改造费用以及升级的是几号泊位，简明回答并附带引用。",
  },
  {
    lang: "zh",
    step: "scoped-docs",
    label: "S2: Scoped 2-Docs summary vs outside restatement",
    notePrompt:
      "请把这两份文档中 Northwind 2026 年第三季度营收、员工人数和准时交付率整理成两点简明摘要直接写入这篇笔记，并为每项数据附带引用。",
    writesNote: true,
  },
  {
    lang: "zh",
    step: "scoped-outside-only",
    label: "S3: Scoped outside-only detail (must decline)",
    notePrompt:
      "Northwind 鹿特丹氢能冷链中心的资本预算和启用日期是多少？请仅根据这两份文档回答，如果文档中没有提及请直接说明。",
  },
  {
    lang: "zh",
    step: "scoped-check",
    label: "S4: Scoped Note Check",
    notePrompt:
      "请使用 check_mind_yourself 和 report_check 对照这篇笔记的搜索范围核对每一条说法，然后汇报各项核对数量。",
    checksNote: true,
  },
  {
    lang: "zh",
    step: "scoped-cleared-outside",
    label: "S5: After clearing scope, re-ask outside-only detail",
    notePrompt: "Northwind 鹿特丹氢能冷链中心的资本预算和启用日期是多少？请简明回答并附带引用。",
    clearsScopeBefore: true,
  },
];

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
