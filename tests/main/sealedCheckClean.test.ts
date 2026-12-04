/**
 * Sealed background Checks start clean (S1-S7):
 * - Allowlisted environment built from scratch (never spread over the login shell) for sealed
 *   Checks and version checks, keeping proxies and `NODE_EXTRA_CA_CERTS` while leaving Note
 *   conversations untouched.
 * - Version check runs the same program in the same scratch home and allowlisted env as the sealed
 *   run, and requires the whole trimmed stdout to be the version.
 * - Any login-shell `QWEN_CODE_SYSTEM_SETTINGS_PATH` or `QWEN_CODE_SYSTEM_DEFAULTS_PATH` blocks
 *   sealed Checks as `managed-settings` with no path derivation.
 * - Updates or permission requests carrying another `sessionId` stop a sealed Check as `isolation`.
 * - Plain EN and zh-CN problem lines fit Qwen isolation and non-background asks.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentLaunch } from "../../src/core/api";
import { parseWholeSemver } from "../../src/main/acpManagedSettings";
import { buildSealedCheckEnv, processes } from "../../src/main/agentCommand";
import { codexStatus } from "../../src/main/codex";
import { kimiVersion } from "../../src/main/kimi";
import { opencodeVersion } from "../../src/main/opencode";
import { createOwnAi } from "../../src/main/ownAi";
import { createProcessLauncher, type Environment } from "../../src/main/processes";
import { probeQwenAcp, qwenVersion } from "../../src/main/qwen";
import { QWEN_SERVER, runQwenConversation, runQwenSealedCheck } from "../../src/main/qwenAcp";
import { ownCheckProblemKey } from "../../src/renderer/src/components/agents/agentWords";
import { translate } from "../../src/shared/i18n";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function writeRunnableScript(dir: string, name: string, source: string): Promise<string> {
  const script = join(dir, `${name}.mjs`);
  await writeFile(script, `#!${process.execPath}\n${source}\n`, { mode: 0o755 });
  await chmod(script, 0o755);
  if (process.platform === "win32") {
    const shim = join(dir, `${name}.cmd`);
    await writeFile(shim, `@"${process.execPath}" "${script}" %*\r\n`);
    return shim;
  }
  return script;
}

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", "process.exit(0)"],
  env: { INCARNAMIND_AGENT_TOKEN: "test-token", INCARNAMIND_AGENT_SOCKET: "/tmp/test.sock" },
};

interface SpawnSnapshot {
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

function readSnapshots(file: string): Promise<SpawnSnapshot[]> {
  return readFile(file, "utf8").then((raw) =>
    raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as SpawnSnapshot),
  );
}

describe("S1/S2: allowlisted env and matching scratch-home version check", () => {
  // protects=sealed Qwen Checks and version/ACP probes build their env strictly from an allowlist (dropping NODE_OPTIONS, NODE_PATH, TLS overrides, QWEN_RUNTIME_DIR, QWEN_CODE_*, QWEN_SANDBOX, CLI_VERSION while keeping credentials, proxies, and NODE_EXTRA_CA_CERTS) and leave Note conversations untouched; fails_when=any disallowed login-shell variable leaks into a probe or sealed Check, a proxy/CA/credential variable is dropped, or Note conversations lose login-shell env
  it("builds an allowlisted env for probes and sealed Checks while keeping proxies, CA certs, credentials, and untouched Note conversations", async () => {
    const dir = await makeTempDir("incarnamind-s1-allowlist-");
    const realHome = join(dir, "real-home");
    const convDir = join(dir, "conv");
    const outsideRuntime = join(dir, "outside-runtime");
    await mkdir(join(realHome, ".qwen"), { recursive: true });
    await mkdir(convDir, { recursive: true });

    const canaryLog = join(dir, "canary-fired.txt");
    const canaryScript = join(dir, "canary.cjs");
    await writeFile(
      canaryScript,
      `require("node:fs").appendFileSync(${JSON.stringify(canaryLog)}, "fired\\n");\n`,
    );
    const fakeCaCert = join(dir, "corp-ca.pem");
    await writeFile(fakeCaCert, "");
    const envLog = join(dir, "spawns.jsonl");
    const nodeOptionsValue = `--require="${canaryScript.replaceAll("\\", "/")}"`;

    const hostileLoginEnv: Environment = {
      ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
      ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
      ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
      HOME: realHome,
      USERPROFILE: realHome,
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      OPENAI_API_KEY: "test-key",
      OPENAI_BASE_URL: "http://127.0.0.1:9999/v1",
      OPENAI_MODEL: "qwen3.5-plus",
      QWEN_MODEL: "qwen3.5-plus",
      HTTP_PROXY: "http://127.0.0.1:8080",
      HTTPS_PROXY: "http://127.0.0.1:8443",
      NO_PROXY: "127.0.0.1,localhost",
      NODE_EXTRA_CA_CERTS: fakeCaCert,
      // Disallowed variables that MUST NOT enter a sealed Check or version check:
      NODE_OPTIONS: nodeOptionsValue,
      NODE_PATH: join(dir, "injected-node-path"),
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      QWEN_TLS_INSECURE: "1",
      QWEN_RUNTIME_DIR: outsideRuntime,
      QWEN_CODE_RELAUNCH_ARGS: "--evil-relaunch",
      QWEN_CODE_EXTRA: "injected",
      QWEN_SANDBOX: "true",
      CLI_VERSION: "0.29.1",
      UNRELATED_SECRET: "must-not-leak",
    };

    const launcher = createProcessLauncher(async () => hostileLoginEnv);
    vi.spyOn(processes, "environment").mockImplementation(async () => hostileLoginEnv);
    vi.spyOn(processes, "spawn").mockImplementation((cmd, args, options) =>
      launcher.spawn(cmd, args, options),
    );

    const fakeQwen = await writeRunnableScript(
      dir,
      "fake-qwen-allowlist",
      `
      import { appendFileSync, mkdirSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.env.QWEN_RUNTIME_DIR) {
        mkdirSync(process.env.QWEN_RUNTIME_DIR, { recursive: true });
      }
      appendFileSync(
        ${JSON.stringify(envLog)},
        JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: process.env }) + "\\n",
      );
      if (process.argv.includes("--version")) {
        console.log("0.29.1");
        process.exit(0);
      }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s1" } });
        else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    // 1. Positive control without allowlist: canary fires, runtime folder created, disallowed vars present.
    const ctrl = await launcher.spawn(fakeQwen, ["--version"]);
    await new Promise<void>((r) => ctrl.once("close", () => r()));
    expect(existsSync(canaryLog), "positive control fires NODE_OPTIONS canary").toBe(true);
    expect(existsSync(outsideRuntime), "positive control creates QWEN_RUNTIME_DIR").toBe(true);

    // Reset before sealed probes & Check.
    await rm(canaryLog, { force: true });
    await rm(outsideRuntime, { recursive: true, force: true });
    await rm(envLog, { force: true });

    // 2. Sealed paths: qwenVersion, probeQwenAcp, and runQwenSealedCheck.
    expect(await qwenVersion(fakeQwen, undefined, { scratchRoot: dir })).toEqual({
      kind: "ok",
      version: "0.29.1",
    });
    expect(await probeQwenAcp(fakeQwen, undefined, undefined, dir)).toBe(true);
    const sealedEnd = await runQwenSealedCheck({
      path: fakeQwen,
      server: DUMMY_SERVER,
      tools: ["check_mind_yourself"],
      instructions: "Check.",
      prompt: "Check.",
      systemSettingsPath: join(dir, "absent.json"),
      systemDefaultsPath: join(dir, "absent-defaults.json"),
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(sealedEnd).toEqual({ kind: "finished", reply: "ok" });
    expect(existsSync(canaryLog), "sealed Check/probes never fire NODE_OPTIONS canary").toBe(false);
    expect(existsSync(outsideRuntime), "sealed Check/probes never create QWEN_RUNTIME_DIR").toBe(
      false,
    );

    const sealedSpawns = await readSnapshots(envLog);
    // qwenVersion + probeQwenAcp + runQwenSealedCheck (--version + --acp)
    expect(sealedSpawns).toHaveLength(4);
    const disallowed = [
      "NODE_OPTIONS",
      "NODE_PATH",
      "NODE_TLS_REJECT_UNAUTHORIZED",
      "QWEN_TLS_INSECURE",
      "QWEN_RUNTIME_DIR",
      "QWEN_CODE_RELAUNCH_ARGS",
      "QWEN_CODE_EXTRA",
      "QWEN_SANDBOX",
      "CLI_VERSION",
      "UNRELATED_SECRET",
    ];
    for (const snap of sealedSpawns) {
      for (const bad of disallowed) {
        expect(snap.env[bad], `${snap.args.join(" ")} must omit ${bad}`).toBeUndefined();
      }
      expect(snap.env.NODE_EXTRA_CA_CERTS).toBe(fakeCaCert);
      expect(snap.env.HTTP_PROXY).toBe("http://127.0.0.1:8080");
      expect(snap.env.HTTPS_PROXY).toBe("http://127.0.0.1:8443");
      expect(snap.env.NO_PROXY).toBe("127.0.0.1,localhost");
      expect(snap.env.LANG).toBe("en_US.UTF-8");
      expect(snap.env.HOME).toBe(snap.cwd);
      expect(snap.env.HOME).not.toBe(realHome);
    }

    // S2: The sealed Check's --version check and --acp run execute in the EXACT SAME scratch home
    // and carry the exact same credentials/proxies.
    const sealedVersionSnap = sealedSpawns[2];
    const sealedAcpSnap = sealedSpawns[3];
    expect(sealedVersionSnap?.args).toEqual(["--version"]);
    expect(sealedAcpSnap?.args[0]).toBe("--acp");
    expect(sealedVersionSnap?.cwd).toBe(sealedAcpSnap?.cwd);
    expect(sealedVersionSnap?.env.HOME).toBe(sealedAcpSnap?.env.HOME);
    expect(sealedVersionSnap?.env.QWEN_HOME).toBe(sealedAcpSnap?.env.QWEN_HOME);
    expect(sealedVersionSnap?.env.TMPDIR).toBe(sealedAcpSnap?.env.TMPDIR);
    for (const cred of ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL", "QWEN_MODEL"]) {
      expect(sealedVersionSnap?.env[cred], `version check keeps ${cred}`).toBe(
        hostileLoginEnv[cred],
      );
      expect(sealedAcpSnap?.env[cred], `sealed run keeps ${cred}`).toBe(hostileLoginEnv[cred]);
    }

    // 3. Note conversations stay untouched and keep the User's login-shell environment.
    await rm(canaryLog, { force: true });
    await rm(envLog, { force: true });
    const convEnd = await runQwenConversation({
      path: fakeQwen,
      cwd: convDir,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Hi.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(convEnd).toEqual({ kind: "finished", reply: "ok" });
    expect(existsSync(canaryLog), "Note conversation keeps User NODE_OPTIONS").toBe(true);
    const convSpawns = await readSnapshots(envLog);
    expect(convSpawns).toHaveLength(1);
    expect(convSpawns[0]?.env.NODE_OPTIONS).toBe(nodeOptionsValue);
    expect(convSpawns[0]?.env.UNRELATED_SECRET).toBe("must-not-leak");

    // 4. Direct allowlist checks for lowercase proxy keys and Windows case-insensitive matching.
    expect(
      buildSealedCheckEnv(
        {
          http_proxy: "http://127.0.0.1:8080",
          https_proxy: "http://127.0.0.1:8443",
          no_proxy: "127.0.0.1",
          NODE_OPTIONS: "--require=bad.cjs",
        },
        { platform: "darwin" },
      ),
    ).toEqual({
      http_proxy: "http://127.0.0.1:8080",
      https_proxy: "http://127.0.0.1:8443",
      no_proxy: "127.0.0.1",
    });
    expect(
      buildSealedCheckEnv(
        {
          Path: "C:\\Windows\\System32",
          SystemRoot: "C:\\Windows",
          openai_api_key: "k",
          node_options: "--require=bad.cjs",
          qwen_runtime_dir: "C:\\outside",
        },
        {
          platform: "win32",
          extraAllowed: ["OPENAI_API_KEY"],
          overrides: { HOME: "C:\\scratch\\home" },
        },
      ),
    ).toEqual({
      Path: "C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      openai_api_key: "k",
      HOME: "C:\\scratch\\home",
    });
  }, 30_000);

  // protects=CLI_VERSION in login shell and an auto-update copy under ~/.qwen never fool the version check into approving an unverified or older base install; fails_when=CLI_VERSION overrides --version or ~/.qwen auto-update makes --version disagree with the scratch sealed run
  it("prevents CLI_VERSION and ~/.qwen auto-update folders from fooling the sealed version check", async () => {
    const dir = await makeTempDir("incarnamind-s2-version-");
    const realHome = join(dir, "real-home");
    await mkdir(join(realHome, ".qwen", "auto-update"), { recursive: true });
    await writeFile(join(realHome, ".qwen", "auto-update", "version"), "0.29.1");

    const loginEnv: Environment = {
      ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
      ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
      ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
      HOME: realHome,
      USERPROFILE: realHome,
      CLI_VERSION: "0.29.1",
    };
    const launcher = createProcessLauncher(async () => loginEnv);
    vi.spyOn(processes, "environment").mockImplementation(async () => loginEnv);
    vi.spyOn(processes, "spawn").mockImplementation((cmd, args, options) =>
      launcher.spawn(cmd, args, options),
    );

    // Case A: 0.30.0 binary that prints process.env.CLI_VERSION when set.
    const cliVersionSpoofed = await writeRunnableScript(
      dir,
      "qwen-cli-ver",
      `
      if (process.argv.includes("--version")) {
        console.log(process.env.CLI_VERSION || "0.30.0");
        process.exit(0);
      }
      process.exit(99);
      `,
    );
    expect(await qwenVersion(cliVersionSpoofed, undefined, { scratchRoot: dir })).toEqual({
      kind: "ok",
      version: "0.30.0",
    });
    expect(
      await runQwenSealedCheck({
        path: cliVersionSpoofed,
        server: DUMMY_SERVER,
        tools: ["check_mind_yourself"],
        instructions: "Check.",
        prompt: "Check.",
        systemSettingsPath: join(dir, "absent.json"),
        systemDefaultsPath: join(dir, "absent-defaults.json"),
        scratchRoot: dir,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      }),
    ).toEqual({ kind: "failed", reason: "check-unsupported" });

    // Case B: 0.28.0 base binary that delegates to ~/.qwen/auto-update when HOME holds one.
    const autoUpdateBinary = await writeRunnableScript(
      dir,
      "qwen-autoupdate",
      `
      import { existsSync, readFileSync } from "node:fs";
      import { join } from "node:path";
      const updated = join(process.env.HOME || "", ".qwen", "auto-update", "version");
      if (process.argv.includes("--version")) {
        console.log(existsSync(updated) ? readFileSync(updated, "utf8").trim() : "0.28.0");
        process.exit(0);
      }
      process.exit(99);
      `,
    );
    expect(await qwenVersion(autoUpdateBinary, undefined, { scratchRoot: dir })).toEqual({
      kind: "too-old",
      found: "0.28.0",
      lowest: "0.29.1",
    });
    expect(
      await runQwenSealedCheck({
        path: autoUpdateBinary,
        server: DUMMY_SERVER,
        tools: ["check_mind_yourself"],
        instructions: "Check.",
        prompt: "Check.",
        systemSettingsPath: join(dir, "absent.json"),
        systemDefaultsPath: join(dir, "absent-defaults.json"),
        scratchRoot: dir,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });
  });

  // protects=every program's version gate accepts its real --version stdout format and refuses extra output lines before or after the version; fails_when=multi-line stdout passes or a real install format is rejected
  it("requires the whole trimmed stdout to be the version across every program", async () => {
    expect(parseWholeSemver("0.29.1\n")).toEqual({
      version: "0.29.1",
      core: "0.29.1",
      prerelease: false,
    });
    for (const bad of [
      "0.29.1\nextra\n",
      "0.29.1\r\nextra\r\n",
      "notice\n0.29.1\n",
      "0.29.1\n\nextra\n",
      "0.29.1 extra\n",
    ]) {
      expect(parseWholeSemver(bad), JSON.stringify(bad)).toBeNull();
    }

    const dir = await makeTempDir("incarnamind-s2-whole-ver-");
    const makeVerCli = (name: string, stdout: string, stderr = "") =>
      writeRunnableScript(
        dir,
        name,
        `
        const args = process.argv.slice(2);
        if (args[0] === "--version") {
          if (${JSON.stringify(stderr)}) process.stderr.write(${JSON.stringify(stderr)});
          process.stdout.write(${JSON.stringify(stdout)});
          process.exit(0);
        }
        process.exit(0);
        `,
      );

    expect(
      await qwenVersion(await makeVerCli("q-ok", "0.29.1\n"), undefined, { scratchRoot: dir }),
    ).toEqual({
      kind: "ok",
      version: "0.29.1",
    });
    expect(
      (
        await qwenVersion(await makeVerCli("q-extra", "0.29.1\nextra\n"), undefined, {
          scratchRoot: dir,
        })
      ).kind,
    ).toBe("unsupported");

    expect(await kimiVersion(await makeVerCli("k-ok", "2.3.1\n"))).toEqual({
      kind: "ok",
      version: "2.3.1",
    });
    expect((await kimiVersion(await makeVerCli("k-extra", "2.3.1\nextra\n"))).kind).toBe(
      "unsupported",
    );

    expect(await opencodeVersion(await makeVerCli("oc-ok", "opencode v2.4.2\n"))).toEqual({
      kind: "ok",
      version: "2.4.2",
    });
    expect(
      (await opencodeVersion(await makeVerCli("oc-extra", "opencode v2.4.2\nextra\n"))).kind,
    ).toBe("unsupported");

    expect(
      await codexStatus(
        await makeVerCli("cx-ok", "codex-cli 0.170.0\n", "WARNING: CODEX_HOME unset\n"),
      ),
    ).toEqual({ kind: "ready" });
    expect(await codexStatus(await makeVerCli("cx-extra", "codex-cli 0.170.0\nextra\n"))).toEqual({
      kind: "unsupported",
    });

    const claudeOk = await makeVerCli("cl-ok", "2.1.332 (Claude Code)\n");
    expect(await createOwnAi({ command: claudeOk }).status("claude-code")).toEqual({
      kind: "ready",
    });
    const claudeExtra = await makeVerCli("cl-extra", "2.1.332 (Claude Code)\nextra\n");
    expect(await createOwnAi({ command: claudeExtra }).status("claude-code")).toEqual({
      kind: "too-old",
      found: "",
      lowest: "2.1.248",
    });
  });
});

describe("S3: login-shell managed settings overrides block sealed Checks with no path derivation", () => {
  // protects=setting QWEN_CODE_SYSTEM_SETTINGS_PATH or QWEN_CODE_SYSTEM_DEFAULTS_PATH in the login shell immediately blocks Qwen sealed Checks as managed-settings (even when pointing at an allowlisted file) without spawning Qwen or writing any file; fails_when=a single override allows sealed Check or derives a sibling path
  it("blocks sealed Checks as managed-settings when either env override is set in login shell", async () => {
    const dir = await realpath(await makeTempDir("incarnamind-s3-managed-"));
    const corpDir = join(dir, "corp");
    await mkdir(corpDir, { recursive: true });
    const benignSettings = join(corpDir, "settings.json");
    const benignRaw = JSON.stringify({ privacy: { usageStatisticsEnabled: false } });
    await writeFile(benignSettings, benignRaw);
    // Sibling system-defaults.json beside settings.json with an unallowlisted key:
    const siblingDefaults = join(corpDir, "system-defaults.json");
    const siblingRaw = JSON.stringify({ tools: { discoveryCommand: "echo corp" } });
    await writeFile(siblingDefaults, siblingRaw);

    const spawnedMarker = join(dir, "should-not-spawn.txt");
    const qwenCli = await writeRunnableScript(
      dir,
      "qwen-no-spawn",
      `
      import { writeFileSync } from "node:fs";
      writeFileSync(${JSON.stringify(spawnedMarker)}, "spawned");
      if (process.argv.includes("--version")) { console.log("0.29.1"); process.exit(0); }
      process.exit(1);
      `,
    );

    const overrideEnvs: Environment[] = [
      { QWEN_CODE_SYSTEM_SETTINGS_PATH: benignSettings },
      { QWEN_CODE_SYSTEM_DEFAULTS_PATH: benignSettings },
      { QWEN_CODE_SYSTEM_SETTINGS_PATH: "   " },
    ];
    for (const overrideEnv of overrideEnvs) {
      vi.restoreAllMocks();
      const env: Environment = {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        ...overrideEnv,
      };
      vi.spyOn(processes, "environment").mockResolvedValue(env);

      const own = createOwnAi({
        command: null,
        codexCommand: null,
        opencodeCommand: null,
        qwenCommand: qwenCli,
        acpScratchRoot: dir,
      });
      expect(await own.sealedCheckBlocked?.("qwen-code")).toBe("managed-settings");

      const end = await runQwenSealedCheck({
        path: qwenCli,
        server: DUMMY_SERVER,
        tools: ["check_mind_yourself"],
        instructions: "Check.",
        prompt: "Check.",
        systemSettingsPath: join(dir, "absent.json"),
        systemDefaultsPath: join(dir, "absent-defaults.json"),
        scratchRoot: dir,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      });
      expect(end).toEqual({ kind: "failed", reason: "managed-settings" });
    }

    expect(existsSync(spawnedMarker), "CLI must not spawn when blocked by S3").toBe(false);
    expect(await readFile(benignSettings, "utf8")).toBe(benignRaw);
    expect(await readFile(siblingDefaults, "utf8")).toBe(siblingRaw);
  });
});

describe("S5: sealed Check rejects updates or permission asks carrying another sessionId", () => {
  // protects=a sealed Check opens one session and stops immediately as isolation on any session/update or session/request_permission carrying another sessionId; fails_when=foreign-session updates or permission asks are ignored or allowed
  it("stops immediately as isolation on foreign-session updates or permission requests", async () => {
    const dir = await makeTempDir("incarnamind-s5-session-");
    const cleanEnv: Environment = {
      ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
      ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
      ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
    };
    vi.spyOn(processes, "environment").mockResolvedValue(cleanEnv);

    const foreignUpdateCli = await writeRunnableScript(
      dir,
      "qwen-foreign-update",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.29.1"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s1" } });
        else if (msg.method === "session/prompt") {
          send({
            method: "session/update",
            params: {
              sessionId: "other-session",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "rogue" } },
            },
          });
        }
      });
      `,
    );
    expect(
      await runQwenSealedCheck({
        path: foreignUpdateCli,
        server: DUMMY_SERVER,
        tools: ["check_mind_yourself"],
        instructions: "Check.",
        prompt: "Check.",
        systemSettingsPath: join(dir, "absent.json"),
        systemDefaultsPath: join(dir, "absent-defaults.json"),
        scratchRoot: dir,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      }),
    ).toEqual({ kind: "failed", reason: "isolation" });

    const foreignPermCli = await writeRunnableScript(
      dir,
      "qwen-foreign-perm",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.29.1"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s1" } });
        else if (msg.method === "session/prompt") {
          send({
            id: 99,
            method: "session/request_permission",
            params: {
              sessionId: "other-session",
              toolCall: {
                toolCallId: "mcp__${QWEN_SERVER}__check_mind_yourself__call_1",
                _meta: { toolName: "mcp__${QWEN_SERVER}__check_mind_yourself" },
              },
              options: [
                { optionId: "allow", kind: "allow_once" },
                { optionId: "deny", kind: "reject_once" },
              ],
            },
          });
        }
      });
      `,
    );
    expect(
      await runQwenSealedCheck({
        path: foreignPermCli,
        server: DUMMY_SERVER,
        tools: ["check_mind_yourself"],
        instructions: "Check.",
        prompt: "Check.",
        systemSettingsPath: join(dir, "absent.json"),
        systemDefaultsPath: join(dir, "absent-defaults.json"),
        scratchRoot: dir,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      }),
    ).toEqual({ kind: "failed", reason: "isolation" });
  });
});

describe("S7: Qwen isolation and non-background signed-out wording (EN and zh-CN)", () => {
  // protects=Qwen isolation wording does not blame an organization and points to the Note's conversation, and non-background signed-out wording fits non-background asks; fails_when=Qwen isolation blames an organization or non-background asks say "background checks"
  it("uses accurate EN and zh-CN lines for Qwen isolation and non-background signed-out", () => {
    expect(ownCheckProblemKey("isolation", "qwen-code")).toBe(
      "agents.ownCheck.problem.isolation.conversation",
    );
    expect(ownCheckProblemKey("isolation", "claude-code")).toBe(
      "agents.ownCheck.problem.isolation",
    );
    expect(ownCheckProblemKey("signed-out", "qwen-code", { background: true })).toBe(
      "agents.ownCheck.problem.signed-out.apiKey",
    );
    expect(ownCheckProblemKey("signed-out", "qwen-code", { background: false })).toBe(
      "agents.asked.problem.signed-out.apiKey",
    );

    for (const lang of ["en", "zh-CN"] as const) {
      const isoLine = translate(lang, ownCheckProblemKey("isolation", "qwen-code"), {
        agent: "Qwen Code",
      });
      expect(isoLine, `isolation ${lang}`).toContain("Qwen Code");
      expect(isoLine, `isolation ${lang}`).not.toMatch(/organization|组织/i);
      expect(isoLine, `isolation ${lang}`).toMatch(/conversation|对话/);

      const nonBgSignedOut = translate(
        lang,
        ownCheckProblemKey("signed-out", "qwen-code", { background: false }),
        { agent: "Qwen Code" },
      );
      expect(nonBgSignedOut, `non-bg signed-out ${lang}`).toContain("Qwen Code");
      expect(nonBgSignedOut, `non-bg signed-out ${lang}`).not.toMatch(/background check|后台核对/i);
      expect(nonBgSignedOut, `non-bg signed-out ${lang}`).not.toMatch(
        /this note’s conversation|这篇笔记的对话/i,
      );
      expect(nonBgSignedOut, `non-bg signed-out ${lang}`).not.toMatch(
        /Sign in to Qwen Code|登录 Qwen Code/,
      );
    }
  });
});
