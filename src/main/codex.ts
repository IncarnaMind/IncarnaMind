/**
 * One run of the User's own Codex command line for a check they pressed (ADR-0032, ADR-0035,
 * #3639): `codex exec` in the User's own Codex folder, signed in as they set it up, held to
 * IncarnaMind's server and the check's Tools. What holds it, in order: a model catalog built from
 * the installed binary with the fields that give Codex its own tools turned off, so the request
 * lists only IncarnaMind's Tools and Codex refuses any other call before it runs; a free preflight
 * (`codex debug prompt-input`) that must print exactly that list for the model Codex will use, or
 * the check goes by its link; the grant on IncarnaMind's side; and a watch on the event stream that
 * stops the run at anything but its words, its reasoning and calls to the allowed Tools, or one
 * Codex refused by the bare name of one of them (#4348).
 *
 * Everything the run writes (Codex's state and log databases, which hold the Note's text, the
 * catalog, the preflight's own Codex folder) is in a private folder of the run's, removed when it
 * ends and swept at the next start if the app didn't live to remove it.
 */
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiFailure, OwnAiProgress, OwnAiStatus } from "../core/adapters";
import { traceError } from "../core/agents/requestTrace";
import type { AgentLaunch } from "../core/api";
import { HOSTED_RUN_ENV } from "../shared/agentSocket";
import {
  findOnPath,
  MAX_LINE_BYTES,
  object,
  older,
  processes,
  readJsonLines,
  realPathOf,
  StalledError,
  short,
  UnreadableLineError,
  wholeTree,
} from "./agentCommand";
import { APP_SERVER_ARGS, appServerWriter, initializeParams } from "./codexAppServer";
import { keptBytes, told } from "./keptBytes";
import { traceProgram } from "./requestProgramTrace";
import { bareNames, codexStrayItem } from "./sealedRunCalls";

/**
 * The only Codex the run was proven on: its catalog fields, the refusals before dispatch, nothing
 * written in the User's Codex folder and the preflight (ADR-0035). A later one runs only once its
 * preflight prints the expected list.
 */
export const LOWEST_CODEX = "0.170.0";

const SERVER = "incarnamind";
const RUN_FOLDER_PREFIX = "incarnamind-codex-";
/** The file `runFolder` writes first, so the sweep removes only folders it made. */
const RUN_MARK = ".incarnamind-codex-run";
const CATALOG = "catalog.json";
const EXEC_CATALOG = "catalog-exec.json";
const CONFIG_READ_MS = 5_000;
/** As long as a Tool of IncarnaMind's may take; Codex's own default is a minute. */
const TOOL_TIMEOUT_SEC = 120;

/**
 * The most of one Tool result, or of all one `exec` script prints, Codex 0.170.0 gives its model
 * when set as `tool_output_token_limit`. Its own is 12,000 tokens, the middle cut out: less than a
 * long Note's check task, or ten Documents read at once (#3948).
 */
export const TOOL_OUTPUT_TOKENS = 200_000;

/** What Codex itself offers the model besides a server's Tools: its resource operations, which reach only IncarnaMind's server. */
const RESOURCE_TOOLS = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];

/** Each model's metadata, as the catalog gives it to Codex: no code mode, patch, sub-agents or search tool. */
const TOOL_FIELDS = {
  tool_mode: "direct",
  apply_patch_tool_type: null,
  multi_agent_version: null,
  experimental_supported_tools: [],
  supports_search_tool: false,
};

/**
 * Codex 0.170.0's features that would give the model a tool, an app or a hook, or leave something
 * behind: a shell snapshot, written into the User's Codex folder, holds Codex's environment and so
 * the grant; a daemon would outlive the run; the rest write there too once on. A name this Codex
 * doesn't know fails the preflight, so a renamed one leaves the check to the link.
 */
const FEATURES_OFF = [
  "shell_snapshot",
  "daemon_auto_start",
  "local_thread_store_compression",
  "background_paginated_rollout_migration",
  "use_agent_identity",
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "hooks",
  "view_image",
  "memories",
  "goals",
  "image_generation",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "in_app_browser",
  "tool_suggest",
  "skill_search",
  "sleep_tool",
  "multi_agent",
  "workspace_dependencies",
  "skill_mcp_dependency_install",
  "remote_plugin",
  "plugin_sharing",
  "in_app_chat",
  "in_app_local_automation",
];

/**
 * A value of Codex's `-c key=value`, which it reads as TOML: a JSON string or array is one. What
 * Windows' cmd.exe acts on is written as a TOML escape, so a path holding `&` or `%` reaches Codex
 * whole through npm's `codex.cmd`, whose `%*` reads the command line a second time.
 */
