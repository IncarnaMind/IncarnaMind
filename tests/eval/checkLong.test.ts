import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import {
  type CheckLongReport,
  caughtByThird,
  type JudgedItem,
  missedErrors,
  renderCheckLongMarkdown,
  rightCalledWrong,
} from "../../eval/ownAiLive/checkLong";
import { buildLongReport, buildLongReportSources } from "../../eval/ownAiLive/checkLongReport";
import { readWireLines } from "../../eval/ownAiLive/checkOne";
import { readCheckUse, totalTokens, weighedUse } from "../../eval/ownAiLive/checkUse";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(__dirname, "../..");

// protects=both lengths of the long report hold errors in every third and rest on the same Documents, and a table's wrong cell is the same port's figure of another year (#4036); fails_when=a length plants no error in a third, or a wrong cell can be told without its table's year
it.each(["en", "zh"] as const)("plants errors from start to end of the %s report", (lang) => {
  for (const sentences of [100, 400]) {
    const { items } = buildLongReport(lang, sentences);
    expect(items).toHaveLength(sentences);
    const judged = items.map((item) => ({ ...item, says: item.expected }));
    for (const { planted, caught } of caughtByThird(judged)) {
      expect(planted).toBeGreaterThanOrEqual(9);
      expect(caught).toBe(planted);
    }
    expect(rightCalledWrong(judged)).toEqual([]);
  }
  const byYear = String(buildLongReportSources(lang).at(-1)?.content).split("\n## ");
  const { blocks } = buildLongReport(lang, 400);
  const tables = blocks.flatMap((block) => (block.kind === "table" ? [block] : []));
  expect(tables).toHaveLength(8);
  tables.forEach(({ rows }, at) => {
    const wrong = rows.filter(({ item }) => item.expected === "contradicted");
    expect(wrong).toHaveLength(1);
    const [port = "", calls = ""] = wrong[0]?.cells ?? [];
    const saysSo = byYear.slice(1).map((year) => {
      const line = year.split("\n").find((each) => each.includes(port));
      return Boolean(line?.includes(` ${calls} `));
    });
    expect(saysSo[at]).toBe(false);
    expect(saysSo.filter(Boolean)).toHaveLength(1);
  });
});

it("says which lengths it takes", () => {
  expect(() => buildLongReport("en", 120)).toThrow("multiples of 50 from 50 to 400");
});

const usage = (fresh: number, written: number, cached: number, output: number) => ({
  input_tokens: fresh,
  cache_creation_input_tokens: written,
  cache_read_input_tokens: cached,
  output_tokens: output,
});

// protects=a request is counted once with its whole output, in the session that sent it, and one whose output was never said is named as such (#4036); fails_when=each part of a reply counts as a request, or a part's output stands for the reply's
it("counts what each session's requests sent", () => {
  const use = readCheckUse([
    { kind: "proc.spawn", pid: 1, args: ["--version"] },
    { kind: "proc.spawn", pid: 2, args: ["-p", "--restricted"] },
    { kind: "proc.spawn", pid: 3, args: ["-p", "--restricted"] },
    { kind: "proc.spawn", pid: 4, args: ["-p", "--restricted"] },
    { kind: "claude.assistant", pid: 2, model: "m", messageId: "a", usage: usage(3, 900, 0, 1) },
    { kind: "claude.assistant", pid: 2, model: "m", messageId: "a", usage: usage(3, 900, 0, 2) },
    { kind: "claude.messageDelta", pid: 2, messageId: "a", usage: { output_tokens: 70 } },
    { kind: "claude.assistant", pid: 2, model: "m", messageId: "b", usage: usage(2, 100, 900, 1) },
    { kind: "claude.messageDelta", pid: 2, messageId: "b", usage: { output_tokens: 30 } },
    { kind: "claude.assistant", pid: 3, model: "m", messageId: "c", usage: usage(5, 0, 800, 4) },
    { kind: "claude.result", pid: 2, usage: usage(5, 1000, 900, 100) },
  ]);
  expect(use).toEqual({
    sessions: [
      { requests: 2, first: { fresh: 3, written: 900, cached: 0, output: 70 } },
      { requests: 1, first: { fresh: 5, written: 0, cached: 800, output: 4 } },
    ],
    idlePrograms: 1,
    requests: 3,
    tokens: { fresh: 10, written: 1000, cached: 1700, output: 104 },
    outputUnknown: 1,
    models: ["m"],
  });
  expect(totalTokens(use.tokens)).toBe(2814);
  expect(weighedUse(use.tokens)).toBe(1953);
});

