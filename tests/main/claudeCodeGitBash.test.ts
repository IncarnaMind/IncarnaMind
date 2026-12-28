import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decideOwnAiPreflight } from "../../src/core/agents/ownAiPreflight";
import { runClaudeCodeTurn } from "../../src/main/claudeCode";
import { ClaudeCodeGitBashError, probeClaudeCodeStatus } from "../../src/main/claudeCodeGitBash";
import { keptBytes } from "../../src/main/keptBytes";
import { createOwnAi } from "../../src/main/ownAi";
import { createWarmClaudePool } from "../../src/main/warmClaudeSession";
import { GIT_FOR_WINDOWS_URL } from "../../src/shared/claudeCodeGitBash";
import { translate } from "../../src/shared/i18n";

async function writeFakeClaude(dir: string, body: { win: string; posix: string }): Promise<string> {
  if (process.platform === "win32") {
    const file = join(dir, "claude.cmd");
    await writeFile(file, body.win, "utf8");
    return file;
  }
  const file = join(dir, "claude");
  await writeFile(file, body.posix, "utf8");
  await chmod(file, 0o755);
  return file;
}

const GIT_BASH_LINE =
  "Error: Claude Code on Windows requires git-bash (https://git-scm.com/downloads/win). Set CLAUDE_CODE_GIT_BASH_PATH=C:\\Program Files\\Git\\bin\\bash.exe";

const ownCallbacks = (dir: string) => ({
  asked: () => {},
  withdrawn: () => {},
  places: () => ({ folders: [dir], home: dir }),
  initializeMs: 5_000,
  settleMs: 50,
});

describe("Claude Code missing Git for Windows in Note requests and preflight", () => {
  it("detects missing Git Bash on stderr and stdout in cold and warm Claude Code turns", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-claude-gitbash-turn-"));
    try {
      for (const stream of ["stderr", "stdout"] as const) {
        const sub = await mkdtemp(join(root, `${stream}-`));
        const command = await writeFakeClaude(sub, {
          win: `@echo off\r\necho ${GIT_BASH_LINE}${stream === "stderr" ? " 1>&2" : ""}\r\nexit /b 1\r\n`,
          posix: `#!/bin/sh\necho '${GIT_BASH_LINE}'${stream === "stderr" ? " >&2" : ""}\nexit 1\n`,
        });
        await expect(
          runClaudeCodeTurn({
            command,
            cwd: sub,
            scratch: sub,
            systemPrompt: "test",
            prompt: "hi",
            signal: new AbortController().signal,
            kept: keptBytes(1024 * 1024),
            own: ownCallbacks(sub),
          }),
        ).rejects.toThrow(ClaudeCodeGitBashError);

        const pool = createWarmClaudePool();
        try {
          await expect(
            pool.run({
              command,
              cwd: sub,
              conversationKey: `conv-${stream}`,
              leaseKey: `lease-${stream}`,
              serverLaunch: { command: "node", args: ["-e", ""], env: {} },
              serverName: "incarnamind",
              serverTools: "all",
              systemPrompt: "test",
              prompt: "hi",
              signal: new AbortController().signal,
              kept: keptBytes(1024 * 1024),
              own: ownCallbacks(sub),
            }),
          ).rejects.toThrow(ClaudeCodeGitBashError);
        } finally {
          await pool.close();
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("classifies preflight and createOwnAi runs failing with missing Git Bash as git-bash", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-claude-gitbash-ownai-"));
    try {
      // Version fails with git-bash -> status reports git-bash, not missing.
      const failVersion = await probeClaudeCodeStatus(
        "claude",
        async () => ({ kind: "exited", code: 1, out: GIT_BASH_LINE, stdout: "" }),
        "2.1.248",
        () => false,
      );
      expect(failVersion).toEqual({ status: { kind: "git-bash" } });

      // Version succeeds, auth status fails with git-bash -> status reports git-bash, not signed-out.
      const failAuth = await probeClaudeCodeStatus(
        "claude",
        async (_cmd, args) =>
          args[0] === "--version"
            ? { kind: "exited", code: 0, out: "2.1.350 (Claude Code)", stdout: "2.1.350" }
            : { kind: "exited", code: 1, out: "Git for Windows is required", stdout: "" },
        "2.1.248",
        () => false,
      );
      expect(failAuth).toEqual({ status: { kind: "git-bash" }, version: "2.1.350" });

      expect(
        decideOwnAiPreflight({
          installed: true,
          wasPreviouslyKnown: true,
          status: { kind: "git-bash" },
          mode: "ask",
          hasLink: true,
        }),
      ).toEqual({ kind: "problem", problem: "git-bash" });

      // Full createOwnAi run against a scripted claude binary exiting with git-bash.
      const command = await writeFakeClaude(root, {
        win: [
          "@echo off",
          'if "%~1"=="--version" (echo 2.1.350 & exit /b 0)',
          'if "%~1"=="auth" (echo ok & exit /b 0)',
          `echo ${GIT_BASH_LINE} 1>&2`,
          "exit /b 1",
        ].join("\r\n"),
        posix: [
          "#!/bin/sh",
          'if [ "$1" = "--version" ]; then echo "2.1.350"; exit 0; fi',
          'if [ "$1" = "auth" ]; then echo "ok"; exit 0; fi',
          `echo '${GIT_BASH_LINE}' >&2`,
          "exit 1",
        ].join("\n"),
      });
      const runner = createOwnAi({ command });
      const end = await runner.run({
        client: "claude-code",
        instructions: "test",
        prompt: "hi",
        server: { command: "node", args: ["-e", ""], env: {} },
        tools: "all",
        signal: new AbortController().signal,
      });
      expect(end).toEqual({ kind: "failed", reason: "git-bash" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("still detects missing Git Bash after more than 4 KB of earlier stderr diagnostics", async () => {
    const root = await mkdtemp(join(tmpdir(), "im-claude-gitbash-long-"));
    try {
      const filler = "x".repeat(5000);
      const command = await writeFakeClaude(root, {
        win: `@echo off\r\nnode -e "process.stderr.write('${filler}\\n'); setTimeout(() => { process.stderr.write('${GIT_BASH_LINE}\\n'); process.exit(1); }, 10)"\r\n`,
        posix: `#!/bin/sh\nnode -e "process.stderr.write('${filler}\\n'); setTimeout(() => { process.stderr.write('${GIT_BASH_LINE}\\n'); process.exit(1); }, 10)"\n`,
      });
      await expect(
        runClaudeCodeTurn({
          command,
          cwd: root,
          scratch: root,
          systemPrompt: "test",
          prompt: "hi",
          signal: new AbortController().signal,
          kept: keptBytes(1024 * 1024),
          own: ownCallbacks(root),
        }),
      ).rejects.toThrow(ClaudeCodeGitBashError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses the exact English and Simplified Chinese wording and Git for Windows URL", () => {
    expect(GIT_FOR_WINDOWS_URL).toBe("https://git-scm.com/downloads/win");
    for (const key of [
      "agents.install.failed.gitBash",
      "noteAsk.problem.git-bash",
      "agents.ownCheck.problem.git-bash",
    ] as const) {
      expect(translate("en", key)).toBe(
        "Claude Code needs Git for Windows. Install it, then try again.",
      );
      expect(translate("zh-CN", key)).toBe(
        "Claude Code 需要先安装 Git for Windows。安装后再试一次。",
      );
    }
  });
});
