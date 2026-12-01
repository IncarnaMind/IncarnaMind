/**
 * Gives a sealed OpenCode check the User's sign-in (#3967). OpenCode 2 keeps its keys in its
 * database, which the check's run never opens, and reads `auth.json` only once, so its own
 * `auth export` from the User's store is passed to its own `auth import` into the run's store.
 * What it exports is held in memory only, and goes nowhere but the import's standard input.
 */
import type { ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { stopProcessTree } from "../core/execution";
import { drained, object, processes } from "./agentCommand";

const HAND_OVER_MS = 30_000;
const MOST_EXPORTED = 4 * 1024 * 1024;
/** OpenCode's own provider, whose free models need no sign-in. */
const OPENCODE_PROVIDER = "opencode";
/**
 * The names of the providers OpenCode 2.4.2 signs in to by OAuth, by integration id. A sign-in's
 * label may name an account, an organisation or a host instead, so another provider goes by its id.
 */
const OAUTH_PROVIDERS: Readonly<Record<string, string>> = {
  digitalocean: "DigitalOcean",
  "github-copilot": "GitHub Copilot",
  gitlab: "GitLab",
  openai: "OpenAI",
  opencode: "OpenCode",
  poe: "Poe",
  "snowflake-cortex": "Snowflake Cortex",
  xai: "xAI",
};

export type SignInHandOver =
  | {
      kind: "handed";
      /** Each provider an OAuth sign-in was left out for, by integration id, with its name. */
      leftOut: ReadonlyMap<string, string>;
      /** The providers with a key the run has, stored or in the environment; asked only when a sign-in was left out. */
      reachable: ReadonlySet<string>;
    }
  | { kind: "failed" }
  | { kind: "stopped" };

type Quiet =
  | { kind: "exited"; code: number | null; stdout: Buffer }
  | { kind: "failed" | "stopped" };

const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown";

const metadataOf = (value: Record<string, unknown>) =>
  value.metadata !== null && typeof value.metadata === "object" && !Array.isArray(value.metadata)
    ? { metadata: value.metadata }
    : {};

/**
 * An exported sign-in as a run is given it, rebuilt from the fields of OpenCode's own `key` or
 * `external` credential only, so nothing else an entry carries, a refresh or access token say,
 * reaches the run. A key's metadata holds its setup form's answers (an Azure resource name),
 * without which it can't reach its provider. Null for any other kind: an OAuth sign-in's refresh
 * token can turn over on use, and a run renewing it would keep the new one in its own store,
 * thrown away after it, and leave the User's OpenCode with a dead one.
 */
function handedEntry(entry: Record<string, unknown>): Record<string, unknown> | null {
  const { id, integrationID, label, active } = entry;
  const value = object(entry.value);
  if (
    typeof id !== "string" ||
    typeof integrationID !== "string" ||
    typeof label !== "string" ||
    typeof active !== "boolean"
  ) {
    return null;
  }
  if (value.type === "key" && typeof value.key === "string") {
    return {
      id,
      integrationID,
      label,
      active,
      value: { type: "key", key: value.key, ...metadataOf(value) },
    };
  }
  if (value.type === "external" && typeof value.methodID === "string") {
    return {
      id,
      integrationID,
      label,
      active,
      value: { type: "external", methodID: value.methodID, ...metadataOf(value) },
    };
  }
  return null;
}

/**
 * Runs one of OpenCode's short commands with `input` on its standard input. What it prints on its
 * standard error is never kept: an import may echo what it was given.
 */
async function quietly(
  path: string,
  args: readonly string[],
  options: {
    env: Record<string, string>;
    cwd: string;
    input?: string;
    signal: AbortSignal;
    timeoutMs: number;
  },
): Promise<Quiet> {
  const step = args.slice(0, 2).join(" ");
  if (options.signal.aborted) return { kind: "stopped" };
  let child: ChildProcess;
  try {
    child = await processes.spawn(path, args, {
      env: options.env,
      cwd: options.cwd,
      processGroup: true,
    });
  } catch (error) {
    console.warn(`OpenCode check couldn't start OpenCode's ${step}:`, errorCode(error));
    return { kind: "failed" };
  }
  const chunks: Buffer[] = [];
  let size = 0;
  child.stdout?.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size <= MOST_EXPORTED) chunks.push(chunk);
  });
  child.stderr?.resume();
  // A command that ends before reading all of its input closes the pipe under the write.
  child.stdin?.on("error", () => undefined);
  child.stdin?.end(options.input);
  const closed = new Promise<number | null>((done) => child.once("close", done));
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const cut = new Promise<"late" | "stopped">((done) => {
    timer = setTimeout(() => done("late"), options.timeoutMs);
    onAbort = () => done("stopped");
    options.signal.addEventListener("abort", onAbort, { once: true });
  });
  const code = await Promise.race([closed, cut]);
  clearTimeout(timer);
  if (onAbort) options.signal.removeEventListener("abort", onAbort);
  if (code === "late" || code === "stopped") {
    stopProcessTree(child);
    await drained(child, closed, "OpenCode");
    chunks.length = 0;
    if (code === "late") console.warn(`OpenCode's ${step} didn't end in time.`);
    return { kind: code === "late" ? "failed" : "stopped" };
  }
  if (size > MOST_EXPORTED) {
    chunks.length = 0;
    console.warn(`OpenCode's ${step} printed more than a sign-in holds.`);
    return { kind: "failed" };
  }
  return { kind: "exited", code, stdout: Buffer.concat(chunks) };
}

