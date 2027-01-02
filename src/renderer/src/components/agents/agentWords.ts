/**
 * Words for Settings → AI (#351), shared by its parts: an agent's name, how
 * it is set up, what came of setting it up, and a call in its activity list,
 * all in plain words (no "MCP", "stdio" or "token" outside the details).
 */
import {
  AGENT_CLIENT_IDS,
  type AgentActivity,
  type AgentClient,
  type AgentClientId,
  type AgentPairing,
  type AgentSetupResult,
  type OwnAiCheckProblem,
} from "../../../../core/api";
import type { Language } from "../../../../core/language";
import { clientInSentence, clientTitle } from "../../../../shared/agentNames";
import { formatDateTime } from "../../../../shared/dates";
import { type MessageKey, type MessageParams, translate } from "../../../../shared/i18n";
import { unitsOf } from "../../../../shared/i18n/join";
import { describeError } from "../../errors";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** An agent's name: its own, or "Other agent". */
export const clientName = (client: Pick<AgentClient, "id" | "name">, t: Translate) =>
  clientTitle(client, t);

/**
 * What a sentence calls a connected agent: its name, or, while it still has the
 * name the list gave it, the words a sentence can hold ("your agent").
 */
export function pairingInSentence(
  pairing: Pick<AgentPairing, "name" | "client">,
  t: Translate,
): string {
  const client = pairing.client === "other" || pairing.client === "codex" ? pairing.client : null;
  if (client === null) return pairing.name;
  return hasListName(pairing) ? clientInSentence({ id: client, name: "" }, t) : pairing.name;
}

/** The list's earlier names for an agent, which connections made then still carry (#3767). */
const EARLIER_LIST_NAMES: Readonly<Partial<Record<string, readonly string[]>>> = {
  codex: ["ChatGPT app and Codex", "ChatGPT 应用和 Codex"],
};

/** Whether a connection still has the name the list gave it ("ChatGPT 2"), in either language. */
export function hasListName(pairing: Pick<AgentPairing, "name" | "client">): boolean {
  const client = pairing.client === "other" || pairing.client === "codex" ? pairing.client : null;
  if (client === null) return false;
  const listNames = [
    ...(["en", "zh-CN"] as const).map((language) =>
      translate(language, client === "other" ? "agents.client.other" : "agents.client.codex"),
    ),
    ...(EARLIER_LIST_NAMES[client] ?? []),
  ];
  return listNames.some((listName) => {
    const rest = pairing.name.slice(listName.length);
    return pairing.name.startsWith(listName) && (rest === "" || /^ \d+$/.test(rest));
  });
}

/** What an agent's row says it reads: its Folders by name, or that it reads none yet. */
export const readsLine = (names: readonly string[], t: Translate, language: Language): string =>
  names.length > 0
    ? t("agents.pairing.reads", { folders: unitsOf(names, language) })
    : t("agents.pairing.readsNothing");

interface PasteWordsEntry {
  key: MessageKey;
  /** False when the agent's own copy line already stands alone without a "Copied." prefix. */
  copiedPrefix?: false;
}

/**
 * Where each agent that takes settings by hand has the User put them (#3374), in its own
 * screen's words, from its documentation (src/core/agents/clients.ts).
 */
const PASTE_WORDS: Partial<Record<AgentClientId, PasteWordsEntry>> = {
  devin: { key: "agents.done.paste.devin" },
  zed: { key: "agents.done.paste.zed" },
  trae: { key: "agents.done.paste.trae" },
  qoder: { key: "agents.done.paste.qoder" },
  codebuddy: { key: "agents.done.paste.codebuddy" },
  "minimax-code": { key: "agents.done.paste.minimax-code" },
  "kilo-code": { key: "agents.done.paste.kilo-code", copiedPrefix: false },
  goose: { key: "agents.done.paste.goose", copiedPrefix: false },
};

const pasteWords = (client: string | null): PasteWordsEntry | null =>
  client !== null && Object.hasOwn(PASTE_WORDS, client)
    ? (PASTE_WORDS[client as AgentClientId] ?? null)
    : null;

/** Whether the agent's screen asks for the command, arguments and environment one by one. */
export const takesParts = (client: string | null) =>
  client === "other" || client === "kilo-code" || client === "goose";