// protects=the record of a run asks the program for each reply's output and keeps what the app didn't ask for from it (#4036); fails_when=the app gets events it never asked for, a line cut between two writes is lost, or the reply's output isn't recorded
it("records a reply's output without passing on what the app didn't ask for", async () => {
  const temp = await mkdtemp(join(tmpdir(), "im-tap-"));
  try {
    const program = join(temp, "program.mjs");
    const config = join(temp, "tap.json");
    const wireOut = join(temp, "wire.jsonl");
    const said = { type: "assistant", message: { id: "a", model: "m", usage: usage(3, 9, 0, 1) } };
    const events = [
      { type: "stream_event", event: { type: "message_start", message: { id: "a" } } },
      said,
      { type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 70 } } },
      { type: "system", args: "港口" },
    ];
    await writeFile(
      program,
      `const text = Buffer.from(${JSON.stringify(events.map((each) => `${JSON.stringify(each)}\n`).join(""))});
      process.stdout.write(text.subarray(0, text.length - 7));
      setTimeout(() => process.stdout.write(Buffer.concat([text.subarray(text.length - 7), Buffer.from(process.argv.slice(2).join(" "))])), 50);`,
    );
    await writeFile(
      config,
      JSON.stringify({
        program: "claude-code",
        command: process.execPath,
        prefixArgs: [program],
        wireOut,
        partialMessages: true,
      }),
    );
    const { stdout } = await execFileAsync(
      process.execPath,
      ["eval/ownAiLive/wireTap.mjs", "--tap-config", config, "--output-format", "stream-json"],
      { cwd: REPO_ROOT },
    );
    expect(stdout.split("\n")).toEqual([
      JSON.stringify(said),
      JSON.stringify(events[3]),
      "--output-format stream-json --include-partial-messages",
    ]);
    expect(readCheckUse(await readWireLines(wireOut)).tokens.output).toBe(70);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

// protects=check-long runs a Note's and a Word file's check from end to end and reads a mark for each of its sentences and rows, with the ones that went wrong named (#4036); fails_when=a kind of report isn't checked, a row's or sentence's mark isn't found, or a missed error isn't listed
it("checks the report as a Note and as a Word file", async () => {
  const temp = await mkdtemp(join(tmpdir(), "im-check-long-"));
  const out = join(temp, "report.md");
  try {
    await execFileAsync(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--import",
        "./eval/ownAiLive/tsLoader.mjs",
        "eval/ownAiLive/profile.ts",
        ..."--program claude-code --shapes check-long --sentences 50 --langs en --dry-run".split(
          " ",
        ),
        "--data-dir",
        temp,
        "--out",
        out,
      ],
      { cwd: REPO_ROOT, timeout: 100_000, maxBuffer: 10 * 1024 * 1024 },
    );
    const report = JSON.parse(await readFile(join(temp, "report.json"), "utf8")) as CheckLongReport;
    expect(report.runs.map((run) => [run.of, run.given, run.errors])).toEqual([
      ["note", 74, []],
      ["file", 55, []],
    ]);
    for (const run of report.runs) {
      expect(run.items.filter((each) => each.says === "unmarked")).toEqual([]);
      expect(run.firstMarkMs).not.toBeNull();
    }
    const missed: JudgedItem | undefined = report.runs[0]?.items.find(
      (each) => each.expected === "contradicted",
    );
    if (!missed) throw new Error("no planted error");
    missed.says = "supported";
    expect(missedErrors(report.runs[0]?.items ?? [])).toContain(missed);
    expect(renderCheckLongMarkdown(report)).toContain(`says supported): ${missed.text}`);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}, 120_000);
