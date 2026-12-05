/**
 * Starts child processes the way the User's terminal would (the core's
 * `ProcessLauncher`): with their login shell's environment. An app opened
 * from the Dock or a desktop launcher gets only a minimal PATH, so `npx`,
 * `uvx` and the like, installed through Homebrew, nvm or the User's shell
 * profile, wouldn't be found.
 *
 * On macOS and Linux the login shell is asked once, through `$SHELL -ilc env`
 * with a timeout, and its answer is kept for the app's lifetime. Windows has
 * no login shell to ask: the app's own environment is used, which already
 * comes from the User's settings.
 *
 * No Electron imports: tests run this in Node.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { join } from "node:path";
import crossSpawn from "cross-spawn";
import type { ProcessLauncher } from "../core";

export type Environment = Record<string, string>;

/** Locale variables a sealed Check inherits from the login shell. */
export const SEALED_CHECK_LOCALE_ENV = [
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_COLLATE",
  "LC_MESSAGES",
  "LC_MONETARY",
  "LC_NUMERIC",
  "LC_TIME",
] as const;

/** Network-path variables a sealed Check inherits so the User's own proxy and CA trust work. */
export const SEALED_CHECK_NETWORK_ENV = [
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
] as const;

/** Windows variables needed to start a child process and resolve `.cmd` shims. */
export const SEALED_CHECK_WINDOWS_PLATFORM_ENV = [
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "SYSTEMDRIVE",
] as const;

/**
 * Environment variables confining a child process's home, XDG folders, and temporary
 * writes strictly inside a per-run scratch folder (#4049, ADR-0037).
 */
export function isolatedHomeEnv(homeDir: string, tmpDir: string): Environment {
  return {
    HOME: homeDir,
    USERPROFILE: homeDir,
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    XDG_CACHE_HOME: join(homeDir, ".cache"),
    XDG_DATA_HOME: join(homeDir, ".local", "share"),
    XDG_STATE_HOME: join(homeDir, ".local", "state"),
  };
}

export interface SealedCheckEnvOptions {
  /** Login-shell environment to pick allowlisted entries from (never spread whole). */
  source: Readonly<Record<string, string | undefined>>;
  /** Scratch home directory for the run. */
  homeDir: string;
  /** Scratch temporary directory for the run. */
  tmpDir: string;
  /** Credential variable names this program's sealed Check reads from `source`. */
  credentials?: readonly string[];
  /** Explicit per-run variables added by IncarnaMind (never overrides scratch home/temp). */
  extra?: Readonly<Record<string, string>>;
  platform?: NodeJS.Platform;
}

function readSourceEnv(
  source: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") return source[name];
  if (typeof source[name] === "string") return source[name];
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(source)) {
    if (key.toUpperCase() === upper && typeof value === "string") return value;
  }
  return undefined;
}

/**
 * Builds a sealed Check child environment from an explicit allowlist rather than spreading the
 * login shell's environment (#4049, ADR-0037).
 */
export function buildSealedCheckEnv(options: SealedCheckEnvOptions): Environment {
  const { source, homeDir, tmpDir, credentials = [], extra, platform = process.platform } = options;
  const allowlist: readonly string[] = [
    "PATH",
    ...SEALED_CHECK_LOCALE_ENV,
    ...SEALED_CHECK_NETWORK_ENV,
    ...(platform === "win32" ? SEALED_CHECK_WINDOWS_PLATFORM_ENV : []),
    ...credentials,
  ];
  const env: Environment = {};
  const seenWin = platform === "win32" ? new Set<string>() : null;
  for (const name of allowlist) {
    if (seenWin !== null) {
      const upper = name.toUpperCase();
      if (seenWin.has(upper)) continue;
      seenWin.add(upper);
    }
    const value = readSourceEnv(source, name, platform);
    if (value !== undefined) env[name] = value;
  }
  if (extra) {
    for (const [name, value] of Object.entries(extra)) env[name] = value;
  }
  // Scratch home, AppData, XDG, and temp always win over anything in `source` or `extra`.
  Object.assign(env, isolatedHomeEnv(homeDir, tmpDir), {
    APPDATA: join(homeDir, "AppData", "Roaming"),
    LOCALAPPDATA: join(homeDir, "AppData", "Local"),
  });
  return env;
}

export interface LoginShellOptions {
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /**
   * The User's shell. Defaults to $SHELL, else the shell their account
   * records, else /bin/zsh on macOS and /bin/sh elsewhere.
   */
  shell?: string;
  /** The app's own environment. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** How long the shell may take to start, run the User's profile and print its environment. */
  timeoutMs?: number;
  /** Told when the login shell can't be read; the app's own environment is used instead. */
  reportError?(error: unknown): void;
  /** Minimum interval (ms) before ordinary calls re-read the login shell environment; defaults to 60_000. */
  refreshIntervalMs?: number;
  /** Clock used to throttle periodic refreshes; defaults to `Date.now`. */
  clock?: () => number;
}