/** How connecting an agent goes, in a line under its name. */
export function setupWords(client: AgentClient, t: Translate): string {
  const agent = clientInSentence(client, t);
  switch (client.setup) {
    case "bundle":
      return t("agents.setup.bundle");
    case "link":
      return t("agents.setup.link", { agent });
    case "file":
      return t("agents.setup.file", { agent });
    case "command":
      return t("agents.setup.command");
    case "manual":
      if (client.id === "other") return t("agents.setup.other");
      return t(takesParts(client.id) ? "agents.setup.parts" : "agents.setup.paste", { agent });
  }
}

/** What an agent is, in a line under its name. */
export function kindWords(
  client: Pick<AgentClient, "id" | "chat" | "name" | "sealedCheckBlocked">,
  t: Translate,
): string {
  if (client.sealedCheckBlocked === "managed-settings") {
    return t("agents.connect.background.managedSettings", { agent: clientInSentence(client, t) });
  }
  if (client.id === "other") return t("agents.kind.other");
  if (client.id === "codex") return t("agents.kind.codex");
  return t(client.chat ? "agents.kind.chat" : "agents.kind.code");
}

/** What came of setting an agent up, as one line. Pass `copied: false` when the text wasn't put on the clipboard. */
export function doneWords(
  result: AgentSetupResult,
  pairing: Pick<AgentPairing, "name" | "client">,
  t: Translate,
  { copied = true }: { copied?: boolean } = {},
): string {
  const agent = pairingInSentence(pairing, t);
  switch (result.kind) {
    case "opened":
      return result.how === "bundle" ? t("agents.done.bundle") : t("agents.done.link", { agent });
    case "wrote":
      return t(pairing.client === "codex" ? "agents.done.wrote.codex" : "agents.done.wrote", {
        agent,
      });
    case "copy": {
      if (result.path) {
        if (result.how === "command") {
          return t(
            copied ? "agents.done.unreadable.command" : "agents.done.unreadable.command.manual",
            { agent },
          );
        }
        return t(copied ? "agents.done.unreadable" : "agents.done.unreadable.manual", {
          agent,
          path: result.path,
        });
      }
      const entry = pasteWords(pairing.client);
      const instruction =
        result.how === "command"
          ? t("agents.done.command")
          : pairing.client === "other"
            ? t("agents.done.settings.other")
            : t(entry?.key ?? "agents.done.settings", { agent });
      return copied && entry?.copiedPrefix !== false
        ? t("agents.done.copied", { instruction })
        : instruction;
    }
  }
}

/**
 * Plain words in the interface language for a setup failure outside the paste fallback (#3644):
 * uses the core's translated wording or known system failure sentence, never an untranslated raw
 * system error line, and logs unexpected errors for debugging.
 */
export function setupProblem(error: unknown, t: Translate): string {
  const { wording, reason, log } = describeError(error);
  if (wording) return t(wording.key, wording.values);
  if (reason) return t(reason);
  console.error("Agent setup failed:", log);
  return t("agents.setup.failed");
}

/** A call in the activity list: what it did, and how many results, or why it didn't. */
export function activityWords(activity: AgentActivity, t: Translate): string {
  if (activity.problem === "files-clear-failed") {
    const path = activity.summary.trim();
    return path
      ? t("agents.activity.filesClearFailed.at", { path })
      : t("agents.activity.filesClearFailed");
  }
  const text =
    activity.summary ||
    (activity.effects.some((effect) => effect.scope.kind === "mind") ? t("mind.deleted") : "");
  if (activity.tool === null) {
    const reason = t(`agents.reason.${activity.problem ?? "failed"}`);
    return t("agents.activity.failed", { reason });
  }
  // Changes to a note the agent wrote apply at once, and count none waiting (#3371).
  const applied =
    activity.tool === "propose_changes" && activity.outcome === "done" && activity.count === null;
  if (applied) return t("agents.activity.changed", { text });
  const what =
    activity.tool === "create_mind" && activity.outcome !== "done"
      ? t("agents.activity.create_mind.failed", { text })
      : activity.tool === "read_request" && text === ""
        ? t("agents.activity.read_request.none")
        : t(`agents.activity.${activity.tool}`, { text });
  if (activity.outcome !== "done") {
    if (activity.writeProblem)
      return `${what} · ${t(`noteColumn.writeProblem.${activity.writeProblem}`)}`;
    const reason = t(`agents.reason.${activity.problem ?? "failed"}`);
    return `${what} · ${t(
      activity.outcome === "refused" ? "agents.activity.refused" : "agents.activity.failed",
      { reason },
    )}`;
  }
  if (
    activity.count === null ||
    activity.tool === "show_citation" ||
    activity.tool === "create_mind" ||
    activity.tool === "read_request"
  ) {
    return what;
  }
  const counted =
    activity.tool === "propose_changes" ? "agents.activity.changes" : "agents.activity.count";
  const count = t(activity.count === 1 ? `${counted}.one` : `${counted}.other`, {
    count: activity.count,
  });
  return `${what} · ${count}`;
}

