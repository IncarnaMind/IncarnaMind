import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  buildSealedCheckEnv,
  createLoginShellProcesses,
  createProcessLauncher,
  parseEnvOutput,
  readLoginShellEnvironment,
  SEALED_CHECK_LOCALE_ENV,
  SEALED_CHECK_NETWORK_ENV,
  SEALED_CHECK_WINDOWS_PLATFORM_ENV,
} from "../../src/main/processes";
import { createTempDataFolder } from "../helpers/core";

/**
 * A stand-in for the User's shell, run as `<shell> -ilc <command>` like zsh:
 * its "profile" prints a greeting, sets variables and puts a folder first on
 * PATH, then it runs the command. Each run is counted in `runs`.
 */
async function fakeShell(profile: string[] = []) {
  const dir = await createTempDataFolder();
  const shell = join(dir, "fake-shell");
  const runs = join(dir, "runs");
  await writeFile(
    shell,
    [
      "#!/bin/sh",
      `printf x >> "${runs}"`,
      'echo "Last login: today (the profile talks)"',
      "export LOGIN_SHELL_MARKER=from-the-login-shell",
      'export PATH="/opt/fake/bin:$PATH"',
      ...profile,
      'eval "$2"',
      'echo "bye"',
    ].join("\n"),
    { mode: 0o755 },
  );
  const count = async () => (await readFile(runs, "utf8").catch(() => "")).length;
  return { shell, count };
}

const APP_ENV = { PATH: "/usr/bin:/bin", HOME: "/home/someone", APP_ONLY: "kept" };

