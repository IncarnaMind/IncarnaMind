/**
 * Persistent binary-check validation and deduplication for `./ownAi` (#4213): hashes launch
 * fingerprints so no raw environment values touch SQLite, checks kept program versions against
 * each program's minimum version floor, and deduplicates concurrent `opencode --version` probes.
 */
import { createHash } from "node:crypto";
import type {
  OwnAiClient,
  OwnAiPreflightStore,
  OwnAiRunner,
  OwnAiStatus,
  PersistedOwnAiCheck,
} from "../core/adapters";
import type { OwnAiPreflightCache } from "../core/agents/ownAiPreflight";
import { parseWholeSemver } from "./acpManagedSettings";
import type { AcpSharedServerPool } from "./acpSharedServerPool";
import { older } from "./agentCommand";
import { LOWEST_ANTIGRAVITY } from "./antigravity";
import { LOWEST_CODEX } from "./codex";
import { LOWEST_GEMINI } from "./gemini";
import { LOWEST_GOOSE } from "./goose";
import { LOWEST_KIMI } from "./kimi";
import { LOWEST_OPENCODE, type OpenCodeVersionResult, opencodeVersion } from "./opencode";
import { LOWEST_QWEN } from "./qwen";

/** Restricted mode, which the run rests on, came in Claude Code 2.1.248. */
export const LOWEST_CLAUDE_CODE = "2.1.248";

const MINIMUM_VERSION: Partial<Record<OwnAiClient, string>> = {
  "claude-code": LOWEST_CLAUDE_CODE,
  codex: LOWEST_CODEX,
  opencode: LOWEST_OPENCODE,
  "qwen-code": LOWEST_QWEN,
  "kimi-code": LOWEST_KIMI,
  antigravity: LOWEST_ANTIGRAVITY,
  "gemini-cli": LOWEST_GEMINI,
  goose: LOWEST_GOOSE,
};

/** Programs whose version floor rejects prereleases of the floor version itself (e.g. `1.5.20-rc.1`). */
const REJECT_FLOOR_PRERELEASE: ReadonlySet<OwnAiClient> = new Set([
  "qwen-code",
  "kimi-code",
  "antigravity",
  "gemini-cli",
  "goose",
]);

const CLIENT_ENV_KEYS: Record<OwnAiClient, readonly string[]> = {
  "claude-code": ["CLAUDE_CONFIG_DIR"],
  codex: ["CODEX_HOME", "OPENAI_BASE_URL"],
  opencode: ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT"],
  "qwen-code": ["QWEN_HOME", "QWEN_CONFIG_DIR"],
  "kimi-code": ["KIMI_CODE_HOME"],
  antigravity: [],
  "gemini-cli": ["GEMINI_CLI_HOME", "GEMINI_CLI_SYSTEM_SETTINGS_PATH", "GEMINI_RESTRICTED_MODE"],
  goose: ["GOOSE_PROVIDER", "GOOSE_MODEL", "GOOSE_MODE"],
  "custom-acp": [],
};

/** Builds the launch-environment portion of `client`'s binary fingerprint (never persisted raw). */
export function computeLaunchEnvKey(input: {
  client: OwnAiClient;
  env: Record<string, string | undefined>;
  extraSearchFolders: readonly string[];
  codexWatchedEnvKeys: ReadonlySet<string>;
  customAcpCommand: string | null;
}): string {
  const keys = [
    "PATH",
    "PATHEXT",
    "HOME",
    "USERPROFILE",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    ...CLIENT_ENV_KEYS[input.client],
  ];
  const entries = Object.entries(input.env);
  const envPart = keys
    .map((key) => {
      const upper = key.toUpperCase();
      const found = entries.find(([k]) => k.toUpperCase() === upper);
      return `${key}=${found?.[1] ?? ""}`;
    })
    .join("\u0000");
  const presencePart =
    input.client === "codex"
      ? [...new Set(["OPENAI_API_KEY", ...input.codexWatchedEnvKeys])]
          .sort()
          .map((key) => {
            const upper = key.toUpperCase();
            const found = entries.find(([k]) => k.toUpperCase() === upper);
            return `has:${key}=${found?.[1] ? "1" : "0"}`;
          })
          .join("\u0000")
      : "";
  const customPart =
    input.client === "custom-acp" ? `\u0000cmd=${input.customAcpCommand?.trim() ?? ""}` : "";
  return `${envPart}\u0000${presencePart}${customPart}\u0000extra=${input.extraSearchFolders.join("\u0001")}`;
}

/** Opaque SHA-256 digest of a launch fingerprint so no raw environment values are persisted. */
export function hashPreflightFingerprint(fingerprint: string): string {
  return createHash("sha256").update(fingerprint).digest("hex");
}

/** Whether a kept program version still satisfies our current minimum version floor for `client`. */
export function meetsMinimumOwnAiVersion(client: OwnAiClient, version: string): boolean {
  const lowest = MINIMUM_VERSION[client];
  if (lowest === undefined) return true;
  if (version.trim() === "") return false;
  if (REJECT_FLOOR_PRERELEASE.has(client)) {
    const parsed = parseWholeSemver(version);
    if (!parsed) return false;
    return !older(parsed.core, lowest) && !(parsed.core === lowest && parsed.prerelease);
  }
  const core = version.match(/\d+\.\d+\.\d+/)?.[0];
  return core !== undefined && !older(core, lowest);
}

