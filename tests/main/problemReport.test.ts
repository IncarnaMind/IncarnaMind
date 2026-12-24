import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { createScrubber } from "../../src/main/crashScrubber";
import { createFileLogger, createLogFile, LOG_FILE } from "../../src/main/log";
import { LEFT_OUT, ownWords, problemReport, type ReportFacts } from "../../src/main/problemReport";
import { formatFullDateTime } from "../../src/shared/dates";

const HOME = "/Users/alice";
const scrubber = createScrubber({
  homeDir: HOME,
  dataDir: `${HOME}/Library/Application Support/IncarnaMind`,
});
/** The code whose words the report may keep: here, the files that say what these tests log. */
const own = ownWords(
  [
    "src/main/ownAi.ts",
    "src/main/claudeRunFailure.ts",
    "src/main/startupError.ts",
    "src/core/activityLog.ts",
    "src/core/agents/ownRun.ts",
    "src/core/agents/requestTrace.ts",
    "src/core/agents/clientDefinitions.ts",
  ].map((path) => readFileSync(path, "utf8")),
);
const FACTS: ReportFacts = {
  version: "0.9.0",
  system: "win32",
  systemVersion: "10.0.26100",
  arch: "x64",
  locale: "zh-CN",
  memoryMb: 16_384,
  freeDiskMb: 52_326,
  desktopInOneDrive: true,
  programs: [],
};
const NOW = new Date(2026, 11, 24, 10, 17);
const report = (log: string | null, more: Partial<Parameters<typeof problemReport>[0]> = {}) =>
  problemReport({
    facts: FACTS,
    log,
    own,
    scrubber,
    language: "en",
    now: NOW,
    ...more,
  });
/** The report's lines from the log, after its head. */
const steps = (text: string) => text.split("\n\n").slice(3).join("\n\n");

/** What a person's log must never give away, each in the shapes an error or a careless line has it. */
const PRIVATE: Readonly<Record<string, string>> = {
  "a path": "/Users/alice/Deals/Acme offer.docx",
  "a Chinese path": "/Users/alice/并购/星河医疗 报价.docx",
  "a Windows path": "C:\\Users\\张伟\\OneDrive - 星河科技\\桌面\\尽调报告.docx",
  "a UNC path": "\\\\fileserver\\法务部\\Northwind contract.pdf",
  "a file name alone": "Northwind contract final.pdf",
  "a Chinese file name alone": "尽调报告（终稿）.docx",
  "a sentence": "We will buy Northwind in March for 4.2 million",
  "a Chinese sentence": "我们将在三月以四百二十万元收购星河医疗",
  "a sentence like the app's own": "The room left on the ship is for Northwind only",
  "quoted text": 'Unexpected token "Northwind" in “星河医疗”',
  "an e-mail address": "zhang.wei@xinghe.example",
  "a link": "https://drive.example/d/Northwind-offer?key=abc",
  "a key": "sk-proj-4f9b2c7e1d8a6053b2e9f4c1a7d0e3b5",
  "a short password": "password=hunter2",
  "a person's name": "Zhang Wei",
  "a Chinese name": "张伟",
  "an ENOENT": "ENOENT: no such file or directory, open '/Users/alice/Deals/Acme offer.docx'",
};
const TELLTALE =
  /alice|Acme|offer|Deals|Northwind|contract|fileserver|million|March|ship|xinghe|zhang|Wei|drive\.example|4f9b2c7e|hunter2|[张伟星河医疗并购报价桌面尽调终稿法务收我们三月四百]/iu;

