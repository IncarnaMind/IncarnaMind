import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import type { Logger } from "../core/adapters";
import { messageOf } from "../shared/errorMessage";

let known: string | null = null;

/**
 * The User's full name as macOS keeps it for their account ("Priya Raman"),
 * else the account's name: what Word itself would put on their tracked
 * changes (#107). Read once, the first time it is asked for. A test launch
 * names a fixed one, so no capture made for a pull request shows the account's
 * real name (#2762).
 */
export function systemUserName(log: Logger): string {
  if (known !== null) return known;
  if (process.env.INCARNAMIND_TEST_HOOKS === "1") {
    known = "Test Author";
    return known;
  }
  let name = "";
  if (process.platform === "darwin") {
    try {
      name = execFileSync("/usr/bin/id", ["-F"], { encoding: "utf8", timeout: 2000 }).trim();
    } catch (error) {
      log.warn("userName.fullName", { message: messageOf(error) });
    }
  }
  if (!name) {
    try {
      name = userInfo().username;
    } catch (error) {
      log.warn("userName.account", { message: messageOf(error) });
    }
  }
  known = name;
  return name;
}

/**
 * Caches `app.getPreferredSystemLanguages()` briefly so repeated translations on Windows do not
 * issue a Win32 locale query on every settings read.
 */
export function cachedSystemLanguages(
  read: () => readonly string[],
  ttlMs = 5_000,
): () => readonly string[] {
  let cached: { at: number; value: readonly string[] } | null = null;
  return () => {
    const now = Date.now();
    if (cached && now >= cached.at && now - cached.at < ttlMs) return cached.value;
    cached = { at: now, value: read() };
    return cached.value;
  };
}