/**
 * Returns the persisted binary check for `client` only if its fingerprint digest, our app version,
 * and the program's version floor all still match. Any stale or below-floor entry is deleted.
 */
export function readValidPersistedCheck(
  store: OwnAiPreflightStore | null,
  client: OwnAiClient,
  fingerprint: string,
  appVersion: string,
): PersistedOwnAiCheck | null {
  if (!store) return null;
  const kept = store.read(client);
  if (kept === null) return null;
  const valid =
    kept.fingerprint === hashPreflightFingerprint(fingerprint) &&
    kept.appVersion === appVersion &&
    meetsMinimumOwnAiVersion(client, kept.version);
  if (!valid) {
    store.delete(client);
    return null;
  }
  return kept;
}

/** Saves a verified binary check for `client` (only called after a live check succeeds). */
export function writePersistedCheck(
  store: OwnAiPreflightStore | null,
  client: OwnAiClient,
  fingerprint: string,
  appVersion: string,
  version: string,
): void {
  if (!store || !meetsMinimumOwnAiVersion(client, version)) return;
  store.write(client, {
    fingerprint: hashPreflightFingerprint(fingerprint),
    appVersion,
    version,
  });
}

/** Deduplicates concurrent `opencode --version` probes so simultaneous first requests spawn one. */
export function createDeduplicatedOpenCodeVersion() {
  const inFlight = new Map<string, Promise<OpenCodeVersionResult>>();
  return {
    check(path: string): Promise<OpenCodeVersionResult> {
      const existing = inFlight.get(path);
      if (existing) return existing;
      const promise = opencodeVersion(path).finally(() => {
        if (inFlight.get(path) === promise) inFlight.delete(path);
      });
      inFlight.set(path, promise);
      return promise;
    },
    clear() {
      inFlight.clear();
    },
  };
}

/** Prewarms OpenCode's ACP server during `status("opencode", warm)`, skipping `--version` when a persisted check is valid. */
export async function prewarmOpenCodeStatus(deps: {
  path: string;
  warm: NonNullable<Parameters<OwnAiRunner["status"]>[1]>;
  keptCheck: PersistedOwnAiCheck | null;
  fingerprint: string | null;
  appVersion: string;
  persistedStore: OwnAiPreflightStore | null;
  preflight: OwnAiPreflightCache<OwnAiClient>;
  acpPool: AcpSharedServerPool;
  openCodeVersionCheck: ReturnType<typeof createDeduplicatedOpenCodeVersion>;
  ensurePrewarmCwd(): Promise<string>;
  binaryStatId(path: string): Promise<string | null>;
  setOpenCodeVersionId(id: string | null): void;
  startPrewarmOpenCodePermissions(path: string, cwd: string, version: string): void;
  acpScratchRoot?: string;
  noted?: string;
}): Promise<OwnAiStatus | null> {
  const { path, warm, keptCheck } = deps;
  if (warm.signal?.aborted) return { kind: "unsupported" };
  let verifiedVersion = keptCheck?.version ?? "";
  if (verifiedVersion === "") {
    const ver = await deps.openCodeVersionCheck.check(path);
    if (warm.signal?.aborted) return { kind: "unsupported" };
    if (ver.kind === "absent") return { kind: "missing" };
    if (ver.kind === "unsupported") return { kind: "unsupported" };
    verifiedVersion = ver.version;
  }
  const prewarmCwd = await deps.ensurePrewarmCwd();
  if (warm.signal?.aborted) return { kind: "unsupported" };
  const prewarmed = await deps.acpPool.prewarm({
    client: "opencode",
    path,
    cwd: prewarmCwd,
    server: warm.server,
    leaseKey: warm.leaseKey,
    ...(warm.conversationKey !== undefined && { conversationKey: warm.conversationKey }),
    ...(warm.signal !== undefined && { signal: warm.signal }),
    instructions: warm.instructions,
    version: verifiedVersion,
    ...(deps.acpScratchRoot !== undefined && { scratchRoot: deps.acpScratchRoot }),
    ...(deps.noted !== undefined && { processes: deps.noted }),
  });
  if (warm.signal?.aborted) {
    if (prewarmed.kind === "ready") await deps.acpPool.close("opencode", warm.conversationKey);
    return { kind: "unsupported" };
  }
  if (prewarmed.kind === "ready") {
    const readyVersion = prewarmed.version || verifiedVersion;
    deps.setOpenCodeVersionId(await deps.binaryStatId(path));
    deps.startPrewarmOpenCodePermissions(path, prewarmCwd, readyVersion);
    await deps.preflight.checkStatus("opencode", async () => ({
      status: { kind: "ready" },
      version: readyVersion,
    }));
    if (deps.fingerprint !== null) {
      deps.preflight.rememberFingerprint("opencode", deps.fingerprint);
      writePersistedCheck(
        deps.persistedStore,
        "opencode",
        deps.fingerprint,
        deps.appVersion,
        readyVersion,
      );
    }
    return { kind: "ready" };
  }
  if (keptCheck !== null) {
    deps.persistedStore?.delete("opencode");
    if (prewarmed.kind === "failed") return { kind: "unknown" };
  }
  return null;
}
