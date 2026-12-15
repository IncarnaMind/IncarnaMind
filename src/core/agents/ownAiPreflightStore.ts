/**
 * Per-device persistent store for verified own-AI binary checks (#4213): remembers that a
 * specific binary fingerprint passed version and protocol checks under our current app version so
 * restarts skip throwaway preflight subprocesses (`--version`, isolated ACP probes). Never stores
 * sign-in state or failed checks.
 */
import type { OwnAiClient } from "../adapters";
import { isNoteConversationClient } from "./clientDefinitions";

export const OWN_AI_PREFLIGHT_KEY = "ownAiPreflight";

export interface PersistedOwnAiCheck {
  /** SHA-256 digest of the launch environment, executable path/stat identity, and custom command. */
  fingerprint: string;
  /** IncarnaMind version that performed this check. */
  appVersion: string;
  /** Verified program version reported by the check, or empty string when the program reports none. */
  version: string;
}

export interface OwnAiPreflightStore {
  read(client: OwnAiClient): PersistedOwnAiCheck | null;
  write(client: OwnAiClient, entry: PersistedOwnAiCheck): void;
  delete(client: OwnAiClient): void;
  clear(): void;
  /** Clients currently holding a persisted check on this device. */
  clients?(): OwnAiClient[];
}

export interface OwnAiPreflightDeviceSettings {
  readDeviceValue(key: string): unknown;
  writeDeviceValue(key: string, value: unknown): void;
  deleteDeviceValue(key: string): void;
}

function parseEntry(raw: unknown): PersistedOwnAiCheck | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.fingerprint !== "string" ||
    rec.fingerprint === "" ||
    typeof rec.appVersion !== "string" ||
    typeof rec.version !== "string"
  ) {
    return null;
  }
  return {
    fingerprint: rec.fingerprint,
    appVersion: rec.appVersion,
    version: rec.version,
  };
}

function readAll(
  settings: Pick<OwnAiPreflightDeviceSettings, "readDeviceValue">,
): Partial<Record<OwnAiClient, PersistedOwnAiCheck>> {
  const raw = settings.readDeviceValue(OWN_AI_PREFLIGHT_KEY);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries: Partial<Record<OwnAiClient, PersistedOwnAiCheck>> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isNoteConversationClient(key)) continue;
    const parsed = parseEntry(value);
    if (parsed !== null) entries[key] = parsed;
  }
  return entries;
}

function writeAll(
  settings: Pick<OwnAiPreflightDeviceSettings, "writeDeviceValue" | "deleteDeviceValue">,
  entries: Partial<Record<OwnAiClient, PersistedOwnAiCheck>>,
): void {
  if (Object.keys(entries).length === 0) {
    settings.deleteDeviceValue(OWN_AI_PREFLIGHT_KEY);
    return;
  }
  settings.writeDeviceValue(OWN_AI_PREFLIGHT_KEY, entries);
}

/** Per-device SQLite-backed store for own-AI binary preflight checks (never synced). */
export function createDeviceOwnAiPreflightStore(
  settings: OwnAiPreflightDeviceSettings,
): OwnAiPreflightStore {
  return {
    read(client) {
      return readAll(settings)[client] ?? null;
    },
    write(client, entry) {
      const parsed = parseEntry(entry);
      if (parsed === null) return;
      const current = readAll(settings);
      const existing = current[client];
      if (
        existing &&
        existing.fingerprint === parsed.fingerprint &&
        existing.appVersion === parsed.appVersion &&
        existing.version === parsed.version
      ) {
        return;
      }
      writeAll(settings, { ...current, [client]: parsed });
    },
    delete(client) {
      const current = readAll(settings);
      if (!(client in current)) return;
      delete current[client];
      writeAll(settings, current);
    },
    clear() {
      settings.deleteDeviceValue(OWN_AI_PREFLIGHT_KEY);
    },
    clients() {
      return Object.keys(readAll(settings)).filter(isNoteConversationClient);
    },
  };
}