describe("a problem report", () => {
  // protects=a tester attaches a file that says it never holds their text or file names (ADR-0014); fails_when=a path, a file name, a sentence, an address, a key or a name that got into the log comes out in the report
  test.each(Object.entries(PRIVATE))(
    "never holds %s, wherever the log has it",
    async (_kind, it) => {
      const folder = await mkdtemp(join(tmpdir(), "incarnamind-report-"));
      onTestFinished(() => rm(folder, { recursive: true, force: true }));
      const logger = createFileLogger({ file: createLogFile({ directory: folder }), scrubber });
      logger.warn("document.failed", { reason: it });
      logger.exception("app.startFailed", new Error(it, { cause: new Error(it) }));
      logger.exception("app.startFailed", Object.assign(new Error("fetch failed"), { name: it }));
      logger.console("error", [`Could not open ${it}:`, new TypeError(`${it} is not a function`)]);
      logger.console("warn", [it, it]);
      const at = "2026-12-24T09:30:00.000Z";
      // As the log might be from a version, or a line, that cleaned nothing.
      const raw = [
        `${at} ERROR document.failed reason=${it}`,
        `${at} ERROR document.failed reason=${JSON.stringify(it)} error=${JSON.stringify(`Error: ${it}`)}`,
        `${at} INFO  ${it} name=${it}`,
        `    at ${it} (${it}:1:2)`,
        `    ${it}`,
        it,
        `${at} WARN  ownAi.program program=${JSON.stringify(it)} state=${it} version=${it}`,
      ].join("\n");
      const log = `${await readFile(join(folder, LOG_FILE), "utf8")}${raw}\n`;
      const text = report(log);
      expect(text).toContain("document.failed");
      expect(text).not.toMatch(TELLTALE);
    },
  );

  // protects=the report still says what went wrong and where; fails_when=codes, counts, ids, the app's own words or its frames are left out with the rest
  test("keeps the app's own steps, words, codes and places", () => {
    const id = "3f0c6f2e-2f0a-4b5e-9d57-0a4a1b2c3d4e";
    const line = (step: string) => `2026-12-24T09:30:00.000Z ${step}`;
    const request = line(
      `INFO  request.end requestId=${id} program=claude-code outcome=failed totalMs=1200 firstTextMs=null`,
    );
    const tool = line(
      `INFO  request.tool requestId=${id} program=claude-code step=1 durationMs=15 outcome=ok`,
    );
    const words = "Could not look for OpenCode runs' folders left behind:";
    const refused = line(
      'WARN  console.warn message="A request of the User\'s own Claude Code failed: status 529, code none"',
    );
    const frames =
      "    at sweep (app:///out/main/index.js:12:34)\n    at node:internal/timers:95:5";
    const held = line('ERROR console.error error="Error [ERR_SQLITE_ERROR]: database is locked"');
    const theirs = (what: string) =>
      line(
        `ERROR console.error message="${words}" error="Error [EACCES]: ${what} (cause: ENOTFOUND)"`,
      );
    const log = [
      request,
      tool,
      theirs("their own words"),
      frames,
      "    at theirs ([path]",
      refused,
      held,
    ];
    expect(steps(report(log.join("\n")))).toBe(
      `${[request, tool, theirs(LEFT_OUT), frames, refused, held].join("\n")}\n`,
    );
  });

  test("says which version, computer and AI programs, in the User's language", () => {
    const seen =
      "2026-12-24T09:30:00.000Z INFO  ownAi.program program=claude-code state=signed-out version=2.1.4";
    expect(report(seen, { language: "zh-CN" }).split("\n\n")[1]).toBe(
      [
        `保存时间：${formatFullDateTime(NOW, "zh-CN")}`,
        "IncarnaMind：0.9.0",
        "系统：Windows 10.0.26100 (x64)，语言 zh-CN",
        "电脑：内存 16.0 GB，存放笔记的磁盘还剩 51.1 GB",
        "桌面位于 OneDrive 中。",
        "AI 程序：Claude Code 2.1.4，尚未登录",
      ].join("\n"),
    );
    // What this run found last stands over what the log says.
    const facts = {
      ...FACTS,
      programs: [{ program: "claude-code", state: "ready", version: "2.1.5" }],
    };
    expect(report(seen, { facts })).toContain("AI program: Claude Code 2.1.5, ready");
    const gone = {
      ...FACTS,
      programs: ["claude-code", "codex"].map((program) => ({
        program,
        state: "missing",
        version: null,
      })),
    };
    expect(report(seen, { facts: gone })).toContain(
      "AI programs not installed: Claude Code, ChatGPT",
    );
    expect(report(seen, { facts: gone })).not.toContain("Claude Code 2.1.4");
    // A program that answers with something else than a version.
    const odd = {
      ...FACTS,
      programs: [{ program: "claude-code", state: "ready", version: "/Users/alice/bin/claude" }],
    };
    expect(report(null, { facts: odd })).toContain("AI program: Claude Code, ready");
  });

  test("holds the last day of the log, at most 1 MB of it, the newest kept", () => {
    const line = (day: number, second: number) =>
      `2026-12-${day}T09:${String(Math.floor(second / 60) % 60).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}.000Z INFO  request.end totalMs=${second}`;
    const long = report([line(22, 1), line(23, 5), line(24, 3)].join("\n"));
    expect(steps(long)).not.toContain("totalMs=1");
    expect(steps(long)).toContain("totalMs=5");
    const many = report(Array.from({ length: 30_000 }, (_, at) => line(24, at)).join("\n"));
    expect(Buffer.byteLength(steps(many))).toBeLessThanOrEqual(1024 * 1024);
    expect(many).toContain("totalMs=29999");
  });

  test("still says the rest when the log can't be read", () => {
    const text = report(null);
    expect(text).toContain("IncarnaMind: 0.9.0");
    expect(text).toContain("AI programs: none looked for yet");
    expect(text).toContain("The log couldn’t be read");
  });
});
