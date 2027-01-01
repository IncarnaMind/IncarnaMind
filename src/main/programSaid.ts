import { homedir } from "node:os";
import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { REDACTED, redactSecrets } from "../core/redact";
import { escapeRegExp } from "../shared/escaping";
import { object } from "./agentCommand";
import { extractOwnAiLimit } from "./ownAiLimit";

const MOST = 200;
/** A longer line is output, not a sentence. */
const MOST_READ = 2000;
const LEAST_LETTERS = 8;
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const EMAIL = /[^\s<>"'“”‘’(),;:@]+@[^\s<>"'“”‘’(),;:@]+\.[\p{L}\d-]{2,}/gu;
const HOME_PATH =
  /(?:file:\/\/)?(?:\/(?:Users|home|root|var\/root)\/|[A-Za-z]:[\\/]+Users[\\/]+|~[\\/])(?:[^:"'“”‘’`]*[\\/])?[^\s"'“”‘’`]*/gi;
/** Quoted, such a path goes whole: a folder's name may hold spaces. */
const QUOTED_HOME_PATH =
  /(["'`])(?:file:\/\/)?(?:\/(?:Users|home|root|var\/root)\/|[A-Za-z]:[\\/]+Users[\\/]+|~[\\/])(?:(?!\1).)*\1/gi;
/** A page that answered in the service's place, or Claude Code's own line for a failed request. */
const RAW = /<\/?[a-z!][^>]*>|\bAPI Error:/i;
/** Shorter than `redactSecrets` takes out, or cut or masked by the program: no word looks so. */
const KEY_LIKE =
  /(?<![\p{L}\p{N}])(?:(?:sk|pk|rk|key|ghp|gho|xox[a-z])[-_][\w*.…-]+|(?=[\w+/=*-]*\d)(?=[\w+/=*-]*[A-Za-z])[\w+/=*-]{20,}|[\w-]*\*{3,}[\w-]*)/giu;

/**
 * A program's own sentence about why it stopped, for the screen alone (#4995): one line, short, and
 * without what it may quote of the User's: an email address, a path in their home folder, a key.
 * Null when little is left.
 */
export function programSaid(raw: unknown, home = homedir()): string | null {
  if (typeof raw !== "string") return null;
  let line = raw.replace(ANSI, "").trim().split(/\r?\n/, 1)[0] ?? "";
  if (line.length > MOST_READ || RAW.test(line)) return null;
  line = line
    .replace(/[“”]/g, '"')
    .replace(/‘([^’]*)’/g, "'$1'")
    .replace(QUOTED_HOME_PATH, "");
  if (home.length > 1) {
    line = line.replace(
      new RegExp(`${escapeRegExp(home)}(?:[^:"'“”‘’\`]*[\\\\/])?[^\\s"'“”‘’\`]*`, "gi"),
      "",
    );
  }
  line = redactSecrets(line)
    .replaceAll(REDACTED, "")
    .replace(HOME_PATH, "")
    .replace(EMAIL, "")
    .replace(KEY_LIKE, "")
    .replace(CONTROL, " ")
    .replace(/\(\s*\)|"\s*"|'\s*'|“\s*”|‘\s*’|`\s*`/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
  if ((line.match(/\p{L}/gu)?.length ?? 0) < LEAST_LETTERS) return null;
  return line.length > MOST ? `${line.slice(0, MOST - 1).trimEnd()}…` : line;
}

/** A program that refused ACP's handshake: why, where its error names it; else the handshake failed. */
export function acpRefusedStart(
  agent: string,
  error: unknown,
  failureOf: (error: unknown) => OwnAiFailure,
): OwnAiEnd {
  const reason = error === undefined ? "service" : failureOf(error);
  if (reason === "service") throw new Error(`${agent} didn't take the ACP handshake.`);
  return { kind: "failed", ...acpFailedWith(reason, error) };
}

/** How an ACP program's own error ends a run: why, with its limit, or its words where we have none. */
export function acpFailedWith(
  reason: OwnAiFailure,
  error: unknown,
  reply = "",
): Pick<Extract<OwnAiEnd, { kind: "failed" }>, "reason" | "limit" | "said"> {
  const limit = reason === "plan-limit" ? extractOwnAiLimit([error]) : undefined;
  const { message } = object(error);
  const words = typeof message === "string" ? message.trim() : "";
  // Goose 1.61.1 sends its error as the AI's words first (#5179): once is enough.
  const read = words !== "" && reply.trimEnd().endsWith(words);
  const said = !read && (reason === "service" || reason === "other") ? programSaid(words) : null;
  return { reason, ...(limit && { limit }), ...(said && { said }) };
}
