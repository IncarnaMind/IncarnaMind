/**
 * What became of a request handed to the User's own AI (#3587): one state, read by every place that
 * shows it, the Note's check badge and card. Asked: the request waits for the User to send it in
 * that AI. Working: since the ask, that connection called a Tool about the Note, which the core
 * tells the windows as it records each call, so nothing polls the agent. Quiet: nothing from it for
 * a while, and the words say how to ask again; a later call makes it working again. It ends when
 * what was asked for lands: the check's report, or the change to words the User selected (#3612);
 * a check's ends too once a model is set up. Words to explain land nothing in the Note: that ends
 * at the connection's first call about it, which has the words, as its answer comes in its own app.
 * An Organize's Suggestions land instead (#3610): the Library's top says what came until the User
 * opens the Review.
 *
 * A check IncarnaMind runs on the User's own command-line AI in the background (#3606) is working
 * from the press, never quiet, and ends as the core says the run ended: its marks landed, the User
 * stopped it, or it failed, which the line then says.
 */
import { create } from "zustand";
import {
  type AgentActivity,
  type AgentPairing,
  ASKED_CHECK_MS,
  type AskedCheckEnd,
  type ChatReadiness,
  type OrganizeTarget,
  type OwnAiCheckEnd,
  type OwnAiCheckProblem,
  type OwnAiCheckProgress,
  type OwnAiCheckStarted,
} from "../../core/api";
import { hasListName } from "./components/agents/agentWords";
import { core } from "./core";
import { useT } from "./i18n";
import { noModelSetUp } from "./noModelSetUp";
import { useAppStore } from "./store";

export type AskedFor =
  | { kind: "check"; mindId: string }
  | { kind: "organize"; target: OrganizeTarget }
  | { kind: "change" | "explain"; mindId: string };

export type AskedState = "asked" | "working" | "quiet" | "landed" | "failed";

export interface AgentAsked {
  agent: AgentPairing;
  for: AskedFor;
  /** The request was copied for the User to paste, not typed in the agent's app. */
  copied: boolean;
  state: AskedState;
  /** ISO 8601, UTC: a call before it isn't about this request. */
  at: string;
  /** Whether a call about it came: from then on, any call of that connection says it is still at work. */
  seen: boolean;
  /** An Organize's Documents the agent has read in list_sorting, and those it has answered for. */
  sorting?: { read: readonly string[]; answered: readonly string[] };
  /** IncarnaMind runs it on the agent in the background, and says when it ends (#3606). */
  background?: true;
  /** How many of the sentences that background check judges have a result so far (#3946). */
  progress?: { done: number; total: number };
  /**
   * Why the run didn't finish whole, with versions for one too old or unkept count (#3961);
   * `marked`, some of its marks landed before it stopped (#3955).
   */
  problem?: {
    problem: OwnAiCheckProblem;
    versions?: { found: string; lowest: string };
    count?: number;
    marked?: true;
  };
}

/**
 * How long nothing from the agent reads as quiet: room to switch apps and send the request, and for
 * a model to think between two calls while it writes a long report.
 */
export const QUIET_AFTER_MS = 3 * 60_000;

/** One Organize at a time, said at the Library's top wherever it was asked from. */
const ORGANIZE = "organize";

const keyOf = (asked: AskedFor) =>
  asked.kind === "check"
    ? `mind:${asked.mindId}`
    : asked.kind === "organize"
      ? ORGANIZE
      : `selection:${asked.mindId}`;

export const useAgentAsked = create<{ byKey: Readonly<Record<string, AgentAsked>> }>()(() => ({
  byKey: {},
}));

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const limitTimers = new Map<string, { at: string; timer: ReturnType<typeof setTimeout> }>();
let listening = false;

function put(key: string, asked: AgentAsked | null): void {
  clearTimeout(timers.get(key));
  timers.delete(key);
  const activeLimit =
    asked !== null &&
    asked.for.kind === "check" &&
    !asked.background &&
    !["landed", "failed"].includes(asked.state);
  const existingLimit = limitTimers.get(key);
  if (!activeLimit || (existingLimit && existingLimit.at !== asked.at)) {
    clearTimeout(existingLimit?.timer);
    limitTimers.delete(key);
  }
  useAgentAsked.setState(({ byKey }) => {
    const next = { ...byKey };
    if (asked) next[key] = asked;
    else delete next[key];
    return { byKey: next };
  });
  if (activeLimit && !limitTimers.has(key)) {
    const askedAt = Date.parse(asked.at);
    const delay = Number.isFinite(askedAt)
      ? Math.max(0, askedAt + ASKED_CHECK_MS - Date.now())
      : ASKED_CHECK_MS;
    const at = asked.at;
    limitTimers.set(key, {
      at,
      timer: setTimeout(() => {
        limitTimers.delete(key);
        const now = useAgentAsked.getState().byKey[key];
        if (now && !now.background && now.at === at && !["landed", "failed"].includes(now.state)) {
          put(key, { ...now, state: "failed", problem: { problem: "timeout" } });
        }
      }, delay),
    });
  }
  // A run in the background says itself when it ends: it never reads as quiet.
  if (!asked || asked.background || ["quiet", "landed", "failed"].includes(asked.state)) return;
  timers.set(
    key,
    setTimeout(() => {
      const now = useAgentAsked.getState().byKey[key];
      if (now) put(key, { ...now, state: "quiet" });
    }, QUIET_AFTER_MS),
  );
}