/** A time, as the activity list and "Last used" show it. */
export const timeWords = (at: string, language: Language) => formatDateTime(at, language);

/** Where the step-by-step help for an agent is: the setup notes, in the interface language. */
export const helpUrl = (client: AgentClientId | string, language: Language) =>
  `https://github.com/IncarnaMind/IncarnaMind/blob/main/docs/${
    language === "zh-CN" ? "agents.zh-CN.md" : "agents.md"
  }#${(AGENT_CLIENT_IDS as readonly string[]).includes(client) ? client : "other"}`;

/** A file's or a Canvas's words for a problem whose words for a Note say "this note" (#4244). */
const ITEM_KEYS = new Map<MessageKey, MessageKey>(
  (
    [
      "access",
      "beyond-reach",
      "changed",
      "check-unsupported",
      "isolation.sealed",
      "managed-settings",
      "newer-version",
      "no-marks",
      "service.apiKey",
      "signed-out.apiKey",
    ] as const
  ).map((each) => [`agents.ownCheck.problem.${each}`, `agents.ownCheck.problem.${each}.item`]),
);

/**
 * Translation key for a background check problem, accounting for per-client sign-in vs. API-key
 * wording (Qwen Code never prompts to sign in; ADR-0026, ADR-0037) and counts; with `item`, for a
 * file's or a Canvas's check, which is no note.
 */
export function ownCheckProblemKey(
  problem: OwnAiCheckProblem | "unavailable",
  client: string | null,
  options: { background?: boolean; count?: number; item?: boolean } = {},
): MessageKey {
  const key = noteProblemKey(problem, client, options);
  return (options.item && ITEM_KEYS.get(key)) || key;
}

function noteProblemKey(
  problem: OwnAiCheckProblem | "unavailable",
  client: string | null,
  options: { background?: boolean; count?: number },
) {
  const { background = true, count } = options;
  const sealedApiKeyClient = client === "qwen-code";
  const sealedAcpClient = client === "qwen-code" || client === "opencode";
  if (problem === "missing") return "noteAsk.problem.missing" as const;
  if (problem === "plan-limit" && client !== null && client !== "claude-code") {
    return "agents.ownCheck.problem.plan-limit.other" as const;
  }
  if (problem === "no-documents") return "checks.problem.no-documents.all" as const;
  if (problem === "signed-out") {
    if (sealedApiKeyClient) {
      return background
        ? ("agents.ownCheck.problem.signed-out.apiKey" as const)
        : ("agents.asked.problem.signed-out.apiKey" as const);
    }
    if (client !== "claude-code") return "agents.ownCheck.problem.signed-out.other" as const;
  }
  if (problem === "service" && sealedAcpClient) {
    return background
      ? ("agents.ownCheck.problem.service.apiKey" as const)
      : ("agents.ownCheck.problem.failed" as const);
  }
  if (problem === "isolation" && sealedAcpClient) {
    return background
      ? ("agents.ownCheck.problem.isolation.sealed" as const)
      : ("agents.asked.problem.isolation.apiKey" as const);
  }
  if (problem === "timeout" && !background) return "agents.asked.problem.timeout" as const;
  if ((problem === "evidence-unkept" || problem === "partly-checked") && count === 1) {
    return `agents.ownCheck.problem.${problem}.one` as const;
  }
  if (
    (problem === "evidence-unkept" || problem === "partly-checked") &&
    count !== undefined &&
    count > 1
  ) {
    return `agents.ownCheck.problem.${problem}.many` as const;
  }
  return `agents.ownCheck.problem.${problem}` as const;
}