/**
 * The database the User's own OpenCode opens, as OpenCode itself names it with the export's
 * variables: a release build's `opencode.db`, another channel's build its own, or the User's own
 * `OPENCODE_DB`. Null where it isn't made yet or is kept in memory: the export would make one,
 * and OpenCode's first start of a database takes the User's earlier stores into it.
 */
async function storeOf(
  run: { path: string; sealed: Record<string, string>; cwd: string; signal: AbortSignal },
  timeoutMs: number,
): Promise<{ kind: "named"; store: string | null } | { kind: "failed" | "stopped" }> {
  const asked = await quietly(run.path, ["debug", "paths", "db"], {
    env: run.sealed,
    cwd: run.cwd,
    signal: run.signal,
    timeoutMs,
  });
  if (asked.kind !== "exited") return asked;
  const named = asked.code === 0 ? asked.stdout.toString("utf8").trim() : "";
  if (named === ":memory:") return { kind: "named", store: null };
  if (!isAbsolute(named) || named.includes("\n")) {
    console.warn(`OpenCode's debug paths ended with code ${asked.code} and no database named.`);
    return { kind: "failed" };
  }
  try {
    return { kind: "named", store: (await stat(named)).isFile() ? named : null };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { kind: "named", store: null };
    console.warn("OpenCode check couldn't look at the User's OpenCode database:", errorCode(error));
    return { kind: "failed" };
  }
}

/**
 * Passes the User's OpenCode sign-in to a check run's own store: `auth export` from the User's
 * store, then `auth import` into the run's. The export opens the User's store as their own next
 * start of OpenCode would, the database OpenCode picks with their own data and state folders:
 * opening it applies OpenCode's pending migrations, one of which takes in the data folder's legacy
 * `auth.json` once, and run with any other data folder it would record that one as done with
 * nothing taken in. The export, the import and the list run `--standalone`, so none reaches the
 * User's background service, and the export names no provider: naming one records the folder it
 * runs in as a project in the User's store. OAuth sign-ins are left out. `sealed`: variables every
 * command takes on top of the login shell's; `scratch`: the run's folders, for the import and the
 * list only.
 */
