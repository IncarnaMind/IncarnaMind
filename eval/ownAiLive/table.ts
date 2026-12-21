import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LiveProgramId, PromptLang, PromptShape } from "./fixtures";

export interface CheckCounts {
  supported: number;
  contradicted: number;
  unsupported: number;
  notFound: number;
  needLook: number;
  notChecked: number;
  unreported: number;
  total: number;
}

export interface AskRecord {
  title: string;
  answer: string;
}

export interface RunRow {
  mode: "note" | "standalone";
  lang: PromptLang;
  shape: PromptShape;
  label: string;
  firstWordsSec: number | null;
  totalSec: number;
  requests: string;
  noteSummary: "yes" | "no" | "—";
  checkCounts: CheckCounts | null;
  asks: AskRecord[];
  errors: string[];
  replyPreview: string;
}

export interface LiveReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  asksOut: string;
  rawAskFrameCount: number;
  rows: RunRow[];
}

const fmtSec = (value: number | null): string => (value === null ? "—" : value.toFixed(2));

export function formatCheckCounts(counts: CheckCounts | null): string {
  if (!counts) return "—";
  return [
    `sup:${counts.supported}`,
    `con:${counts.contradicted}`,
    `unsup:${counts.unsupported}`,
    `needLook:${counts.needLook}`,
    `notChecked:${counts.notChecked}`,
    `unreported:${counts.unreported}`,
  ].join(" ");
}

function formatAsks(asks: readonly AskRecord[]): string {
  if (asks.length === 0) return "0";
  const summary = asks.map((a) => `${a.title || "ask"}=${a.answer}`).join("; ");
  return `${asks.length} (${summary})`;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

export function renderSummaryTable(report: LiveReport): string {
  const header = [
    "| Mode | Lang | Shape | First words (s) | Total (s) | Requests | Note summary | Check counts | Asks (answered) | Errors |",
    "|---|---|---|---:|---:|---|---|---|---|---|",
  ];
  const body = report.rows.map((row) =>
    [
      row.mode === "note" ? "Note" : "Standalone",
      row.lang.toUpperCase(),
      row.label,
      fmtSec(row.firstWordsSec),
      fmtSec(row.totalSec),
      escapeCell(row.requests || "—"),
      row.noteSummary,
      escapeCell(formatCheckCounts(row.checkCounts)),
      escapeCell(formatAsks(row.asks)),
      escapeCell(row.errors.length > 0 ? row.errors.join("; ") : "none"),
    ]
      .map((cell) => ` ${cell} `)
      .join("|")
      .replace(/^/, "|")
      .replace(/$/, "|"),
  );
  const meta = [
    `# ${report.title} (${report.program}) — live verification`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (`--dry-run` scripted fake)" : ""}`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    `- Raw ask wire frames: ${report.rawAskFrameCount} (\`${report.asksOut}\`)`,
    "",
  ];
  return [...meta, ...header, ...body, ""].join("\n");
}

export async function countRawAskFrames(asksOut: string): Promise<number> {
  try {
    const content = await readFile(asksOut, "utf8");
    return content
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .filter((line) => {
        try {
          const parsed = JSON.parse(line) as { method?: unknown };
          return parsed.method === "session/request_permission";
        } catch {
          return false;
        }
      }).length;
  } catch {
    return 0;
  }
}

export async function writeReportFiles(outDir: string, report: LiveReport): Promise<string> {
  await mkdir(outDir, { recursive: true });
  await mkdir(dirname(report.asksOut), { recursive: true });
  const markdown = renderSummaryTable(report);
  await writeFile(join(outDir, "report.md"), markdown, "utf8");
  await writeFile(join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return markdown;
}