const about = (activity: AgentActivity, asked: AgentAsked): boolean => {
  const what = asked.for;
  if (what.kind === "organize") {
    return activity.tool === "list_sorting" || activity.tool === "propose_sorting";
  }
  return activity.effects.some(
    ({ scope }) => scope.kind === "mind" && scope.mindId === what.mindId,
  );
};

/**
 * For an Organize, its Suggestions came, or the list it read had nothing waiting in it.
 * A link check ends through `agents.askedCheckEnded` once its last batch lands (#3961).
 */
const landed = (activity: AgentActivity, asked: AgentAsked): boolean => {
  if (activity.outcome !== "done") return false;
  if (asked.for.kind === "check") return false;
  if (asked.for.kind === "change")
    return activity.tool === "propose_changes" && about(activity, asked);
  if (asked.for.kind === "explain") return about(activity, asked);
  return (
    activity.tool === "propose_sorting" ||
    (activity.tool === "list_sorting" && activity.documentIds.length === 0)
  );
};

/** What an Organize's agent has read and answered for, with this call. */
function sortedWith(asked: AgentAsked, activity: AgentActivity): AgentAsked {
  if (asked.for.kind !== "organize" || activity.outcome !== "done") return asked;
  const { read = [], answered = [] } = asked.sorting ?? {};
  const add = (ids: readonly string[]) => [...new Set([...ids, ...activity.documentIds])];
  if (activity.tool === "list_sorting") return { ...asked, sorting: { read: add(read), answered } };
  if (activity.tool === "propose_sorting")
    return { ...asked, sorting: { read, answered: add(answered) } };
  return asked;
}

/**
 * An Organize the agent has finished: it answered for every Document it read, a Suggestion or
 * nothing, or what it read held none. The Library can't know when an agent's turn ends, and an
 * agent proposes a page at a time.
 */
export const organizeEnded = (asked: AgentAsked): boolean => {
  if (asked.for.kind !== "organize" || asked.state !== "landed") return false;
  const { read = [], answered = [] } = asked.sorting ?? {};
  return read.every((id) => answered.includes(id));
};

const endListeners = new Set<(asked: AgentAsked) => void>();

/** Hears each Organize of the User's own AI as it ends (`organizeEnded`). */
export function onOrganizeEnded(listener: (asked: AgentAsked) => void): () => void {
  endListeners.add(listener);
  return () => endListeners.delete(listener);
}

function heard(activity: AgentActivity): void {
  for (const [key, before] of Object.entries(useAgentAsked.getState().byKey)) {
    if (
      before.background ||
      before.state === "failed" ||
      activity.pairingId !== before.agent.id ||
      activity.at < before.at
    ) {
      continue;
    }
    const asked = sortedWith(before, activity);
    if (landed(activity, asked)) {
      if (asked.for.kind !== "organize") {
        put(key, null);
        continue;
      }
      const now: AgentAsked = { ...asked, seen: true, state: "landed" };
      put(key, now);
      if (!organizeEnded(before) && organizeEnded(now))
        for (const listener of endListeners) listener(now);
    } else if (
      asked.for.kind === "check" &&
      activity.tool === "report_check" &&
      about(activity, asked) &&
      activity.outcome === "refused" &&
      (activity.problem === "repeated" || activity.problem === "outside-scope")
    ) {
      put(key, {
        ...asked,
        seen: true,
        state: "failed",
        problem: { problem: activity.problem === "outside-scope" ? "beyond-reach" : "failed" },
      });
    } else if (asked.state !== "landed" && (asked.seen || about(activity, asked)))
      put(key, { ...asked, seen: true, state: "working" });
    else if (asked !== before) put(key, asked);
  }
}

const modelSetUp = (readiness: ChatReadiness | null): boolean =>
  readiness !== null && !noModelSetUp(readiness);

/**
 * A check stands asked of the User's own AI only while no model is set up: with one, the Note's
 * own Check runs it, and a report the AI sends after still lands its marks.
 */