/** Generous: some shell profiles (nvm, conda, oh-my-zsh) take a few seconds. */
const LOGIN_SHELL_TIMEOUT_MS = 10_000;
/** Ordinary calls re-read the login shell at most once a minute so asks stay fast. */
const LOGIN_SHELL_REFRESH_MS = 60_000;

/**
 * Variables a child mustn't inherit: those the shell sets for itself, and
 * Electron's, which would make an Electron-based tool run as plain Node.
 */
const DROPPED = new Set([
  "_",
  "SHLVL",
  "PWD",
  "OLDPWD",
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_NO_ATTACH_CONSOLE",
  "ELECTRON_ENABLE_LOGGING",
  "ELECTRON_ENABLE_STACK_DUMPING",
]);

/**
 * Settings that keep common shell setups from waiting for input or taking
 * over: oh-my-zsh's update prompt and tmux auto-start (as VS Code does).
 */
const QUIET_SHELL: Environment = {
  DISABLE_AUTO_UPDATE: "true",
  ZSH_TMUX_AUTOSTARTED: "true",
  ZSH_TMUX_AUTOSTART: "false",
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function definedOnly(env: NodeJS.ProcessEnv): Environment {
  const result: Environment = {};
  for (const [name, value] of Object.entries(env)) if (value !== undefined) result[name] = value;
  return result;
}

/** The User's shell as their account records it, for an app started without $SHELL. */
function accountShell(): string | undefined {
  try {
    return userInfo().shell ?? undefined;
  } catch {
    return undefined;
  }
}

function withoutDropped(env: Environment): Environment {
  const result: Environment = {};
  for (const [name, value] of Object.entries(env)) if (!DROPPED.has(name)) result[name] = value;
  return result;
}

/**
 * The variables `env` printed between two `mark`s, or null when the marks
 * aren't there (the shell failed before running the command). A profile may
 * print its own output around them; that is ignored. Variables whose names
 * aren't identifiers (bash's exported functions, `BASH_FUNC_x%%`) are left out.
 *
 * `env -0` ends each variable with a NUL, so values may hold line breaks.
 * Plain `env` (where `-0` isn't supported) ends them with a line break: a
 * line that doesn't start a new variable then continues the previous value.
 */
export function parseEnvOutput(output: string, mark: string): Environment | null {
  const start = output.indexOf(mark);
  const end = output.lastIndexOf(mark);
  if (start < 0 || end <= start) return null;
  const body = output.slice(start + mark.length, end);
  const env: Environment = {};
  if (body.includes("\0")) {
    for (const entry of body.split("\0")) {
      const equals = entry.indexOf("=");
      const name = entry.slice(0, Math.max(0, equals));
      if (IDENTIFIER.test(name)) env[name] = entry.slice(equals + 1);
    }
    return env;
  }
  let current: string | null = null;
  for (const line of body.replace(/\n$/, "").split("\n")) {
    const equals = line.indexOf("=");
    const name = equals > 0 ? line.slice(0, equals) : "";
    if (name && !/\s/.test(name)) {
      current = IDENTIFIER.test(name) ? name : null;
      if (current !== null) env[current] = line.slice(equals + 1);
    } else if (current !== null) {
      env[current] += `\n${line}`;
    }
  }
  return env;
}

/**
 * The User's login-shell environment, on top of the app's own: what a
 * terminal would give a program. On Windows, or if the shell can't be read
 * (it fails, prints nothing usable, or takes longer than the timeout), the
 * app's own environment.
 */
export function readLoginShellEnvironment(options: LoginShellOptions = {}): Promise<Environment> {
  const base = definedOnly(options.env ?? process.env);
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return Promise.resolve(withoutDropped(base));

  const shell =
    options.shell ??
    base.SHELL ??
    accountShell() ??
    (platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  const mark = `__INCARNAMIND_ENV_${randomUUID().replaceAll("-", "")}__`;
  const fallback = (error: unknown) => {
    options.reportError?.(error);
    return withoutDropped(base);
  };

  const timeoutMs = options.timeoutMs ?? LOGIN_SHELL_TIMEOUT_MS;
  // `env -0` where it is supported (macOS, GNU, BusyBox), plain `env` otherwise.
  const command = `printf '%s' '${mark}'; env -0 2>/dev/null || env; printf '%s' '${mark}'`;

  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (env: Environment) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(env);
    };
    let child: ChildProcess;
    try {
      // -i and -l: the profile files a terminal's shell reads.
      child = spawn(shell, ["-ilc", command], {
        env: { ...base, ...QUIET_SHELL },
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch (error) {
      finish(fallback(error));
      return;
    }
    timer = setTimeout(() => {
      // Interactive shells ignore SIGTERM, so a shell that hangs is killed outright.
      child.kill("SIGKILL");
      finish(fallback(new Error(`${shell} took longer than ${timeoutMs} ms.`)));
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", (error) => finish(fallback(error)));
    child.on("close", (code) => {
      const env = parseEnvOutput(output, mark);
      if (!env) {
        finish(fallback(new Error(`${shell} printed no environment (exit code ${code}).`)));
        return;
      }
      // Only the shell was meant to see these.
      for (const name of Object.keys(QUIET_SHELL)) if (!(name in base)) delete env[name];
      // Some profiles make the shell exit with an error after the command ran: the output still counts.
      finish(withoutDropped({ ...base, ...env }));
    });
  });
}

/**
 * A `ProcessLauncher` that starts each process with `environment()` (less
 * what the caller leaves out) plus the caller's variables, looking the
 * command up on that environment's PATH. On Windows, cross-spawn runs `.cmd`
 * shims such as `npx.cmd`. A process asked to lead its own process group is
 * started detached, on macOS and Linux only: on Windows that would give it a
 * console of its own.
 */
export function createProcessLauncher(environment: () => Promise<Environment>): ProcessLauncher {
  return {
    async spawn(command, args, options = {}) {
      const { omitEnv, replaceEnv } = options;
      let env: Environment;
      if (replaceEnv) {
        env = { ...options.env };
      } else {
        const inherited = Object.entries(await environment()).filter(([name]) => !omitEnv?.(name));
        env = { ...Object.fromEntries(inherited), ...options.env };
      }
      return new Promise<ChildProcess>((resolve, reject) => {
        let child: ChildProcess;
        try {
          child = crossSpawn(command, [...args], {
            cwd: options.cwd,
            env,
            stdio: "pipe",
            windowsHide: true,
            detached: options.processGroup === true && process.platform !== "win32",
          });
        } catch (error) {
          reject(error);
          return;
        }
        const onError = (error: Error) => {
          child.off("spawn", onSpawn);
          reject(error);
        };
        const onSpawn = () => {
          child.off("error", onError);
          // Later errors go to the caller's listeners; an unheard one mustn't crash the app.
          child.on("error", () => undefined);
          resolve(child);
        };
        child.once("error", onError);
        child.once("spawn", onSpawn);
      });
    },
  };
}

export interface LoginShellProcesses extends ProcessLauncher {
  environment(): Promise<Environment>;
  /** Re-reads the login shell environment immediately, deduplicating concurrent reads. */
  refreshEnvironment(): Promise<Environment>;
  /** Marks the cached environment stale so the next `environment()` call re-reads the login shell. */
  invalidateEnvironment(): void;
}

/**
 * The desktop app's launcher: reads the login shell environment once and remembers it for
 * `refreshIntervalMs` (default 60 s) so ordinary asks never spawn a shell, refreshing sooner when
 * the app returns to the front (`refreshEnvironment`) or after a launch failure (`invalidateEnvironment`).
 */
export function createLoginShellProcesses(options: LoginShellOptions = {}): LoginShellProcesses {
  const refreshIntervalMs = options.refreshIntervalMs ?? LOGIN_SHELL_REFRESH_MS;
  const clock = options.clock ?? Date.now;
  let cached: Promise<Environment> | undefined;
  let inFlight: { generation: number; promise: Promise<Environment> } | undefined;
  let fetchedAt = Number.NEGATIVE_INFINITY;
  let stale = false;
  let generation = 0;

  const readFresh = (): Promise<Environment> => {
    if (inFlight && inFlight.generation === generation) return inFlight.promise;
    const readGen = generation;
    const reading = readLoginShellEnvironment(options).then((env) => {
      if (readGen === generation) {
        fetchedAt = clock();
        cached = Promise.resolve(env);
        stale = false;
      }
      return env;
    });
    inFlight = { generation: readGen, promise: reading };
    void reading.finally(() => {
      if (inFlight?.promise === reading) inFlight = undefined;
    });
    return reading;
  };

  const environment = (): Promise<Environment> => {
    if (inFlight && inFlight.generation === generation) {
      return inFlight.promise;
    }
    if (!cached || stale || clock() - fetchedAt >= refreshIntervalMs) {
      return readFresh();
    }
    return cached;
  };

  return {
    environment,
    refreshEnvironment: readFresh,
    invalidateEnvironment: () => {
      generation += 1;
      stale = true;
    },
    ...createProcessLauncher(environment),
  };
}