describe("The login-shell environment", () => {
  test("is the login shell's, on top of the app's own, ignoring what the profile prints", async () => {
    const { shell } = await fakeShell([
      "export MULTI_LINE='first line\nsecond=line'",
      "export SHLVL=7",
    ]);

    const env = await readLoginShellEnvironment({ shell, platform: "darwin", env: APP_ENV });

    expect(env.LOGIN_SHELL_MARKER).toBe("from-the-login-shell");
    expect(env.PATH).toBe("/opt/fake/bin:/usr/bin:/bin");
    expect(env.APP_ONLY).toBe("kept");
    expect(env.MULTI_LINE).toBe("first line\nsecond=line");
    // What the shell sets for itself, or was told only for itself, isn't passed on.
    expect(env.SHLVL).toBeUndefined();
    expect(env.PWD).toBeUndefined();
    expect(env.DISABLE_AUTO_UPDATE).toBeUndefined();
    expect(Object.values(env).join("\n")).not.toMatch(/the profile talks|bye/);
  });

  test("falls back to the app's environment when the shell takes too long, and says so", async () => {
    const { shell } = await fakeShell(["sleep 5"]);
    const reportError = vi.fn();

    const env = await readLoginShellEnvironment({
      shell,
      platform: "linux",
      env: APP_ENV,
      timeoutMs: 200,
      reportError,
    });

    // Had it waited for the shell, the login-shell variables would be in it.
    expect(env).toEqual(APP_ENV);
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/longer than 200 ms/) }),
    );
  });

  test("falls back to the app's environment when the shell can't run", async () => {
    const reportError = vi.fn();

    const env = await readLoginShellEnvironment({
      shell: "/nonexistent/shell",
      platform: "linux",
      env: APP_ENV,
      reportError,
    });

    expect(env).toEqual(APP_ENV);
    expect(reportError).toHaveBeenCalledOnce();
  });

  test("on Windows is the app's own: there is no login shell to ask", async () => {
    const { shell, count } = await fakeShell();

    const env = await readLoginShellEnvironment({ shell, platform: "win32", env: APP_ENV });

    expect(env).toEqual(APP_ENV);
    expect(await count()).toBe(0);
  });

  test("is read once, and every process started gets it, plus its own variables", async () => {
    const { shell, count } = await fakeShell();
    const processes = createLoginShellProcesses({
      shell,
      platform: "darwin",
      env: { ...APP_ENV, PATH: process.env.PATH ?? "" },
    });
    const print =
      "process.stdout.write(JSON.stringify([process.env.LOGIN_SHELL_MARKER, process.env.OWN]))";

    const outputs = await Promise.all(
      ["a", "b"].map(async (own) => {
        const child = await processes.spawn(process.execPath, ["-e", print], { env: { OWN: own } });
        let output = "";
        child.stdout?.on("data", (chunk) => {
          output += chunk;
        });
        await new Promise((resolve) => child.on("close", resolve));
        return JSON.parse(output) as string[];
      }),
    );

    expect(outputs).toEqual([
      ["from-the-login-shell", "a"],
      ["from-the-login-shell", "b"],
    ]);
    expect(await count()).toBe(1);
  });

  test("variables it is told to leave out are left out of what it inherits, not of a process's own", async () => {
    const processes = createProcessLauncher(async () => ({
      PATH: process.env.PATH ?? "",
      GITHUB_TOKEN: "inherited",
      KEPT: "inherited",
    }));
    const print =
      "process.stdout.write(JSON.stringify([process.env.GITHUB_TOKEN, process.env.KEPT, process.env.OWN_TOKEN]))";

    const child = await processes.spawn(process.execPath, ["-e", print], {
      env: { OWN_TOKEN: "own" },
      omitEnv: (name) => name.endsWith("TOKEN"),
    });
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk;
    });
    await new Promise((resolve) => child.on("close", resolve));

    expect(JSON.parse(output)).toEqual([null, "inherited", "own"]);
  });

  test("replaceEnv passes only the caller's allowlisted environment, never spreading the login shell's", async () => {
    const processes = createProcessLauncher(async () => ({
      PATH: process.env.PATH ?? "",
      LOGIN_SHELL_MARKER: "must-not-leak",
      NODE_OPTIONS: "--require /nonexistent.js",
      QWEN_RUNTIME_DIR: "/tmp/outside",
    }));
    const print =
      "process.stdout.write(JSON.stringify([process.env.LOGIN_SHELL_MARKER ?? null, process.env.NODE_OPTIONS ?? null, process.env.QWEN_RUNTIME_DIR ?? null, process.env.ALLOWED_ONLY ?? null]))";

    const child = await processes.spawn(process.execPath, ["-e", print], {
      env: { PATH: process.env.PATH ?? "", ALLOWED_ONLY: "present" },
      replaceEnv: true,
    });
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk;
    });
    await new Promise((resolve) => child.on("close", resolve));

    expect(JSON.parse(output)).toEqual([null, null, null, "present"]);
  });

  test("buildSealedCheckEnv keeps only allowlisted keys, pins scratch home/tmp, and handles Windows platform vars", () => {
    const source: Record<string, string> = {
      PATH: "/usr/local/bin:/usr/bin",
      LANG: "en_US.UTF-8",
      LC_ALL: "C.UTF-8",
      LC_CTYPE: "UTF-8",
      HOME: "/Users/real",
      TMPDIR: "/var/real-tmp",
      XDG_CONFIG_HOME: "/Users/real/.config",
      OPENAI_API_KEY: "dummy-key",
      OPENAI_BASE_URL: "http://127.0.0.1:9/v1",
      OPENAI_MODEL: "m-one",
      QWEN_MODEL: "m-two",
      HTTPS_PROXY: "http://127.0.0.1:8080",
      https_proxy: "http://127.0.0.1:8080",
      HTTP_PROXY: "http://127.0.0.1:8081",
      http_proxy: "http://127.0.0.1:8081",
      NO_PROXY: "localhost",
      no_proxy: "127.0.0.1",
      NODE_EXTRA_CA_CERTS: "/etc/ssl/custom-ca.pem",
      NODE_USE_SYSTEM_CA: "1",
      NODE_OPTIONS: "--require /tmp/hook.js",
      NODE_PATH: "/tmp/modules",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      QWEN_TLS_INSECURE: "1",
      QWEN_RUNTIME_DIR: "/tmp/runtime",
      QWEN_CODE_RELAUNCH_ARGS: '["--help"]',
      QWEN_CODE_SYSTEM_SETTINGS_PATH: "/tmp/sys.json",
      QWEN_CODE_SYSTEM_DEFAULTS_PATH: "/tmp/defaults.json",
      QWEN_SANDBOX: "docker",
      CLI_VERSION: "0.29.1",
      DYLD_INSERT_LIBRARIES: "/tmp/lib.dylib",
      LD_PRELOAD: "/tmp/lib.so",
      ANTHROPIC_API_KEY: "unrelated-key",
    };

    const built = buildSealedCheckEnv({
      source,
      homeDir: "/scratch/home",
      tmpDir: "/scratch/tmp",
      credentials: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL", "QWEN_MODEL"],
      extra: { QWEN_HOME: "/scratch/home/.qwen", HOME: "/must-not-win" },
      platform: "darwin",
    });

    expect(built.PATH).toBe("/usr/local/bin:/usr/bin");
    expect(built.LANG).toBe("en_US.UTF-8");
    expect(built.LC_ALL).toBe("C.UTF-8");
    expect(built.LC_CTYPE).toBe("UTF-8");
    expect(built.OPENAI_API_KEY).toBe("dummy-key");
    expect(built.OPENAI_BASE_URL).toBe("http://127.0.0.1:9/v1");
    expect(built.OPENAI_MODEL).toBe("m-one");
    expect(built.QWEN_MODEL).toBe("m-two");
    for (const key of SEALED_CHECK_NETWORK_ENV) {
      expect(built[key]).toBe(source[key]);
    }
    expect(built.HOME).toBe("/scratch/home");
    expect(built.USERPROFILE).toBe("/scratch/home");
    expect(built.TMPDIR).toBe("/scratch/tmp");
    expect(built.TMP).toBe("/scratch/tmp");
    expect(built.TEMP).toBe("/scratch/tmp");
    expect(built.XDG_CONFIG_HOME).toBe(join("/scratch/home", ".config"));
    expect(built.APPDATA).toBe(join("/scratch/home", "AppData", "Roaming"));
    expect(built.LOCALAPPDATA).toBe(join("/scratch/home", "AppData", "Local"));
    expect(built.QWEN_HOME).toBe("/scratch/home/.qwen");
    for (const forbidden of [
      "NODE_OPTIONS",
      "NODE_PATH",
      "NODE_TLS_REJECT_UNAUTHORIZED",
      "QWEN_TLS_INSECURE",
      "QWEN_RUNTIME_DIR",
      "QWEN_CODE_RELAUNCH_ARGS",
      "QWEN_CODE_SYSTEM_SETTINGS_PATH",
      "QWEN_CODE_SYSTEM_DEFAULTS_PATH",
      "QWEN_SANDBOX",
      "CLI_VERSION",
      "DYLD_INSERT_LIBRARIES",
      "LD_PRELOAD",
      "ANTHROPIC_API_KEY",
    ]) {
      expect(built[forbidden], forbidden).toBeUndefined();
    }

    // Windows matches platform vars case-insensitively and deduplicates proxy case variants.
    const winBuilt = buildSealedCheckEnv({
      source: {
        Path: "C:\\Windows\\System32",
        SystemRoot: "C:\\Windows",
        windir: "C:\\Windows",
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
        Pathext: ".COM;.EXE;.BAT;.CMD",
        SystemDrive: "C:",
        https_proxy: "http://127.0.0.1:8080",
        node_use_system_ca: "1",
        NODE_OPTIONS: "--require evil.js",
      },
      homeDir: "C:\\scratch\\home",
      tmpDir: "C:\\scratch\\tmp",
      platform: "win32",
    });
    expect(winBuilt.PATH).toBe("C:\\Windows\\System32");
    for (const key of SEALED_CHECK_WINDOWS_PLATFORM_ENV) {
      expect(winBuilt[key], key).toBeTruthy();
    }
    expect(winBuilt.HTTPS_PROXY).toBe("http://127.0.0.1:8080");
    expect(winBuilt.https_proxy).toBeUndefined();
    expect(winBuilt.NODE_USE_SYSTEM_CA).toBe("1");
    expect(winBuilt.NODE_OPTIONS).toBeUndefined();
    expect(SEALED_CHECK_LOCALE_ENV).toContain("LANG");
    expect(SEALED_CHECK_LOCALE_ENV).toContain("LC_ALL");
  });

  test("a command that isn't on its PATH is refused with ENOENT", async () => {
    const empty = await createTempDataFolder();
    const processes = createProcessLauncher(async () => ({ PATH: empty }));

    await expect(processes.spawn("npx", ["-y", "something"])).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

describe("Reading env's output", () => {
  test("from env -0, values keep their line breaks", () => {
    const output = "noise MARKA=1\0B=two\nC=not a variable\0BASH_FUNC_f%%=() { :; }\0MARK noise";

    expect(parseEnvOutput(output, "MARK")).toEqual({ A: "1", B: "two\nC=not a variable" });
  });

  test("from plain env, keeps only what is between the marks, and skips names that aren't identifiers", () => {
    const output = [
      "profile noise",
      "MARKA=1",
      "BASH_FUNC_greet%%=() {  echo hi",
      "}",
      "B=two",
      "lines",
      "MARK trailing",
    ].join("\n");

    expect(parseEnvOutput(output, "MARK")).toEqual({ A: "1", B: "two\nlines" });
    expect(parseEnvOutput("nothing printed", "MARK")).toBeNull();
  });
});