function forgetChecks({ chatReadiness }: { chatReadiness: ChatReadiness | null }): void {
  if (!modelSetUp(chatReadiness)) return;
  for (const [key, asked] of Object.entries(useAgentAsked.getState().byKey)) {
    if (asked.for.kind === "check") put(key, null);
  }
}

/** A check run in the background ended: landed or stopped, the line goes; unkept or failed, it says why. */
function ended(end: OwnAiCheckEnd): void {
  const key = keyOf({ kind: "check", mindId: end.mindId });
  const now = useAgentAsked.getState().byKey[key];
  if (!now?.background || now.agent.id !== end.pairingId) return;
  if (end.outcome === "failed") {
    put(key, {
      ...now,
      state: "failed",
      problem: {
        problem: end.problem ?? "failed",
        ...(end.unkept !== undefined && end.unkept > 0 && { count: end.unkept }),
        ...(end.marked && { marked: true }),
      },
    });
    return;
  }
  if (end.outcome === "landed" && end.unkept !== undefined && end.unkept > 0) {
    put(key, {
      ...now,
      state: "failed",
      problem: { problem: "evidence-unkept", count: end.unkept },
    });
    return;
  }
  put(key, null);
}

/** A check asked of the User's AI in its own chat ended: stop showing working (#3961). */
function heardAskedCheckEnded(end: AskedCheckEnd): void {
  const key = keyOf({ kind: "check", mindId: end.mindId });
  const now = useAgentAsked.getState().byKey[key];
  if (!now || now.background || now.agent.id !== end.pairingId) return;
  if (end.reason === "timeout") {
    put(key, { ...now, state: "failed", problem: { problem: "timeout" } });
    return;
  }
  if (end.reason === "refused" && end.cause && end.cause !== "failed") {
    put(key, {
      ...now,
      state: "failed",
      problem: { problem: end.cause },
    });
    return;
  }
  if (end.unkept !== undefined && end.unkept > 0) {
    put(key, {
      ...now,
      state: "failed",
      problem: { problem: "evidence-unkept", count: end.unkept },
    });
    return;
  }
  if (end.reason === "refused") {
    put(key, {
      ...now,
      state: "failed",
      problem: { problem: end.cause ?? "refused" },
    });
    return;
  }
  put(key, null);
}

function progressed({ mindId, pairingId, done, total }: OwnAiCheckProgress): void {
  const key = keyOf({ kind: "check", mindId });
  const now = useAgentAsked.getState().byKey[key];
  if (!now?.background || now.agent.id !== pairingId || now.state !== "working") return;
  put(key, { ...now, progress: { done, total } });
}

/** A background own-AI check started in any window: show it as working with Stop in all windows (#3937). */
export function heardOwnCheckStarted(started: OwnAiCheckStarted): void {
  listen();
  put(keyOf({ kind: "check", mindId: started.mindId }), {
    agent: started.pairing,
    for: { kind: "check", mindId: started.mindId },
    copied: false,
    state: "working",
    at: started.at,
    seen: true,
    background: true,
  });
}

/** Seeds background own-AI checks already running when a window opens (#3937). */
export function hydrateOwnAiChecks(list: readonly OwnAiCheckStarted[]): void {
  for (const each of list) heardOwnCheckStarted(each);
}

function listen(): void {
  if (listening) return;
  listening = true;
  core.on("agents.activity", heard);
  core.on("agents.ownCheckStarted", heardOwnCheckStarted);
  core.on("agents.ownCheck", ended);
  core.on("agents.ownCheckProgress", progressed);
  core.on("agents.askedCheckEnded", heardAskedCheckEnded);
  useAppStore.subscribe(forgetChecks);
}

/** Subscribes at window startup so checks started in another window show here too (#3937). */
export function installAskedAgent(): void {
  listen();
}

/**
 * Checks the Note on the User's own command-line AI in the background, on `pairingId` or the first
 * that can (#3606): true when it started, or when that AI can't run it now and the line says why;
 * false when none can, for the check to ask by the link.
 */
export async function checkInBackground(mindId: string, pairingId?: string): Promise<boolean> {
  const at = new Date().toISOString();
  const started = await core.checkWithOwnAi(mindId, pairingId);
  if (started.kind === "link") return false;
  listen();
  const asked: AgentAsked = {
    agent: started.pairing,
    for: { kind: "check", mindId },
    copied: false,
    state: started.kind === "started" ? "working" : "failed",
    at,
    seen: true,
    background: true,
    ...(started.kind === "problem" && {
      problem: {
        problem: started.problem,
        ...(started.versions && { versions: started.versions }),
      },
    }),
  };
  put(keyOf(asked.for), asked);
  return true;
}

