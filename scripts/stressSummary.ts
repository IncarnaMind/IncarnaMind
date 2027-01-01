/**
 * Parses Playwright stress suite counts from a run log and renders the Markdown job summary table
 * for `.github/workflows/stress.yml` (#4262).
 */
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ANSI = /\u001b\[[0-9;]*m/g;

export interface SuiteCounts {
  passed: number;
  failed: number;
  skipped: number;
  duration: string;
}

export interface SuiteRow {
  id: string;
  name: string;
  result: string;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  duration: string;
}

/**
 * Extracts passed, failed, skipped counts and closing duration from a Playwright `--reporter=list`
 * log. Reads only the closing summary lines so earlier mentions in test titles are never counted.
 */
export function parsePlaywrightCounts(log: string): SuiteCounts {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let duration = "";
  const lines = log.replaceAll("\r\n", "\n").split("\n");
  for (const raw of lines) {
    const line = raw.replace(ANSI, "").trim();
    const match = /^(\d+) (passed|failed|skipped|flaky|interrupted)(?: \(([^)]+)\))?$/.exec(line);
    if (!match) continue;
    const count = Number(match[1]);
    const kind = match[2];
    if (kind === "passed" || kind === "flaky") passed = count;
    else if (kind === "failed" || kind === "interrupted") failed = count;
    else if (kind === "skipped") skipped = count;
    if (match[3]) duration = match[3];
  }
  return { passed, failed, skipped, duration };
}

export const STRESS_SUITES: readonly { id: string; name: string }[] = [
  { id: "stress-window", name: "stress:window" },
  { id: "stress-note", name: "stress:note" },
  { id: "stress-check", name: "stress:check" },
  { id: "stress-check-export", name: "stress:check:export" },
  { id: "stress-check-motion", name: "stress:check:motion" },
  { id: "stress-library", name: "stress:library" },
  { id: "stress-meetings", name: "stress:meetings" },
  { id: "stress-meetings-duration", name: "stress:meetings:duration" },
  { id: "stress-long-day", name: "stress:long-day" },
];

export type StressNeeds = Record<
  string,
  {
    result: string;
    outputs?: { passed?: string; failed?: string; skipped?: string; duration?: string };
  }
>;

export function rowsFromNeeds(needs: StressNeeds): SuiteRow[] {
  const rows: SuiteRow[] = [];
  const count = (value: string | undefined) =>
    value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
  for (const suite of STRESS_SUITES) {
    const need = needs[suite.id];
    if (!need || need.result === "skipped") continue;
    rows.push({
      id: suite.id,
      name: suite.name,
      result: need.result,
      passed: count(need.outputs?.passed),
      failed: count(need.outputs?.failed),
      skipped: count(need.outputs?.skipped),
      duration: need.outputs?.duration ?? "",
    });
  }
  return rows;
}

export function renderStressSummary(rows: readonly SuiteRow[]): string {
  const lines = [
    "## Stress suites",
    "",
    "| Suite | Outcome | Passed | Failed | Skipped | Duration |",
    "|---|---|---:|---:|---:|---|",
  ];
  let totalPassed: number | null = 0;
  let totalFailed: number | null = 0;
  let totalSkipped: number | null = 0;
  const add = (total: number | null, value: number | null) =>
    total === null || value === null ? null : total + value;
  const show = (value: number | null) => value ?? "—";
  for (const row of rows) {
    totalPassed = add(totalPassed, row.passed);
    totalFailed = add(totalFailed, row.failed);
    totalSkipped = add(totalSkipped, row.skipped);
    lines.push(
      `| \`${row.name}\` | ${row.result} | ${show(row.passed)} | ${show(row.failed)} | ${show(row.skipped)} | ${row.duration || "—"} |`,
    );
  }
  if (rows.length > 0) {
    lines.push(
      `| **Total** | — | **${show(totalPassed)}** | **${show(totalFailed)}** | **${show(totalSkipped)}** | — |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function main(args: readonly string[], env: Record<string, string | undefined>): void {
  const mode = args[0];
  if (mode === "--parse") {
    const file = args[1];
    if (!file) throw new Error("Usage: stressSummary.ts --parse <log-file>");
    const counts = parsePlaywrightCounts(readFileSync(file, "utf8"));
    const out = [
      `passed=${counts.passed}`,
      `failed=${counts.failed}`,
      `skipped=${counts.skipped}`,
      `duration=${counts.duration}`,
    ].join("\n");
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${out}\n`);
    else console.log(out);
    return;
  }
  if (mode === "--summary") {
    const needs = JSON.parse(env.NEEDS || "{}") as StressNeeds;
    const markdown = renderStressSummary(rowsFromNeeds(needs));
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, markdown);
    else console.log(markdown);
    return;
  }
  throw new Error("Usage: stressSummary.ts --parse <log-file> | --summary");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env);
}
