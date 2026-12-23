/**
 * The first run's Your AI list (#3791), as plain data: which AI apps count as found, in which order,
 * which one starts ticked, and when an app the User connected still needs them.
 */
import type {
  AgentClient,
  AgentClientId,
  AgentPairing,
  AgentSetupResult,
} from "../../../../core/api";
import type { Language } from "../../../../core/language";

/** The apps that lead the list when found, in this order; the rest follow in the list's own. */
const FIRST: readonly AgentClientId[] = ["claude-code", "codex", "claude-desktop"];

/** The list shows this many found apps; the rest fold into one row that opens in place. */
export const SHOWN_FIRST = 3;

/**
 * The found apps the list shows: all once opened, else the first few and any other ticked, so an
 * app Connect would connect is never folded out of sight.
 */
export const shownApps = (
  found: readonly AgentClient[],
  ticked: ReadonlySet<string>,
  open: boolean,
): AgentClient[] =>
  open || found.length <= SHOWN_FIRST
    ? [...found]
    : found.filter((client, index) => index < SHOWN_FIRST || ticked.has(client.id));

/**
 * The AI apps on this computer, each once, those that lead first. Claude Code counts as found once
 * its one-press install has put it here, before the list of apps is read again.
 */
export function foundApps(clients: readonly AgentClient[], claudeCodeHere: boolean): AgentClient[] {
  const found = clients
    .filter(
      (client) =>
        client.id !== "other" &&
        (client.installed || (claudeCodeHere && client.id === "claude-code")),
    )
    .map((client) =>
      claudeCodeHere && client.id === "claude-code"
        ? { ...client, installed: true, noteConversationReady: true }
        : client,
    );
  const rank = (client: AgentClient) => {
    const at = FIRST.indexOf(client.id);
    return at === -1 ? FIRST.length : at;
  };
  return found
    .map((client, index) => ({ client, index }))
    .sort((a, b) => rank(a.client) - rank(b.client) || a.index - b.index)
    .map(({ client }) => client);
}

/** An app the User opened, as the list has it now: it may have been installed since. */
export const asListed = (client: AgentClient, all: readonly AgentClient[]): AgentClient =>
  all.find((each) => each.id === client.id) ?? client;

/** The apps that lead Another app… in Chinese (#5055): the ones made for people who can't reach the others. */
const FIRST_IN_CHINESE: readonly AgentClientId[] = ["qwen-code", "kimi-code", "workbuddy"];

/** The apps as Another app… lists them. */
export const anotherApps = (clients: readonly AgentClient[], language: Language): AgentClient[] =>
  language === "zh-CN"
    ? [
        ...FIRST_IN_CHINESE.flatMap((id) => clients.filter((client) => client.id === id)),
        ...clients.filter((client) => !FIRST_IN_CHINESE.includes(client.id)),
      ]
    : [...clients];

/** The apps a step can still connect: found, and not connected already. */
export const notConnected = (
  found: readonly AgentClient[],
  pairings: readonly AgentPairing[],
): AgentClient[] => {
  const inUse = new Set(pairings.map((pairing) => pairing.client));
  return found.filter((client) => !inUse.has(client.id));
};

/**
 * The one app ticked as the step opens: the first found that isn't connected, while none is. With
 * one connected already, the User came back to the step, and nothing is ticked for them.
 */
export function firstTicked(
  found: readonly AgentClient[],
  pairings: readonly AgentPairing[],
): AgentClientId | null {
  if (pairings.length > 0) return null;
  return notConnected(found, pairings)[0]?.id ?? null;
}

/** A small mark for an app until it has its own icon: its name's first letters, two at most. */
export function monogram(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  const [first = "", second] = words;
  const initial = (word: string) => Array.from(word)[0] ?? "";
  const capital = second !== undefined && /^\p{Lu}/u.test(second);
  return `${initial(first)}${capital ? initial(second) : ""}`.toUpperCase();
}

/**
 * Whether a connected app still needs the User: its own app's Install not pressed yet, or a line
 * not yet pasted, until it has first reached IncarnaMind.
 */
export function stillNeedsUser(
  result: AgentSetupResult,
  pairing: Pick<AgentPairing, "id" | "lastUsedAt"> | undefined,
  awaitingInstall: readonly string[],
): boolean {
  if (result.kind === "wrote") return false;
  if (!pairing) return true;
  if (result.kind === "opened" && result.how === "bundle") {
    return awaitingInstall.includes(pairing.id);
  }
  return pairing.lastUsedAt === null;
}

/**
 * Whether a connected command-line AI is already ready for a Note's conversation while its own
 * window still waits for a pasted line or settings (#3968).
 */
export function hasOptionalWindowSetup(
  client: Pick<AgentClient, "noteConversationReady">,
  result: AgentSetupResult,
  pairing: Pick<AgentPairing, "id" | "lastUsedAt"> | undefined,
  awaitingInstall: readonly string[],
): boolean {
  return (
    client.noteConversationReady === true &&
    result.kind === "copy" &&
    stillNeedsUser(result, pairing, awaitingInstall)
  );
}

/** Connected AI program names shown beside the completed Your AI step in the step bar (#822). */
export function connectedAiStepLabel(
  pairings: readonly Pick<AgentPairing, "name">[] | null,
  language: Language,
): string | null {
  if (!pairings || pairings.length === 0) return null;
  const names = [...new Set(pairings.map((each) => each.name.trim()).filter(Boolean))];
  if (names.length === 0) return null;
  return names.join(language === "zh-CN" ? "、" : ", ");
}

/**
 * Whether a connected app still blocks Continue in the Your AI step (#3791, #3968): its setup
 * still needs the User, and it cannot yet run a Note's conversation on this computer.
 */
export function blocksContinue(
  client: Pick<AgentClient, "noteConversationReady">,
  result: AgentSetupResult,
  pairing: Pick<AgentPairing, "id" | "lastUsedAt"> | undefined,
  awaitingInstall: readonly string[],
): boolean {
  return (
    stillNeedsUser(result, pairing, awaitingInstall) &&
    !hasOptionalWindowSetup(client, result, pairing, awaitingInstall)
  );
}
