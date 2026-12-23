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
/** A company's own gateway, as these programs' variables name it: ANTHROPIC_BASE_URL, OPENAI_API_BASE, OPENAI_HOST. */
const NAMES_ADDRESS =
  /^(?:ANTHROPIC|OPENAI|AZURE_OPENAI|GOOGLE|GEMINI|KIMI|MOONSHOT|QWEN|DASHSCOPE|OPENROUTER|LITELLM)_(?:\w+_)?(?:BASE_URL|API_BASE|ENDPOINT|HOST)$/i;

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

/** Whose variables a program goes by; one that isn't here may use any of them. */
const OWN_VARIABLES: Readonly<Record<string, RegExp>> = {
  "https://api.anthropic.com/": /^ANTHROPIC_/i,
  "https://chatgpt.com/": /^OPENAI_/i,
  "https://generativelanguage.googleapis.com/": /^(?:GOOGLE|GEMINI)_/i,
  "https://api.kimi.com/": /^(?:KIMI|MOONSHOT)_/i,
};

const inSettings = new Map<string, string>();

/** The address the program's own settings name for its AI, as last read; none when they name none. */
export function setAddressInSettings(command: string, address: string | undefined): void {
  if (address) inSettings.set(command, address);
  else inSettings.delete(command);
}

const webAddress = (value: string | undefined): URL | null => {
  const url = value ? URL.parse(value) : null;
  return url && /^https?:$/.test(url.protocol) ? url : null;
};
const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, "");

/** The addresses the program may ask, first the ones it goes by: the User's own, then its AI's. */
function addressesFor(command: string, variables: Environment): URL[] {
  const itsAi = aiAddressOf(command);
  const mine = OWN_VARIABLES[itsAi] ?? NAMES_ADDRESS;
  const named = Object.entries(variables).filter(([name]) => NAMES_ADDRESS.test(name));
  return [
    inSettings.get(command),
    ...named.filter(([name]) => mine.test(name)).map(([, value]) => value),
    itsAi,
    ...named.filter(([name]) => !mine.test(name)).map(([, value]) => value),
  ]
    .map(webAddress)
    .filter((url) => url !== null)
    .filter((url) => !OWN_ADDRESSES.includes(hostOf(url)));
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
 * none is used, in `env` or in the login shell's `own` variables. An address the User named for the
 * AI goes the way the system says for it, and a plain http one, on their own network, directly.
 */
export async function withSystemProxy(
  env: Environment,
  command: string,
  resolve: ResolveProxy,
  { own = env, platform = process.platform }: { own?: Environment; platform?: string } = {},
): Promise<Environment> {
  const variables = { ...own, ...env };
  if (Object.keys(variables).some((name) => PROXY_SET.test(name))) return env;
  const excepted = Object.entries(variables)
    .filter(([name]) => NO_PROXY.test(name))
    .flatMap(([, value]) => value.split(/[\s,]+/))
    .filter(Boolean);
  if (excepted.includes("*")) return env;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((done) => {
    timer = setTimeout(() => done("DIRECT"), RESOLVE_MS);
  });
  const proxyFor = async (address: string): Promise<string | null> => {
    try {
      return proxyUrlOf(await Promise.race([resolve(address), late]));
    } catch (error) {
      console.warn(
        `Couldn't read the system's proxy (${error instanceof Error ? error.name : "unknown"}).`,
      );
      return null;
    }
  };
  const routes = await Promise.all(
    addressesFor(command, variables).map(async (url) => ({
      host: hostOf(url),
      proxy: url.protocol === "https:" ? await proxyFor(url.origin) : null,
    })),
  ).finally(() => clearTimeout(timer));
  const proxy = routes.find((route) => route.proxy !== null)?.proxy;
  if (!proxy) return env;

  const direct = routes.filter((route) => route.proxy === null).map((route) => route.host);
  // No HTTP_PROXY: a plain http address is a model or a tool on the User's own network.
  const added: Environment = {
    HTTPS_PROXY: proxy,
    NO_PROXY: [...new Set([...excepted, ...direct, ...OWN_ADDRESSES])].join(","),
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