/** Stops the check running in the background on the Note, if one is: nothing of it lands. */
export const stopBackgroundCheck = (mindId: string): Promise<void> => core.stopOwnAiCheck(mindId);

/** The request went to `agent`: the place it is about says so from now. */
export function rememberAsked(
  agent: AgentPairing,
  asked: AskedFor,
  { copied, at }: { copied: boolean; at: string },
): void {
  listen();
  if (asked.kind === "check" && modelSetUp(useAppStore.getState().chatReadiness)) return;
  put(keyOf(asked), { agent, for: asked, copied, state: "asked", at, seen: false });
}

/** Whether the User's own AI is asked to check this Note now, which its card's line says. */
export const checkAsked = (mindId: string): boolean =>
  useAgentAsked.getState().byKey[keyOf({ kind: "check", mindId })] !== undefined;

/** Another check of the Note took its place, such as one run by a model set up since. */
export function forgetAsked(asked: AskedFor): void {
  if (useAgentAsked.getState().byKey[keyOf(asked)]) put(keyOf(asked), null);
}

/** The Organize asked of the User's own AI, while the Library's top says it. */
export const useOrganizeAsked = (): AgentAsked | undefined =>
  useAgentAsked((state) => state.byKey[ORGANIZE]);

/** The User looked at what an Organize brought: from now on the Library's top counts it as any other. */
export function organizeSeen(): void {
  if (useAgentAsked.getState().byKey[ORGANIZE]?.state === "landed") put(ORGANIZE, null);
}

/**
 * What a line calls the agent asked: its connection's name, but Codex for a check run in the
 * background on a connection still named "ChatGPT app and Codex", which ran the command line (#3639).
 */
export const runnerName = (asked: Pick<AgentAsked, "agent" | "background">): string =>
  asked.background && asked.agent.client === "codex" && hasListName(asked.agent)
    ? "Codex"
    : asked.agent.name;

const WORKING = {
  check: "agents.asked.checking",
  organize: "agents.asked.organizing",
  change: "agents.asked.changing",
  explain: "agents.asked.changing",
} as const;

/**
 * Translation key for a background check problem, accounting for per-client sign-in vs. API-key
 * wording (Gemini CLI and Qwen Code never prompt to sign in; ADR-0026, ADR-0037) and counts.
 */
export function ownCheckProblemKey(
  problem: NonNullable<AgentAsked["problem"]>["problem"],
  client: string | null,
  options: { background?: boolean; count?: number } = {},
) {
  const { background = true, count } = options;
  const sealedApiKeyClient = client === "gemini-cli" || client === "qwen-code";
  if (problem === "signed-out") {
    if (sealedApiKeyClient) return "agents.ownCheck.problem.signed-out.apiKey" as const;
    if (client !== "claude-code") return "agents.ownCheck.problem.signed-out.other" as const;
  }
  if (problem === "service" && sealedApiKeyClient) {
    return "agents.ownCheck.problem.service.apiKey" as const;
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

/**
 * What was asked of the User's own AI about this Note or Document, and what it says now: `words`
 * for a line, `short` for the check badge, which shares its row with the Ask pill; null for nothing,
 * and for an Organize whose Suggestions landed, which the Library's top says from them.
 */
export function useAskedAgent(
  asked: AskedFor | null,
): { asked: AgentAsked; words: string; short: string } | null {
  const t = useT();
  const key = asked ? keyOf(asked) : null;
  const now = useAgentAsked((state) => (key === null ? undefined : state.byKey[key]));
  if (!now || now.state === "landed") return null;
  const agent = runnerName(now);
  const problem = now.problem?.problem ?? "failed";
  const count = now.problem?.count;
  const problemKey = ownCheckProblemKey(problem, now.agent.client, {
    background: now.background,
    ...(count !== undefined && { count }),
  });
  const why =
    now.state === "failed"
      ? t(problemKey, {
          agent,
          found: now.problem?.versions?.found ?? "",
          lowest: now.problem?.versions?.lowest ?? "",
          ...(count !== undefined && { count: String(count) }),
        })
      : "";
  const words =
    now.state === "failed"
      ? now.problem?.marked
        ? t("agents.ownCheck.marksStay", { why })
        : why
      : now.state === "asked"
        ? t(now.copied ? "agents.asked.copied" : "agents.asked.opened", { agent })
        : now.state === "working"
          ? t(WORKING[now.for.kind], { agent })
          : t("agents.asked.quiet", { agent });
  const short =
    now.state === "failed" && (problem === "evidence-unkept" || problem === "partly-checked")
      ? t("agents.asked.short.unkept")
      : t(`agents.asked.short.${now.state}`, { agent });
  return { asked: now, words, short };
}