export async function handOverOpenCodeSignIn(run: {
  path: string;
  sealed: Record<string, string>;
  scratch: Record<string, string>;
  cwd: string;
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<SignInHandOver> {
  const timeoutMs = run.timeoutMs ?? HAND_OVER_MS;
  const reachable = new Set<string>();
  const named = await storeOf(run, timeoutMs);
  if (named.kind !== "named") return named;
  if (named.store === null) return { kind: "handed", leftOut: new Map(), reachable };

  const exported = await quietly(run.path, ["auth", "export", "--standalone"], {
    env: run.sealed,
    cwd: run.cwd,
    signal: run.signal,
    timeoutMs,
  });
  if (exported.kind !== "exited") return exported;
  if (exported.code !== 0) {
    console.warn(`OpenCode's auth export ended with code ${exported.code}.`);
    return { kind: "failed" };
  }
  let entries: unknown;
  try {
    entries = JSON.parse(exported.stdout.toString("utf8"));
  } catch {
    // The parser's message quotes what it read.
    console.warn("OpenCode's auth export printed something other than its sign-ins.");
    return { kind: "failed" };
  }
  if (!Array.isArray(entries)) {
    console.warn("OpenCode's auth export printed something other than its sign-ins.");
    return { kind: "failed" };
  }
  const handed: Record<string, unknown>[] = [];
  const leftOut = new Map<string, string>();
  for (const entry of entries) {
    const each = object(entry);
    const kind = object(each.value).type;
    const rebuilt = handedEntry(each);
    if (rebuilt) {
      handed.push(rebuilt);
      continue;
    }
    if (kind === "key" || kind === "external") {
      console.warn(
        `An OpenCode ${kind} sign-in of a shape OpenCode 2.4.2 doesn't export was left out.`,
      );
      continue;
    }
    const provider = typeof each.integrationID === "string" ? each.integrationID : "";
    if (kind !== "oauth" || provider === "") continue;
    leftOut.set(provider, OAUTH_PROVIDERS[provider] ?? provider);
  }
  if (handed.length > 0) {
    const imported = await quietly(run.path, ["auth", "import", "--standalone"], {
      env: { ...run.sealed, ...run.scratch },
      cwd: run.cwd,
      input: JSON.stringify(handed),
      signal: run.signal,
      timeoutMs,
    });
    if (imported.kind !== "exited") return imported;
    if (imported.code !== 0) {
      console.warn(`OpenCode's auth import ended with code ${imported.code}.`);
      return { kind: "failed" };
    }
  }
  if (leftOut.size === 0) return { kind: "handed", leftOut, reachable };

  // A provider an OAuth sign-in was left out for may still have a key in the User's environment,
  // which OpenCode lists among the run's connections.
  const listed = await quietly(run.path, ["auth", "list", "--format", "json", "--standalone"], {
    env: { ...run.sealed, ...run.scratch },
    cwd: run.cwd,
    signal: run.signal,
    timeoutMs,
  });
  if (listed.kind !== "exited") return listed;
  let integrations: unknown;
  try {
    integrations = listed.code === 0 ? JSON.parse(listed.stdout.toString("utf8")) : null;
  } catch {
    integrations = null;
  }
  if (!Array.isArray(integrations)) {
    console.warn(`OpenCode's auth list ended with code ${listed.code} and no list.`);
    return { kind: "failed" };
  }
  for (const integration of integrations) {
    const each = object(integration);
    if (typeof each.id === "string" && Array.isArray(each.connections) && each.connections.length) {
      reachable.add(each.id);
    }
  }
  return { kind: "handed", leftOut, reachable };
}

/**
 * The provider whose OAuth sign-in a run's model stood in for, when one was left out; null when the
 * run can go ahead. OpenCode offers another provider's models only where the run has its key (a
 * stored or environment one, or one in the User's own config), and falls back to its own free
 * models when the provider chosen has none: a run on those, or with no model, would not be on the
 * User's own sign-in. `model` is OpenCode's `provider/model`, empty when it has none.
 */
export function signInLeftOutFor(
  model: string,
  handOver: Extract<SignInHandOver, { kind: "handed" }>,
): string | null {
  if (handOver.leftOut.size === 0) return null;
  const provider = model.includes("/") ? (model.split("/")[0] ?? "") : "";
  if (handOver.reachable.has(provider)) return null;
  if (provider !== "" && provider !== OPENCODE_PROVIDER) return null;
  return handOver.leftOut.get(provider) ?? handOver.leftOut.values().next().value ?? null;
}