const toml = (value: string | readonly string[]) =>
  JSON.stringify(value).replace(
    /[&|<>^%!()]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

const tomlInlineStringTable = (entries: Readonly<Record<string, string>>) =>
  `{ ${Object.entries(entries)
    .map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)}`)
    .join(", ")} }`;

interface CodexProviderSpec {
  name?: string;
  base_url?: string;
  env_key?: string;
  wire_api?: string;
  query_params?: Record<string, string>;
  http_headers?: Record<string, string>;
  env_http_headers?: Record<string, string>;
  experimental_bearer_token?: string;
  requires_openai_auth?: boolean;
  supports_websockets?: boolean;
  request_max_retries?: number;
  stream_max_retries?: number;
  stream_idle_timeout_ms?: number;
  websocket_connect_timeout_ms?: number;
  project_id?: string;
  location?: string;
  credential_file?: string;
}

export interface CodexUserProvider {
  model: string | null;
  modelProvider: string | null;
  provider: CodexProviderSpec | null;
  providerInvalid?: boolean;
}

const stringField = (rec: Record<string, unknown>, key: string): string | undefined => {
  const value = rec[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

const boolField = (rec: Record<string, unknown>, key: string): boolean | undefined => {
  const value = rec[key];
  return typeof value === "boolean" ? value : undefined;
};

const intField = (rec: Record<string, unknown>, key: string): number | undefined => {
  const value = rec[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
};

const stringMapField = (
  rec: Record<string, unknown>,
  key: string,
): Record<string, string> | undefined => {
  const raw = rec[key];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") {
      out[k] = v;
      count++;
    }
  }
  return count > 0 ? out : undefined;
};

function parseProviderSpec(raw: unknown): CodexProviderSpec | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const spec: CodexProviderSpec = {};
  for (const key of [
    "name",
    "base_url",
    "env_key",
    "wire_api",
    "project_id",
    "location",
    "credential_file",
    "experimental_bearer_token",
  ] as const) {
    const val = stringField(rec, key);
    if (val !== undefined) spec[key] = val;
  }
  for (const key of ["requires_openai_auth", "supports_websockets"] as const) {
    const val = boolField(rec, key);
    if (val !== undefined) spec[key] = val;
  }
  for (const key of [
    "request_max_retries",
    "stream_max_retries",
    "stream_idle_timeout_ms",
    "websocket_connect_timeout_ms",
  ] as const) {
    const val = intField(rec, key);
    if (val !== undefined) spec[key] = val;
  }
  for (const key of ["query_params", "http_headers", "env_http_headers"] as const) {
    const val = stringMapField(rec, key);
    if (val !== undefined) spec[key] = val;
  }
  return Object.keys(spec).length > 0 ? spec : null;
}

/**
 * Reads the User's active `model`, `model_provider` and matching `model_providers.<key>` table
 * through `codex app-server`'s `config/read` without touching `~/.codex/config.toml` directly.
 */
export async function readCodexUserProvider(
  path: string,
  signal?: AbortSignal,
): Promise<CodexUserProvider | null> {
  const timeout = AbortSignal.timeout(CONFIG_READ_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (combined.aborted) return null;
  let child: Awaited<ReturnType<typeof processes.spawn>>;
  try {
    child = await processes.spawn(
      path,
      [...APP_SERVER_ARGS, "-c", "check_for_update_on_startup=false"],
      { cwd: tmpdir(), processGroup: true },
    );
  } catch {
    return null;
  }
  const closed = new Promise((resolve) => child.once("close", resolve));
  const tree = wholeTree(child, closed);
  let rpc: ReturnType<typeof appServerWriter<CodexUserProvider | null>> | null = null;
  try {
    return await readJsonLines<CodexUserProvider | null>(child, {
      agent: "Codex",
      signal: combined,
      end: () => tree.end(),
      kept: keptBytes(256 * 1024),
      lineMaxBytes: 1024 * 1024,
      begin(stdin) {
        rpc = appServerWriter<CodexUserProvider | null>(stdin);
        const writer = rpc;
        writer.request("initialize", initializeParams("incarnamind"), (init) => {
          if (init.error !== undefined) return null;
          writer.notify("initialized");
          writer.request("config/read", {}, (reply) => {
            if (reply.error !== undefined) return null;
            const config = object(object(reply.result).config);
            const model = stringField(config, "model") ?? null;
            const modelProvider = stringField(config, "model_provider") ?? null;
            const providers = object(config.model_providers);
            const key = modelProvider ?? "openai";
            const rawProvider = providers[key];
            const provider = parseProviderSpec(rawProvider);
            const providerInvalid =
              rawProvider !== undefined && rawProvider !== null && provider === null;
            return {
              model,
              modelProvider,
              provider,
              ...(providerInvalid && { providerInvalid: true }),
            };
          });
          return undefined;
        });
      },
      onMessage(message) {
        if ("method" in message && "id" in message) {
          rpc?.unsupported(message.id, String(message.method));
          return undefined;
        }
        return rpc?.answered(message)?.value;
      },
    });
  } catch {
    return null;
  }
}

function isCustomProviderConfigured(
  userProvider: CodexUserProvider | null,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (userProvider?.modelProvider && userProvider.modelProvider !== "openai") return true;
  if (userProvider?.provider?.base_url) return true;
  return typeof env.OPENAI_BASE_URL === "string" && env.OPENAI_BASE_URL !== "";
}

function isCustomProviderReady(
  userProvider: CodexUserProvider | null,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (!userProvider || !isCustomProviderConfigured(userProvider, env)) return false;
  const provider = userProvider.provider;
  if (!provider || provider.requires_openai_auth === true) return false;
  if (provider.env_key) return Boolean(env[provider.env_key]);
  if (provider.experimental_bearer_token || provider.query_params || provider.http_headers) {
    return true;
  }
  return provider.requires_openai_auth === false;
}

const needsProviderConfigFile = (userProvider: CodexUserProvider): boolean =>
  (userProvider.modelProvider !== null && userProvider.modelProvider !== "openai") ||
  userProvider.provider !== null ||
  userProvider.providerInvalid === true;

/**
 * Serializes the User's active Codex provider into TOML for a private `0o600` `config.toml` inside
 * the Check's own temporary `CODEX_HOME`, quoting the provider table key so dotted ids stay exact
 * and keeping every secret-bearing field (`query_params`, `http_headers`,
 * `experimental_bearer_token`) out of command-line arguments.
 */
export function serializeCodexProviderConfig(userProvider: CodexUserProvider): string | null {
  if (userProvider.providerInvalid) return null;
  const lines: string[] = [];
  if (userProvider.model) lines.push(`model = ${JSON.stringify(userProvider.model)}`);
  if (userProvider.modelProvider) {
    lines.push(`model_provider = ${JSON.stringify(userProvider.modelProvider)}`);
  }
  const spec = userProvider.provider;
  if (spec) {
    const providerKey = userProvider.modelProvider ?? "openai";
    if (lines.length > 0) lines.push("");
    lines.push(`[model_providers.${JSON.stringify(providerKey)}]`);
    for (const key of [
      "name",
      "base_url",
      "env_key",
      "wire_api",
      "project_id",
      "location",
      "credential_file",
      "experimental_bearer_token",
    ] as const) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${JSON.stringify(val)}`);
    }
    for (const key of ["requires_openai_auth", "supports_websockets"] as const) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${val ? "true" : "false"}`);
    }
    for (const key of [
      "request_max_retries",
      "stream_max_retries",
      "stream_idle_timeout_ms",
      "websocket_connect_timeout_ms",
    ] as const) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${String(val)}`);
    }
    for (const key of ["query_params", "http_headers", "env_http_headers"] as const) {
      const val = spec[key];
      if (val !== undefined) lines.push(`${key} = ${tomlInlineStringTable(val)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

interface ProviderLaunch {
  args: string[];
  useTempCodexHome: boolean;
}

async function prepareProviderLaunch(
  userProvider: CodexUserProvider,
  environment: Readonly<Record<string, string | undefined>>,
  folder: Folder,
  path: string,
  signal: AbortSignal,
): Promise<ProviderLaunch | "managed-settings" | "settings-invalid" | "check-unsupported"> {
  if (!needsProviderConfigFile(userProvider)) {
    return {
      args: userProvider.model ? ["-c", `model=${toml(userProvider.model)}`] : [],
      useTempCodexHome: false,
    };
  }
  // A provider requiring ChatGPT/OpenAI auth without OPENAI_API_KEY relies on ~/.codex/auth.json,
  // which is absent from the Check's isolated temp CODEX_HOME; fail closed rather than putting
  // provider settings in argv or falling back to OpenAI.
  if (userProvider.provider?.requires_openai_auth === true && !environment.OPENAI_API_KEY) {
    const login = await short(path, ["login", "status"], { signal });
    console.info(
      "Codex custom provider requires OpenAI account sign-in and cannot run in an isolated temp CODEX_HOME.",
    );
    return login.kind === "exited" && login.code === 0 ? "managed-settings" : "settings-invalid";
  }
  if (
    userProvider.provider?.env_key &&
    !environment[userProvider.provider.env_key] &&
    !userProvider.provider.experimental_bearer_token
  ) {
    console.info("Codex custom provider API key is missing; the check did not start.");
    return "settings-invalid";
  }
  const tomlConfig = serializeCodexProviderConfig(userProvider);
  if (tomlConfig === null) {
    console.info("Codex custom provider configuration could not be serialized safely.");
    return "settings-invalid";
  }
  try {
    await writeFile(join(folder.codexHome, "config.toml"), tomlConfig, { mode: 0o600 });
  } catch (error) {
    console.info("Could not write temporary Codex provider config:", errorCode(error));
    return "check-unsupported";
  }
  return { args: [], useTempCodexHome: true };
}

/** A path names Codex's copy inside an app (ChatGPT.app's, or a Windows app's), which IncarnaMind never starts. */
const inApp = (path: string) =>
  path.split(/[\\/]/).some((part) => /\.app$/i.test(part) || part.toLowerCase() === "windowsapps");

/** Where Codex is on the login shell's PATH, as a terminal finds it, unless it is a copy inside an app. */
export async function findCodex(command: string): Promise<string | null> {
  const found = await findOnPath(command);
  if (!found || inApp(await realPathOf(found))) return null;
  return found;
}

export type CodexAuthState = "account" | "custom-provider" | "signed-out" | "inconclusive";

/**
 * Classifies Codex's live authentication state without re-running `--version`:
 * - `"account"`: `codex login status` exited 0
 * - `"custom-provider"`: account login is inactive, but a custom provider's `env_key` is set
 * - `"inconclusive"`: `codex login status` timed out or could not be read
 * - `"signed-out"`: confirmed signed out with no ready custom provider
 */
export async function codexAuthState(
  path: string,
  onEnvKey?: (key: string) => void,
): Promise<CodexAuthState> {
  const login = await short(path, ["login", "status"]);
  if (login.kind === "exited" && login.code === 0) return "account";
  if (login.kind === "no-answer") return "inconclusive";
  const [userProvider, environment] = await Promise.all([
    readCodexUserProvider(path),
    processes.environment(),
  ]);
  if (isCustomProviderReady(userProvider, environment)) {
    if (userProvider?.provider?.env_key) onEnvKey?.(userProvider.provider.env_key);
    return "custom-provider";
  }
  return "signed-out";
}

/**
 * Whether Codex still has active sign-in or custom-provider credentials right now, without
 * re-running `--version`.
 */
export async function codexStillSignedIn(
  path: string,
  onEnvKey?: (key: string) => void,
): Promise<boolean> {
  const state = await codexAuthState(path, onEnvKey);
  return state === "account" || state === "custom-provider";
}

/**
 * Whether Codex can run a check here: `--version` at least LOWEST_CODEX and `codex login status`
 * exiting 0, nothing else of what they print read. Anything else is "unsupported", for the link.
 */
export async function codexStatus(
  path: string,
  onEnvKey?: (key: string) => void,
  onAuthMode?: (mode: "account" | "custom-provider") => void,
): Promise<OwnAiStatus> {
  const version = await short(path, ["--version"]);
  if (version.kind === "absent") return { kind: "missing" };
  const found = version.kind === "exited" ? version.out.match(/\d+\.\d+\.\d+/)?.[0] : undefined;
  if (version.kind !== "exited" || version.code !== 0 || !found || older(found, LOWEST_CODEX)) {
    console.info(
      `Codex ${found ?? "(no version)"} runs no check here; the check goes by its link.`,
    );
    return { kind: "unsupported" };
  }
  const auth = await codexAuthState(path, onEnvKey);
  if (auth === "account" || auth === "custom-provider") {
    onAuthMode?.(auth);
    return { kind: "ready" };
  }
  if (auth === "signed-out") {
    const [userProvider, environment] = await Promise.all([
      readCodexUserProvider(path),
      processes.environment(),
    ]);
    if (userProvider === null) return { kind: "settings-unreadable" };
    const provider = userProvider.provider;
    if (userProvider.providerInvalid) {
      console.info("Codex custom provider definition is invalid; the check did not start.");
      return { kind: "settings-invalid" };
    }
    if (provider?.env_key && !environment[provider.env_key] && !provider.experimental_bearer_token) {
      console.info("Codex custom provider API key is missing; the check did not start.");
      return { kind: "settings-invalid" };
    }
    if (provider?.requires_openai_auth === true && !environment.OPENAI_API_KEY) {
      console.info("Codex custom provider needs an account sign-in; the check did not start.");
      return { kind: "settings-invalid" };
    }
  }
  console.info("Codex isn't signed in here, or didn't say; the check goes by its link.");
  return { kind: "unsupported" };
}

/** Removes the folders of runs whose app is gone: Codex's log database in one holds Note text. */
export async function sweepCodexRuns(folder = tmpdir()): Promise<void> {
  const names = await readdir(folder).catch(() => []);
  await Promise.all(
    names.map(async (name) => {
      const pid = Number(name.slice(RUN_FOLDER_PREFIX.length).split("-")[0]);
      if (!name.startsWith(RUN_FOLDER_PREFIX) || !Number.isInteger(pid) || alive(pid)) return;
      const ours = await access(join(folder, name, RUN_MARK)).then(
        () => true,
        () => false,
      );
      if (!ours) return;
      await rm(join(folder, name), { recursive: true, force: true, maxRetries: 3 }).catch(
        (error: unknown) =>
          console.warn("Could not remove a Codex run's folder left behind:", errorCode(error)),
      );
    }),
  );
}

const alive = (pid: number) => {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another account's process with that id: not ours to judge.
    return errorCode(error) === "EPERM";
  }
};

const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown";

interface Folder {
  root: string;
  work: string;
  /** The preflight's and the catalog's own Codex folder, never the User's. */
  codexHome: string;
}

async function runFolder(): Promise<Folder> {
  const root = await mkdtemp(join(tmpdir(), `${RUN_FOLDER_PREFIX}${process.pid}-`));
  const folder = { root, work: join(root, "work"), codexHome: join(root, "codex-home") };
  try {
    await writeFile(join(root, RUN_MARK), "", { mode: 0o600 });
    for (const each of [folder.work, folder.codexHome, join(root, "sqlite"), join(root, "logs")]) {
      await mkdir(each, { mode: 0o700 });
    }
  } catch (error) {
    await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    throw error;
  }
  return folder;
}

/** The catalog's model entries, as `codex debug models --bundled` prints them. */
const modelsOf = (catalog: unknown): Record<string, unknown>[] | null => {
  const models = object(catalog).models;
  return Array.isArray(models) &&
    models.length > 0 &&
    models.every((each) => typeof object(each).slug === "string")
    ? models.map(object)
    : null;
};

/**
 * The model Codex uses with no model set, from the catalog as Codex 0.170.0 chooses it: by
 * priority, the first its picker lists, among those a sign-in to ChatGPT may use (all), or an API
 * key (those `supported_in_api`).
 */
const defaultModel = (models: Record<string, unknown>[], apiKey: boolean) =>
  [...models]
    .sort((a, b) => Number(a.priority ?? 0) - Number(b.priority ?? 0))
    .find((each) => each.visibility === "list" && (!apiKey || each.supported_in_api === true))
    ?.slug;

/** The model Codex would use with none set, signed in to ChatGPT and with an API key. */
interface Defaults {
  signedIn: string;
  apiKey: unknown;
  execCatalog: string;
}

async function readBundledModels(
  path: string,
  folder: Folder,
  signal: AbortSignal,
): Promise<Record<string, unknown>[] | null> {
  const printed = await short(path, ["debug", "models", "--bundled"], {
    env: { CODEX_HOME: folder.codexHome },
    cwd: folder.work,
    signal,
  });
  if (printed.kind !== "exited" || printed.code !== 0) return null;
  try {
    return modelsOf(JSON.parse(printed.stdout));
  } catch {
    return null;
  }
}

async function writeCatalog(
  models: Record<string, unknown>[],
  folder: Folder,
  userProvider: CodexUserProvider | null,
  customProvider: boolean,
): Promise<Defaults | null> {
  const baseModels: Record<string, unknown>[] = models.map((model) => ({
    ...model,
    ...TOOL_FIELDS,
  }));
  const customSlug = userProvider?.model ?? null;
  if (customSlug !== null && !baseModels.some((each) => each.slug === customSlug)) {
    const template = baseModels.find((each) => each.visibility === "list") ?? baseModels[0];
    if (template) {
      baseModels.push({
        ...template,
        slug: customSlug,
        display_name: customSlug,
        visibility: "list",
        supported_in_api: true,
        ...TOOL_FIELDS,
      });
    }
  }
  const separateExecCatalog = customProvider || customSlug !== null;
  const preflightModels = separateExecCatalog
    ? baseModels.map((model) => ({ ...model, use_responses_lite: true }))
    : baseModels;
  const execModels = customProvider
    ? baseModels.map((model) => ({ ...model, use_responses_lite: false }))
    : baseModels;
  try {
    await writeFile(join(folder.root, CATALOG), JSON.stringify({ models: preflightModels }), {
      mode: 0o600,
    });
    if (separateExecCatalog) {
      await writeFile(join(folder.root, EXEC_CATALOG), JSON.stringify({ models: execModels }), {
        mode: 0o600,
      });
    }
  } catch (error) {
    console.info("Could not write the run's model catalog:", errorCode(error));
    return null;
  }
  const signedIn = defaultModel(models, false);
  const apiKey = defaultModel(models, true);
  return typeof signedIn === "string"
    ? { signedIn, apiKey, execCatalog: separateExecCatalog ? EXEC_CATALOG : CATALOG }
    : null;
}

/** What a run and its preflight are both given: everything but the subcommand and the prompt. */
function overrides(
  folder: Folder,
  server: AgentLaunch,
  tools: readonly string[],
  instructions: string,
  catalogName = CATALOG,
  providerArgs: readonly string[] = [],
): string[] {
  const set = (key: string, value: string) => ["-c", `${key}=${value}`];
  const mcp = `mcp_servers.${SERVER}`;
  return [
    ...set("sandbox_mode", toml("read-only")),
    ...set("approval_policy", toml("never")),
    ...set(`${mcp}.command`, toml(server.command)),
    ...set(`${mcp}.args`, toml(server.args)),
    // The grant reaches the server from Codex's environment, by name: never on the command line.
    ...set(`${mcp}.env_vars`, toml(Object.keys(server.env))),
    ...set(`${mcp}.enabled_tools`, toml(tools)),
    ...set(`${mcp}.default_tools_approval_mode`, toml("approve")),
    ...set(`${mcp}.required`, "true"),
    ...set(`${mcp}.tool_timeout_sec`, String(TOOL_TIMEOUT_SEC)),
    ...set("tool_output_token_limit", String(TOOL_OUTPUT_TOKENS)),
    ...FEATURES_OFF.flatMap((feature) => ["--disable", feature]),
    ...set("features.multi_agent_v2", "{disable_native_tools=true}"),
    ...set("tools.experimental_request_user_input", "{enabled=false}"),
    ...set("web_search", toml("disabled")),
    ...set("project_doc_max_bytes", "0"),
    ...set("history.persistence", toml("none")),
    ...set("analytics.enabled", "false"),
    ...set("skills.bundled.enabled", "false"),
    ...set("skills.include_instructions", "false"),
    ...set("include_apps_instructions", "false"),
    ...set("notify", "[]"),
    ...set("otel.exporter", toml("none")),
    ...set("otel.trace_exporter", toml("none")),
    ...set("sqlite_home", toml(join(folder.root, "sqlite"))),
    ...set("log_dir", toml(join(folder.root, "logs"))),
    ...set("model_catalog_json", toml(join(folder.root, catalogName))),
    // As TOML, a line break is written `\n`: none reaches the command line, which on Windows
    // cmd.exe would cut at it.
    ...set("developer_instructions", toml(instructions)),
    ...providerArgs,
  ];
}

/**
 * The Tools a preflight's input list offers the model, by namespace; null where it can't be read,
 * or where an item of another kind carries tools, which this reading wouldn't count.
 */
function toolsOffered(printed: string): string[] | null {
  let items: unknown;
  try {
    items = JSON.parse(printed);
  } catch {
    return null;
  }
  if (!Array.isArray(items)) return null;
  const names: string[] = [];
  for (const item of items.map(object)) {
    if (item.type !== "additional_tools") {
      if ("tools" in item) return null;
      continue;
    }
    if (!Array.isArray(item.tools)) return null;
    for (const space of item.tools.map(object)) {
      if (!Array.isArray(space.tools)) {
        names.push(String(space.name ?? space.type));
        continue;
      }
      for (const tool of space.tools.map(object)) names.push(`${space.name}.${tool.name}`);
    }
  }
  return names;
}

/**
 * Whether Codex, given the run's settings in a Codex folder of the run's own, offers the model
 * exactly IncarnaMind's allowed Tools and Codex's resource operations, for each model it could use:
 * with none set, as there, where no sign-in is and the API key's default applies, and the default
 * of a sign-in to ChatGPT where that is another model.
 */
async function preflight(
  path: string,
  folder: Folder,
  server: AgentLaunch,
  tools: readonly string[],
  instructions: string,
  defaults: Defaults,
  userProvider: CodexUserProvider | null,
  providerLaunch: ProviderLaunch,
  signal: AbortSignal,
): Promise<boolean> {
  const expected = [
    ...RESOURCE_TOOLS.map((tool) => `functions.${tool}`),
    ...tools.map((tool) => `mcp__${SERVER}.${tool}`),
  ].sort();
  const pins =
    userProvider?.model !== null && userProvider?.model !== undefined
      ? [null]
      : [null, ...(defaults.apiKey === defaults.signedIn ? [] : [defaults.signedIn])];
  const offered = await Promise.all(
    pins.map(async (model) => {
      const printed = await short(
        path,
        [
          "debug",
          "prompt-input",
          ...overrides(folder, server, tools, instructions, CATALOG, providerLaunch.args),
          ...(model ? ["-c", `model=${toml(model)}`] : []),
        ],
        {
          env: { ...server.env, CODEX_HOME: folder.codexHome },
          cwd: folder.work,
          signal,
        },
      );
      return printed.kind === "exited" && printed.code === 0 ? toolsOffered(printed.stdout) : null;
    }),
  );
  const unexpected = offered.find(
    (names) => names === null || JSON.stringify([...names].sort()) !== JSON.stringify(expected),
  );
  if (unexpected === undefined) return true;
  if (signal.aborted) return false;
  console.info(
    "Codex's preflight didn't list the check's Tools alone; the check goes by its link. It listed:",
    unexpected === null ? "(nothing it could read)" : [...unexpected].sort().join(" "),
  );
  return false;
}

export interface CodexRun {
  /** Where Codex is, as `findCodex` found it. */
  path: string;
  server: AgentLaunch;
  tools: readonly string[];
  instructions: string;
  prompt: string;
  trace?: import("../core/agents/requestTrace").RequestTraceChannel;
  signal: AbortSignal;
  maxBytes: number;
  stallMs: number;
  progress?(step: OwnAiProgress): void;
  /** As the request is about to reach the model: Codex started its turn. */
  started?(): void;
}

export type CodexEnd =
  | { kind: "finished"; reply: string }
  | { kind: "failed"; reason: OwnAiFailure; cause?: string };

/** The run showed something no check run should, and was stopped. */
class OutsideError extends Error {
  constructor(
    readonly reason: "outside" | "unreadable",
    what: string,
  ) {
    super(`A check run on Codex showed ${what}, so it was stopped.`);
    this.name = "OutsideError";
  }
}

/** Runs the check, from the catalog and the preflight to the end of Codex's turn. */
export async function runCodex(run: CodexRun): Promise<CodexEnd> {
  const folder = await runFolder().catch((error: unknown) => {
    console.info(
      "Could not make a Codex run's folder; the check goes by its link.",
      errorCode(error),
    );
    return null;
  });
  if (folder === null) return { kind: "failed", reason: "unsupported" };
  try {
    run.signal.throwIfAborted();
    const models = await readBundledModels(run.path, folder, run.signal);
    run.signal.throwIfAborted();
    if (!models) {
      console.info("Codex gave no model catalog IncarnaMind can read; the check goes by its link.");
      return { kind: "failed", reason: "unsupported" };
    }
    const [userProvider, environment] = await Promise.all([
      readCodexUserProvider(run.path, run.signal),
      processes.environment(),
    ]);
    run.signal.throwIfAborted();
    if (userProvider === null) {
      console.info("Could not read Codex provider configuration; the check did not start.");
      return { kind: "failed", reason: "settings-unreadable" };
    }
    const customProvider = isCustomProviderConfigured(userProvider, environment);
    const providerLaunch = await prepareProviderLaunch(userProvider, environment, folder, run.path, run.signal);
    run.signal.throwIfAborted();
    if (typeof providerLaunch === "string") {
      return { kind: "failed", reason: providerLaunch };
    }
    const defaults = await writeCatalog(models, folder, userProvider, customProvider);
    run.signal.throwIfAborted();
    if (!defaults) {
      console.info("Codex gave no model catalog IncarnaMind can read; the check goes by its link.");
      return { kind: "failed", reason: "unsupported" };
    }
    const offered = await preflight(
      run.path,
      folder,
      run.server,
      run.tools,
      run.instructions,
      defaults,
      userProvider,
      providerLaunch,
      run.signal,
    );
    run.signal.throwIfAborted();
    if (!offered) {
      return {
        kind: "failed",
        reason: providerLaunch.useTempCodexHome ? "check-unsupported" : "unsupported",
      };
    }
    return await execute(run, folder, defaults.execCatalog, providerLaunch);
  } finally {
    await rm(folder.root, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) =>
      console.warn("Could not remove the folder of a Codex run:", errorCode(error)),
    );
  }
}

async function execute(
  run: CodexRun,
  folder: Folder,
  execCatalog: string,
  providerLaunch: ProviderLaunch,
): Promise<CodexEnd> {
  const childEnv = providerLaunch.useTempCodexHome
    ? { ...run.server.env, [HOSTED_RUN_ENV]: "1", CODEX_HOME: folder.codexHome }
    : { ...run.server.env, [HOSTED_RUN_ENV]: "1" };
  const child = await processes
    .spawn(
      run.path,
      [
        "exec",
        "--json",
        "--ephemeral",
        ...(providerLaunch.useTempCodexHome ? [] : ["--ignore-user-config"]),
        "--ignore-rules",
        "--strict-config",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        ...overrides(
          folder,
          run.server,
          run.tools,
          run.instructions,
          execCatalog,
          providerLaunch.args,
        ),
        "-",
      ],
      { cwd: folder.work, env: childEnv, processGroup: true },
    )
    .catch((error: unknown) => {
      // Gone or unrunnable since its preflight: nothing reached a model.
      console.info("Codex didn't start its turn; the check goes by its link.", errorCode(error));
      return null;
    });
  if (child === null) return { kind: "failed", reason: "unsupported" };
  const program = traceProgram("codex-exec", run.trace);
  const stopStderr = program?.stderr(child);
  program?.instructions(run.instructions);
  let begun = false;
  let reply = "";
  let notice = "";
  let toldHeard = 0;
  // The calls of IncarnaMind's Tools under way: the run waits on them silently.
  const calls = new Set<string>();
  const kept = keptBytes(run.maxBytes);
  const progress = run.progress && told(kept, run.progress);
  const bare = bareNames("Codex", run.tools, run.trace);
  const allowed = (item: Record<string, unknown>) =>
    item.type === "mcp_tool_call" &&
    typeof item.tool === "string" &&
    ((item.server === SERVER && run.tools.includes(item.tool)) || resourceCall(item));
  try {
    return await readJsonLines<CodexEnd>(child, {
      agent: "Codex",
      signal: run.signal,
      kept,
      lineMaxBytes: MAX_LINE_BYTES,
      ...(program && { unreadable: program.unreadable }),
      // What IncarnaMind keeps of a check's events (#3955): a call as it starts, and a whole
      // message's words. The rest is read and let go: what a call returned, its thinking, and the
      // turn's notices, of which only a few hundred characters stay.
      counted: (message) =>
        (message.type === "item.started" && object(message.item).type === "mcp_tool_call") ||
        (message.type === "item.completed" && object(message.item).type === "agent_message"),
      stallMs: run.stallMs,
      busy: () => calls.size > 0,
      begin(stdin) {
        program?.send({ prompt: run.prompt });
        stdin.end(run.prompt);
      },
      onMessage(message) {
        program?.receive(message);
        if (performance.now() - toldHeard >= 1_000) {
          toldHeard = performance.now();
          progress?.({ kind: "heard" });
        }
        switch (message.type) {
          case "thread.started":
            return undefined;
          case "turn.started":
            if (!begun) run.started?.();
            begun = true;
            return undefined;
          // A notice from Codex's service: a retry, or the reason a turn is about to fail.
          case "error":
            notice = String(message.message ?? "").slice(0, 300);
            return undefined;
          case "turn.completed":
            return begun ? { kind: "finished", reply } : undefined;
          case "turn.failed": {
            const cause = String(object(message.error).message ?? notice).slice(0, 300);
            if (!begun) return { kind: "failed", reason: "unsupported", cause };
            const authError =
              /unauthorized|invalid[_ ]api[_ ]key|authentication failed|not logged in/i.test(cause);
            return { kind: "failed", reason: authError ? "signed-out" : "service", cause };
          }
          case "item.started":
          case "item.updated":
          case "item.completed":
            break;
          default: {
            const type = typeof message.type === "string" ? message.type : "";
            if (type === "" || type.startsWith("item.") || "item" in message) {
              throw new OutsideError(
                "unreadable",
                `an event it doesn't know (${String(message.type)})`,
              );
            }
            return undefined;
          }
        }
        const item = object(message.item);
        // Codex's own notice in the stream (including pre-turn model-metadata notices), not an action.
        if (item.type === "error") {
          notice = String(item.message ?? "").slice(0, 300);
          return undefined;
        }
        if (!begun) throw new OutsideError("unreadable", "an item before its turn started");
        if (item.type === "agent_message") {
          if (message.type === "item.completed" && typeof item.text === "string") {
            reply = item.text;
            progress?.({ kind: "said", text: item.text });
          }
          return undefined;
        }
        if (item.type === "reasoning") {
          progress?.({ kind: "thinking" });
          return undefined;
        }
        const id = typeof item.id === "string" ? item.id : "";
        if (!allowed(item)) {
          const over = codexStrayItem(bare, item, id, message.type === "item.completed");
          if (over !== null) throw new OutsideError("outside", over);
          return undefined;
        }
        if (item.server === SERVER) bare.ours(item.tool, id);
        if (message.type === "item.started") {
          calls.add(id);
          progress?.({ kind: "tool", name: String(item.tool) });
        } else if (message.type === "item.completed") {
          calls.delete(id);
          const found = listAll(item) ? listed(item) : "ours";
          if (found === "elsewhere") {
            throw new OutsideError("outside", "a resource list that reached another server");
          }
          if (found === "unreadable") {
            throw new OutsideError("unreadable", "a resource list it can't read");
          }
        }
        return undefined;
      },
    });
  } catch (error) {
    run.trace?.current()?.record("error", traceError(error));
    // Ended before its turn started (settings this Codex didn't take, a server that didn't start,
    // something it printed that no turn of a check shows): nothing reached the model, so the check
    // goes by its link.
    if (!begun && !run.signal.aborted && !(error instanceof StalledError)) {
      console.info(
        "Codex ended before its turn started; the check goes by its link.",
        error instanceof Error ? error.name : "unknown",
      );
      return { kind: "failed", reason: "unsupported" };
    }
    if (error instanceof OutsideError) {
      console.warn(error.message);
      return { kind: "failed", reason: error.reason };
    }
    if (error instanceof UnreadableLineError) return { kind: "failed", reason: "unreadable" };
    throw error;
  } finally {
    stopStderr?.();
  }
}

