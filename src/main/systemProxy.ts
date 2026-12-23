/**
 * The proxy this computer is set to use, for the AI programs IncarnaMind starts (#5055). A browser
 * follows the system's proxy by itself; a command-line program reads only these variables, so
 * behind a company's proxy it can't reach its AI though every app beside it can.
 *
 * No Electron imports: tests run this in Node.
 */
import type { Environment } from "./processes";

/** The proxy for an address, as Chromium says it: "PROXY proxy.example:8080; DIRECT". */
export type ResolveProxy = (url: string) => Promise<string>;

/** Where each program's AI answers: a company's rules can differ by address. */
const AI_ADDRESSES: Readonly<Record<string, string>> = {
  claude: "https://api.anthropic.com/",
  codex: "https://chatgpt.com/",
  gemini: "https://generativelanguage.googleapis.com/",
  agy: "https://generativelanguage.googleapis.com/",
  qwen: "https://chat.qwen.ai/",
  kimi: "https://api.kimi.com/",
  opencode: "https://opencode.ai/",
};
/** For a program whose AI the User chose elsewhere. */
const ANY_AI = "https://api.openai.com/";

const PROXY_SET = /^(?:https?|all)_proxy$/i;
const NO_PROXY = /^no_proxy$/i;
/** This computer's own addresses, which a proxy can't reach. */
const OWN_ADDRESSES = ["localhost", "127.0.0.1", "::1"];
/** Proxy rules can come from a script on a network the computer has left. */
const RESOLVE_MS = 2_000;

/** The address of the AI a program asks, by the name its path ends with or passes through. */
export function aiAddressOf(command: string): string {
  for (const part of command.toLowerCase().split(/[\\/]/).reverse()) {
    const name = Object.keys(AI_ADDRESSES).find((each) => part.startsWith(each));
    if (name) return AI_ADDRESSES[name] ?? ANY_AI;
  }
  return ANY_AI;
}

/**
 * The first proxy the answer names, as a variable holds it, or null for a direct connection. A
 * SOCKS proxy is left out: Claude Code doesn't support one.
 */
export function proxyUrlOf(answer: string): string | null {
  const entries = answer.split(";").map((each) => each.trim());
  if (/^DIRECT$/i.test(entries[0] ?? "")) return null;
  for (const entry of entries) {
    const [, kind, host] = /^(PROXY|HTTPS)\s+([\w.\-[\]:]+:\d+)$/i.exec(entry) ?? [];
    if (kind && host) return `${kind.toUpperCase() === "HTTPS" ? "https" : "http"}://${host}`;
  }
  return null;
}

/**
 * `env` with the system's proxy for `command`'s AI. Unchanged where the User set a proxy, or that
 * none is used, in `env` or in the login shell's `own` variables.
 */
export async function withSystemProxy(
  env: Environment,
  command: string,
  resolve: ResolveProxy,
  { own = env, platform = process.platform }: { own?: Environment; platform?: string } = {},
): Promise<Environment> {
  const names = [...Object.keys(env), ...Object.keys(own)];
  if (names.some((name) => PROXY_SET.test(name))) return env;
  const excepted = Object.entries({ ...own, ...env })
    .filter(([name]) => NO_PROXY.test(name))
    .flatMap(([, value]) => value.split(/[\s,]+/))
    .filter(Boolean);
  if (excepted.includes("*")) return env;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((done) => {
    timer = setTimeout(() => done("DIRECT"), RESOLVE_MS);
  });
  const answer = await Promise.race([resolve(aiAddressOf(command)), late])
    .catch((error: unknown) => {
      console.warn(
        `Couldn't read the system's proxy (${error instanceof Error ? error.name : "unknown"}).`,
      );
      return "DIRECT";
    })
    .finally(() => clearTimeout(timer));
  const proxy = proxyUrlOf(answer);
  if (proxy === null) return env;

  const added: Environment = {
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    NO_PROXY: [...new Set([...excepted, ...OWN_ADDRESSES])].join(","),
  };
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !NO_PROXY.test(name)));
  // curl and others read only the lowercase names; Windows holds one variable for both.
  const lower =
    platform === "win32"
      ? {}
      : Object.fromEntries(
          Object.entries(added).map(([name, value]) => [name.toLowerCase(), value]),
        );
  return { ...kept, ...added, ...lower };
}