/**
 * A resource operation as Codex 0.170.0 shows it: one naming a server comes under that server's
 * name, and passes only for IncarnaMind's, which serves none; a list naming none comes under
 * Codex's own name and asks every server configured, so it passes at its start and `listed`
 * reads what it found. One naming a server Codex doesn't have comes as no item and asks none.
 */
function resourceCall(item: Record<string, unknown>): boolean {
  if (typeof item.tool !== "string" || !RESOURCE_TOOLS.includes(item.tool)) return false;
  return listAll(item) || (item.server === SERVER && object(item.arguments).server === SERVER);
}

/** A list of resources naming no server: its request carries no arguments, nothing of the Note. */
const listAll = (item: Record<string, unknown>) =>
  item.server === "codex" &&
  object(item.arguments).server === undefined &&
  (item.tool === "list_mcp_resources" || item.tool === "list_mcp_resource_templates");

/**
 * What a list naming no server found, read as data: only IncarnaMind's (it serves none), another
 * server's, or a result it can't read.
 */
function listed(item: Record<string, unknown>): "ours" | "elsewhere" | "unreadable" {
  const content = object(item.result).content;
  if (!Array.isArray(content)) return "unreadable";
  for (const part of content.map(object)) {
    if (part.type !== "text" || typeof part.text !== "string") return "unreadable";
    let found: Record<string, unknown>;
    try {
      found = object(JSON.parse(part.text));
    } catch {
      return "unreadable";
    }
    const entries = found.resources ?? found.resourceTemplates;
    if (!Array.isArray(entries)) return "unreadable";
    if (entries.some((entry) => object(entry).server !== SERVER)) return "elsewhere";
  }
  return "ours";
}
