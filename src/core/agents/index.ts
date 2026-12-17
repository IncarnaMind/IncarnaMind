/**
 * Outside agents (#351, experimental): AI agents the User runs themselves,
 * such as Claude Code or Codex, that use IncarnaMind as an MCP server (ADR-0013,
 * addendum of 2026-10-11). Each is a pairing the User makes: a name, the
 * Folders it may read (none until the User picks some; Not in a Folder, and all
 * of the User's Documents and Notes (#3544), are entries of the list, as
 * `NOT_IN_A_FOLDER_ID` and `ALL_SHARED_ID`, so storing them needs no
 * migration, and an older version drops them as Folders that don't exist),
 * its own consent (the "agents" data flow, one service per pairing) and a
 * token only it holds, kept by ../secrets. Off by default: nothing listens
 * until the User turns it on, and Local mode pauses every pairing, because
 * an agent sends what it reads to a model IncarnaMind can't see.
 *
 * Calls arrive through the shim on the socket (./socket, ./mcp) and go
 * through one interface (./access), which checks the pairing at every call
 * and keeps each call for the pairing's activity list. Unpairing deletes the
 * token, closes the pairing's connections and revokes its consent at once.
 * The token is never logged, stored in the database or shown in the activity.
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Socket } from "node:net";
import { dirname } from "node:path";
import {
  AGENT_SOCKET_ENV,
  AGENT_TOKEN_ENV,
  clientProofInput,
  HOSTED_SESSION_ARG,
  keyIdInput,
  serverProofInput,
} from "../../shared/agentSocket";
import type { AgentPeerProcess, HostedDescendantResult, Logger } from "../adapters";
import type { CheckShare } from "../answers/checks/judgedOutside";
import {
  AGENT_TOOLS,
  type AgentActivity,
  type AgentClientId,
  type AgentLaunch,
  type AgentPairing,
  type AgentProblem,
  type AgentRequest,
  type AgentSettings,
  type AgentToolName,
  ALL_SHARED_ID,
  type AskedCheckEnd,
  type Citation,
  type ConnectedAgent,
  type DataKind,
  type Effect,
  type ExternalService,
  type HandedFile,
  NOT_IN_A_FOLDER_ID,
  type NoteCitation,
} from "../api";
import type { Consent, ReplacedDecision } from "../consent";
import { InvalidInputError, isRecord, NotFoundError } from "../errors";
import { checkRunFields, type OutsideAiUsageTracker } from "../ownAiUsage";
import { earliestRestorable } from "../recentlyDeleted";
import type { Secrets } from "../secrets";
import type { Database } from "../storage";
import type { AiRequestPlace, UsageEventFields } from "../usageEvents";
import {
  type AdmittedPairing,
  type AgentAccess,
  type AgentAccessDeps,
  type AgentNoteFolderParts,
  type AgentReadNamedRef,
  AgentRefusedError,
  createAgentAccess,
  createCheckRuns,
  deckReachedByPairing,
  documentsForPairing,
  documentsReadBy,
  forgetTold,
  type Lent,
  lentExamples,
  type PersistedReplyCitations,
  pairingReaches,
  reachedFolders,
} from "./access";
import {
  type AgentToolsListOutcome,
  clientAcceptsDiscoverAsReady,
  createFencedGrantReadiness,
} from "./agentTransport";
import {
  CHECK_RUN_TOOLS,
  type CheckRun,
  type ConversationRun,
  createAskedChecks,
  type RunCall,
  type RunGrant,
  replyTargetId,
} from "./askedChecks";
import { createAgentCitations } from "./citations";
import { clientDefinition, isNoteConversationClient, NOTE_CONVERSATION_CLIENTS } from "./clients";
import {
  conversationLeaseFileOptions,
  createConversationFilesAgentHelpers,
} from "./conversationFilesReach";
import { createConversationLease } from "./conversationLease";
import { pickUniquePairingName, renameCustomPairing } from "./customAcpCore";
import { createHandOverTurns } from "./handedFiles";
import { trimIncompleteCitationTail } from "./inlineCitations";
import type { AgentChallengeSession, OpenedAgentConnection, ServedConnection } from "./mcp";
import { readableTagIds } from "./noteScopeReach";
import { createPassageCiteRegistry } from "./passageCites";
import { prepareCheckTaskOn, prepareMeetingTranscriptOn } from "./preloadMeetingTranscript";
import { createAgentRequests, type KeptRequest } from "./requests";
import { partBoundFor, resultBoundFor, transcriptPreloadBytesFor } from "./resultBound";
import {
  AgentEndpointError,
  type AgentListener,
  isSocketPathUsable,
  isWindowsPipe,
  listenForAgents,
} from "./socket";
import { openGuardedStanding } from "./turnGatedAccess";
import { createAgentWorkings } from "./workings";

export { type AgentAccess, AgentRefusedError } from "./access";
export { agentSocketPath, isSocketPathUsable, MAX_SOCKET_PATH_BYTES } from "./socket";

/** What the "agents" flow sends to a paired agent. */
export const AGENT_FLOW_SENDS: readonly DataKind[] = ["scoped-passages", "scoped-minds", "answers"];

/**
 * What the "hosted-agents" flow sends when IncarnaMind starts the User's own command-line AI for a
 * check they pressed (ADR-0032): what that agent may read already, the Note's sentences and the
 * Passages its Tools give.
 */
export const HOSTED_CHECK_SENDS: readonly DataKind[] = ["scoped-passages", "scoped-minds"];

/**
 * And for a request typed at a Note's foot (ADR-0034): its words and the words selected, and what
 * the agent adds of the User's by its own setup, since it runs with its own abilities there
 * (#3653). A User who allowed less is asked once more, at their next request.
 */
export const HOSTED_FLOW_SENDS: readonly DataKind[] = [
  ...HOSTED_CHECK_SENDS,
  "note-requests",
  "selection",
  "own-ai-context",
];

/** The agents IncarnaMind can start in the background, by the client their pairing was set up for. */
export const HOSTED_CLIENTS: readonly string[] = NOTE_CONVERSATION_CLIENTS;

/** Agents whose connect sheet agrees to running them in the background at connect time. */
const HOSTED_ON_CONNECT: readonly string[] = ["claude-code", "codex"];

/**
 * What connecting each of them agrees to, by the line its connect sheet shows: Codex's names the
 * check alone, so a request typed at a Note's foot still asks (#3639).
 */
const HOSTED_UNNAMED: Readonly<Record<string, readonly DataKind[]>> = {
  codex: ["note-requests", "selection", "own-ai-context"],
};

/** The device setting that turns connecting agents on. */
const ENABLED_KEY = "agentsEnabled";
/** The device setting remembering pairings that last connected with a legacy v1 shim (ADR-0036). */
const LEGACY_SHIMS_KEY = "agentLegacyShims";
/** The device setting remembering pairings created only by ticking a program (no external setup). */
const TICKED_ONLY_KEY = "agentTickedOnly";
/** Each pairing's token, in ../secrets. */
const secretName = (pairingId: string) => `agent-pairing:${pairingId}`;
/** How a pairing is named as a service of the "agents" and "hosted-agents" data flows. */
export const serviceOf = (pairing: { id: string; name: string }): ExternalService => ({
  id: `agent:${pairing.id}`,
  name: pairing.name,
});
/**
 * A pairing as its flows' service: with the client it was set up for, so its consent and
 * Settings › Privacy, which shows its flows together, say what that agent does (#3639, #3653).
 */
export const agentServiceOf = (pairing: {
  id: string;
  name: string;
  client: string | null;
}): ExternalService => ({
  ...serviceOf(pairing),
  ...(pairing.client && { agentClient: pairing.client }),
});
/** The activity kept per pairing; older calls go. */
const ACTIVITY_KEPT = 500;
/** How often a pairing's "last used" time is written while it keeps calling. */
const LAST_USED_EVERY_MS = 60_000;
const MAX_NAME_CHARS = 80;

/** What setting an agent up left waiting for its pairing: told when the pairing's agent connects or the pairing goes. */
export interface PairingEvents {
  /** The pairing's agent reached IncarnaMind's server, as it does at every start. */
  connected(pairingId: string): void;
  /** Waited for: the pairing's disconnect is done once it has returned. */
  disconnected(pairingId: string, options?: { keepConversations?: boolean }): Promise<void>;
}

/** What `connectAgain` changed on a connection, for `putBack` to take back. */
export interface ConnectedBefore {
  folderIds: string[];
  propose: boolean;
  /** Its token was renewed: the one before works nowhere now. */
  renewed: boolean;
  /** The decisions on its data flows the press replaced. */
  consents: readonly ReplacedDecision[];
}

/** How an agent starts the shim: the command and arguments for its MCP settings. */
export interface AgentLauncher {
  command: string;
  args: string[];
  /** Set for the shim besides the pairing's own, e.g. `ELECTRON_RUN_AS_NODE`. */
  env?: Record<string, string>;
}

export interface AgentsOptions {
  offered: boolean;
  log: Logger;
  db: Database;
  now(): string;
  clock(): number;
  secrets: Pick<Secrets, "set" | "tryGet" | "delete">;
  consent: Pick<
    Consent,
    "status" | "allows" | "choose" | "putBack" | "revoke" | "takenBack" | "registry"
  >;
  readValue(key: string): unknown;
  writeValue(key: string, value: unknown): void;
  /** Local mode is on: every pairing is paused. */
  localOnly(): boolean;
  /** Whether IncarnaMind has an AI model of its own ready now; `ask` and `check_mind` can only refuse without one. */
  modelReady(): Promise<boolean>;
  /** Where the shim reaches the app (see ./socket). */
  socketPath: string;
  launcher: AgentLauncher;
  isHostedDescendant?: ((peer: AgentPeerProcess) => Promise<HostedDescendantResult>) | undefined;
  /** This build's version, as the server names itself to agents. */
  version: string;
  /** Hand reachable Documents and other Notes to a Note conversation as files in `library/` (#4392). */
  conversationFiles?: boolean;
  /** What the calls read (see ./access). */
  access: Omit<
    AgentAccessDeps,
    | "admit"
    | "reachOf"
    | "record"
    | "notesWrittenSince"
    | "checkRuns"
    | "workings"
    | "handOverTurns"
    | "versions"
    | "citations"
    | "requests"
    | "askedChecks"
    | "clock"
    | "now"
    | "newId"
    | "reportError"
    | "doneSince"
  >;
  /** Whether this agent's Skill is IncarnaMind's current text, or out of date because the User changed it (see ./skillFiles). */
  skillState(client: string | null): { installed: boolean; outOfDate: boolean };
  changed(settings: AgentSettings): void;
  called(activity: AgentActivity): void;
  /** A request to the User's own AI was made or read (#3419). */
  requested(request: AgentRequest): void;
  /** A check the User asked of their AI in its own chat ended (#3961). */
  askedCheckEnded?(end: AskedCheckEnd): void;
  /** Tracks outside-agent requests and checks for `ai_request_ended` and `check_run` (#4048). */
  outsideUsage?: OutsideAiUsageTracker;
  /** Records a new file or version handed over through `hand_over_file` (#4048). */
  onHandedFile?(kind: HandedFile["kind"], from: AiRequestPlace): void;
  /** Records a settled `check_mind` run triggered by an agent (#4048). */
  onOutsideMindCheck?(fields: UsageEventFields<"check_run">): void;
  /** Records a landed change that came from "Ask your AI to fix" (#4048). */
  onFixAskLanded?(requestId: string): void;
  reportError(error: unknown): void;
}

interface PairingRow {
  id: string;
  name: string;
  folder_ids: string;
  client: string | null;
  propose: number;
  share_tag_names: number;
  last_used_at: string | null;
  created_at: string;
}

interface ActivityRow {
  id: string;
  pairing_id: string;
  tool: string;
  summary: string;
  outcome: string;
  problem: string | null;
  write_problem: AgentActivity["writeProblem"] | null;
  result_count: number | null;
  document_ids: string;
  effects: string;
  duration_ms: number;
  request_id: string | null;
  created_at: string;
}

function parseList<T>(json: string): T[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

const toPairing = (row: PairingRow): AgentPairing => ({
  id: row.id,
  name: row.name,
  folderIds: parseList<string>(row.folder_ids).filter((id) => typeof id === "string"),
  client: row.client,
  propose: row.propose === 1,
  ...(row.share_tag_names === 0 && { tagNamesNotShared: true }),
  lastUsedAt: row.last_used_at,
  createdAt: row.created_at,
});

const isTool = (tool: string): tool is AgentToolName =>
  (AGENT_TOOLS as readonly string[]).includes(tool);

const toActivity = (row: ActivityRow, request: string | null): AgentActivity => ({
  id: row.id,
  pairingId: row.pairing_id,
  tool: row.tool === "" ? null : isTool(row.tool) ? row.tool : "search",
  summary: row.summary,
  outcome: row.outcome === "refused" || row.outcome === "failed" ? row.outcome : "done",
  problem: (row.problem as AgentProblem | null) ?? null,
  ...(row.write_problem && { writeProblem: row.write_problem }),
  count: row.result_count,
  request,
  documentIds: parseList<string>(row.document_ids),
  effects: parseList<Effect>(row.effects),
  durationMs: row.duration_ms,
  at: row.created_at,
});

/** A request as the windows see it: its text is the agent's to read. */
const shownRequest = (kept: KeptRequest): AgentRequest => ({
  id: kept.id,
  pairingId: kept.pairingId,
  mindId: kept.mindId,
  sentences: kept.sentences,
  createdAt: kept.createdAt,
  readAt: kept.readAt,
});

const digest = (token: string) => createHash("sha256").update(token).digest();
const keyIdOf = (token: string) =>
  createHash("sha256").update(keyIdInput(token)).digest("hex").slice(0, 16);
const hmacHex = (token: string, input: string) =>
  createHmac("sha256", token).update(input).digest("hex");
const equalHex = (a: string, b: string) => {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
};

export function createAgents(options: AgentsOptions) {
  const { db } = options;
  const citations = createAgentCitations(db, options.now);
  const requests = createAgentRequests(db, options.now, randomUUID);
  const askedChecks = createAskedChecks(
    options.now,
    (end) => {
      options.outsideUsage?.onAskedCheckEnded(end.pairingId, end.mindId, end.reason, end.unkept);
      options.askedCheckEnded?.(end);
    },
    options.access.finalizeUnkept
      ? (mindId, runPrefix) => {
          try {
            return options.access.finalizeUnkept?.(mindId, undefined, runPrefix) ?? 0;
          } catch (error) {
            options.reportError(error);
            return 0;
          }
        }
      : undefined,
  );
  /** Tokens read from ../secrets, by pairing, so a connection needn't read the keychain. */
  const tokens = new Map<string, string>();
  /** The connections being served, by pairing (null: a token that belongs to none). */
  const connections = new Map<string | null, Set<ServedConnection>>();
  /** When each pairing's "last used" time was last written. */
  const lastWritten = new Map<string, number>();
  let listener: AgentListener | null = null;
  let listenProblem: "too-long" | "untrusted" | "unavailable" | null = null;
  let listenProblemPath: string | null = null;
  const readLegacyShims = (): Set<string> => {
    const raw = options.readValue(LEGACY_SHIMS_KEY);
    return new Set(
      Array.isArray(raw) ? raw.filter((each): each is string => typeof each === "string") : [],
    );
  };
  const legacyShims = readLegacyShims();
  const saveLegacyShims = () => {
    options.writeValue(LEGACY_SHIMS_KEY, [...legacyShims]);
  };
  const readTickedOnly = (): Set<string> => {
    const raw = options.readValue(TICKED_ONLY_KEY);
    return new Set(
      Array.isArray(raw) ? raw.filter((each): each is string => typeof each === "string") : [],
    );
  };
  const tickedOnly = readTickedOnly();
  const saveTickedOnly = () => {
    options.writeValue(TICKED_ONLY_KEY, [...tickedOnly]);
  };
  const markTickedOnly = (pairingId: string, value: boolean) => {
    const had = tickedOnly.has(pairingId);
    if (value && !had) {
      tickedOnly.add(pairingId);
      saveTickedOnly();
    } else if (!value && had) {
      tickedOnly.delete(pairingId);
      saveTickedOnly();
    }
  };
  const markHandshakeVersion = (pairingId: string, version: 1 | 2) => {
    const had = legacyShims.has(pairingId);
    if (version === 1 && !had) {
      legacyShims.add(pairingId);
      saveLegacyShims();
    } else if (version === 2 && had) {
      legacyShims.delete(pairingId);
      saveLegacyShims();
    }
  };
  /** Starting and stopping the listener, one after another, so two quick toggles can't race. */
  let listening: Promise<void> = Promise.resolve();
  /** Per-program queue for `setOwnAiProgram` so overlapping tick/untick calls never race. */
  const programQueues = new Map<AgentClientId, Promise<unknown>>();
  let closed = false;
  const closing = new AbortController();
  let mcp: Promise<typeof import("./mcp")> | null = null;

  const watchers = new Set<PairingEvents>();

  const turnedOn = () => options.readValue(ENABLED_KEY) === true;
  const enabled = () => options.offered && turnedOn();
  const hasHostedProgram = () =>
    options.offered &&
    livePairings().some(
      (each) =>
        each.client !== null &&
        isNoteConversationClient(each.client) &&
        options.consent.allows("hosted-agents", serviceOf(each)),
    );
  const shouldListen = () => enabled() || hasHostedProgram();
  const say = options.access.say;

  const livePairings = () =>
    db
      .all<PairingRow>(
        `SELECT id, name, folder_ids, client, propose, share_tag_names, last_used_at, created_at FROM agent_pairings
         WHERE deleted_at IS NULL ORDER BY created_at, rowid`,
      )
      .map(toPairing);

  const findPairing = (pairingId: string): AgentPairing | null => {
    const row = db.get<PairingRow>(
      `SELECT id, name, folder_ids, client, propose, share_tag_names, last_used_at, created_at FROM agent_pairings
       WHERE id = ? AND deleted_at IS NULL`,
      [pairingId],
    );
    return row ? toPairing(row) : null;
  };

  const createdPaths = (pairingId: string): string[] => {
    const row = db.get<{ created_paths: string }>(
      "SELECT created_paths FROM agent_pairings WHERE id = ?",
      [pairingId],
    );
    return parseList<string>(row?.created_paths ?? "[]").filter((each) => typeof each === "string");
  };

  const requirePairing = (pairingId: unknown): AgentPairing => {
    if (typeof pairingId !== "string" || pairingId === "") {
      throw new InvalidInputError("A pairing id must be text.");
    }
    const pairing = findPairing(pairingId);
    if (!pairing) throw new NotFoundError({ key: "error.agent.notConnected" });
    return pairing;
  };

  /** The pairings whose agent installs a file IncarnaMind made, hasn't been used and isn't connected now. */
  const awaitingInstall = (pairings: readonly AgentPairing[]): string[] =>
    pairings
      .filter(
        (each) =>
          each.lastUsedAt === null &&
          (connections.get(each.id)?.size ?? 0) === 0 &&
          clientDefinition(each.client)?.setup === "bundle",
      )
      .map((each) => each.id);

  const settings = (): AgentSettings => {
    const pairings = livePairings();
    const skills = pairings.map((each) => ({ id: each.id, ...options.skillState(each.client) }));
    const hostedEnabled: AgentClientId[] = [];
    const checksOnly: AgentClientId[] = [];
    const consentTakenBack: string[] = [];
    for (const pairing of pairings) {
      const service = serviceOf(pairing);
      const hostedAllowed = options.consent.allows("hosted-agents", service);
      const outsideAllowed =
        options.offered &&
        !tickedOnly.has(pairing.id) &&
        options.consent.status("agents", service) === "accepted";
      if (
        !hostedAllowed &&
        !outsideAllowed &&
        (options.consent.takenBack("hosted-agents", service) ||
          (options.offered && options.consent.takenBack("agents", service)))
      ) {
        consentTakenBack.push(pairing.id);
      }
      if (!pairing.client || !isNoteConversationClient(pairing.client)) continue;
      if (options.consent.status("hosted-agents", service) === "accepted") {
        if (!hostedEnabled.includes(pairing.client)) hostedEnabled.push(pairing.client);
      } else if (hostedAllowed && !checksOnly.includes(pairing.client)) {
        checksOnly.push(pairing.client);
      }
    }
    const disconnectedRows = db.all<{ id: string; name: string }>(
      "SELECT id, name FROM agent_pairings WHERE deleted_at IS NOT NULL",
    );
    const disconnectedNames =
      disconnectedRows.length > 0
        ? Object.fromEntries(disconnectedRows.map((row) => [row.id, row.name]))
        : undefined;
    const savedCustom = options.readValue?.("customAcpCommand");
    const customAcpCommand =
      typeof savedCustom === "string" && savedCustom.trim() ? savedCustom : null;
    return {
      enabled: enabled(),
      paused: options.localOnly() ? "local-mode" : null,
      pairings,
      skills: skills.filter((each) => each.installed).map((each) => each.id),
      skillsOutOfDate: skills.filter((each) => each.outOfDate).map((each) => each.id),
      awaitingInstall: awaitingInstall(pairings),
      shimsOutOfDate: pairings.filter((each) => legacyShims.has(each.id)).map((each) => each.id),
      hostedEnabled,
      checksOnly: checksOnly.filter((id) => !hostedEnabled.includes(id)),
      tickedOnly: pairings.filter((each) => tickedOnly.has(each.id)).map((each) => each.id),
      ...(consentTakenBack.length > 0 && { consentTakenBack }),
      ...(listenProblem !== null && { listenerUnavailable: true as const }),
      ...(disconnectedNames && { disconnectedNames }),
      customAcpCommand,
      ...(options.conversationFiles && { conversationFiles: true as const }),
    };
  };

  const changed = () => options.changed(settings());

  if (options.offered) {
    options.consent.registry.register({
      id: "agents",
      sends: AGENT_FLOW_SENDS,
      services: async () =>
        livePairings()
          .filter((pairing) => !tickedOnly.has(pairing.id))
          .map(agentServiceOf),
    });
    options.consent.registry.register({
      id: "hosted-agents",
      sends: HOSTED_FLOW_SENDS,
      services: async () =>
        livePairings()
          .filter((pairing) => HOSTED_CLIENTS.includes(pairing.client ?? ""))
          .map(agentServiceOf),
    });
  }

  const parseName = (value: unknown, exceptId: string | null): string => {
    if (typeof value !== "string" || value.trim() === "") {
      throw new InvalidInputError({ key: "error.agent.nameEmpty" });
    }
    const name = value.trim();
    if (name.length > MAX_NAME_CHARS) {
      throw new InvalidInputError({
        key: "error.agent.nameTooLong",
        values: { max: MAX_NAME_CHARS },
      });
    }
    const taken = livePairings().some(
      (pairing) =>
        pairing.id !== exceptId && pairing.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    if (taken) throw new InvalidInputError({ key: "error.agent.nameTaken", values: { name } });
    return name;
  };

  const parsePropose = (value: unknown, fallback: boolean): boolean => {
    if (value === undefined) return fallback;
    if (typeof value !== "boolean")
      throw new InvalidInputError({ key: "error.agent.proposeChoice" });
    return value;
  };

  const parseClient = (value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(value)) {
      throw new InvalidInputError("client must be an agent's id, such as codex.");
    }
    return value;
  };

  const assertFoldersCanShare = (folderIds: readonly string[]) => {
    if (folderIds.length < 2) return;
    const folders = options.access.folders();
    const wall = folders
      .filter((folder) => folderIds.includes(folder.id))
      .map((folder) => options.access.wallOf(folder.id))
      .find((id) => id !== null);
    if (wall !== undefined && wall !== null) {
      throw new AgentRefusedError(
        "outside-scope",
        say("agents.problem.wallShared", {
          folder: folders.find((folder) => folder.id === wall)?.name ?? "",
        }),
      );
    }
  };

  /** An entry of a pairing's Folders that is no Folder. */
  const isEntry = (id: string) => id === NOT_IN_A_FOLDER_ID || id === ALL_SHARED_ID;

  const parseFolders = (value: unknown): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) {
      throw new InvalidInputError("folderIds must be a list of Folder ids.");
    }
    const live = new Set(options.access.folders().map((folder) => folder.id));
    const unknown = value.find((id) => !isEntry(id) && !live.has(id));
    if (unknown !== undefined) throw new NotFoundError({ key: "error.folder.notFound" });
    assertFoldersCanShare(value as string[]);
    if (value.includes(ALL_SHARED_ID)) return [ALL_SHARED_ID];
    return [...new Set(value as string[])];
  };

  /** The pairing's token, from memory or ../secrets; null when it can't be read. */
  const tokenOf = async (pairingId: string): Promise<string | null> => {
    const known = tokens.get(pairingId);
    if (known) return known;
    const stored = await options.secrets.tryGet(secretName(pairingId));
    if (stored) tokens.set(pairingId, stored);
    return stored;
  };

  /** A new token for the pairing in place of its own, which stops working at once, its connections closed. */
  const renewToken = async (pairingId: string): Promise<string> => {
    const token = `im_${randomBytes(32).toString("base64url")}`;
    await options.secrets.set(secretName(pairingId), token);
    tokens.set(pairingId, token);
    await closeConnections(pairingId);
    return token;
  };

  /**
   * The User confirmed what the agent may read and where that goes before this is called, and, for
   * an agent IncarnaMind can start for a check, that it may (the connect sheet says so).
   */
  const chooseFlows = (pairing: { id: string; name: string }, client: string | null) => {
    const service = serviceOf(pairing);
    const alreadyHosted = options.consent.status("hosted-agents", service) === "accepted";
    return options.consent.choose(
      HOSTED_ON_CONNECT.includes(client ?? "") || alreadyHosted
        ? ["agents", "hosted-agents"]
        : ["agents"],
      service,
      alreadyHosted ? [] : HOSTED_UNNAMED[client ?? ""],
    );
  };

  const writeReach = (pairingId: string, folderIds: readonly string[], propose: boolean) =>
    db.run("UPDATE agent_pairings SET folder_ids = ?, propose = ?, updated_at = ? WHERE id = ?", [
      JSON.stringify(folderIds),
      propose ? 1 : 0,
      options.now(),
      pairingId,
    ]);

  /** The pairing a token belongs to, compared in constant time; null for none. */
  const pairingOfToken = async (token: string): Promise<string | null> => {
    const given = digest(token);
    for (const pairing of livePairings()) {
      const own = await tokenOf(pairing.id);
      if (own && timingSafeEqual(digest(own), given)) return pairing.id;
    }
    return null;
  };

  const launchFor = (token: string, hostedSession = false): AgentLaunch => ({
    command: options.launcher.command,
    args: hostedSession
      ? [...options.launcher.args, HOSTED_SESSION_ARG]
      : [...options.launcher.args],
    env: {
      ...options.launcher.env,
      [AGENT_SOCKET_ENV]: options.socketPath,
      [AGENT_TOKEN_ENV]: token,
    },
  });

  const refusal = (problem: AgentProblem) =>
    new AgentRefusedError(problem, say(`agents.problem.${problem}`));

  /** Notes that a pairing called, at most once a minute. */
  const touch = (pairingId: string) => {
    const now = options.clock();
    if (now - (lastWritten.get(pairingId) ?? Number.NEGATIVE_INFINITY) < LAST_USED_EVERY_MS) return;
    lastWritten.set(pairingId, now);
    const at = options.now();
    db.run("UPDATE agent_pairings SET last_used_at = ?, updated_at = ? WHERE id = ?", [
      at,
      at,
      pairingId,
    ]);
    changed();
  };

  /** The pairing as a call is let in now; `use` notes the call, which a mere look at it isn't. */
  const admissible = (
    pairingId: string,
    use?: (pairingId: string) => void,
    hosted = false,
  ): AdmittedPairing => {
    if (closed) throw refusal("off");
    const pairing = findPairing(pairingId);
    if (!pairing) throw refusal("unpaired");
    if (hosted ? !options.offered : !enabled()) throw refusal("off");
    if (options.localOnly()) throw refusal("local-mode");
    const service = serviceOf(pairing);
    const allowed = hosted
      ? options.consent.allows("hosted-agents", service) ||
        (enabled() && options.consent.status("agents", service) === "accepted")
      : !tickedOnly.has(pairing.id) && options.consent.status("agents", service) === "accepted";
    if (!allowed) {
      throw refusal("consent");
    }
    use?.(pairing.id);
    return reachOfPairing(pairing);
  };
  const reachOfPairing = (pairing: AgentPairing): AdmittedPairing => {
    const live = new Set(options.access.folders().map((folder) => folder.id));
    const folderIds = pairing.folderIds.filter((id) => isEntry(id) || live.has(id));
    assertFoldersCanShare(folderIds);
    return {
      id: pairing.id,
      name: pairing.name,
      folderIds,
      createdAt: pairing.createdAt,
      shareTagNames: pairing.tagNamesNotShared !== true,
      propose: pairing.propose,
    };
  };
  const admit = (pairingId: string) => admissible(pairingId, touch);
  const admitHosted = (pairingId: string) => admissible(pairingId, touch, true);
  /** The pairing's reach, read for IncarnaMind's own record of it: no use is recorded. */
  const reachOf = (pairingId: string): AdmittedPairing => {
    const pairing = findPairing(pairingId);
    if (!pairing) throw refusal("unpaired");
    return reachOfPairing(pairing);
  };

  const passageCites = createPassageCiteRegistry({
    storage: { db, now: options.now, newId: randomUUID },
  });

  /** Keeps a call for the activity list, and lets the list's oldest go. */
  const record = (activity: Omit<AgentActivity, "id" | "at" | "request">, requestId?: string) => {
    if (!findPairing(activity.pairingId)) return;
    const at = options.now();
    const id = randomUUID();
    db.transaction(() => {
      db.run(
        `INSERT INTO agent_activity (id, pairing_id, tool, summary, outcome, problem, result_count,
           document_ids, effects, duration_ms, request_id, created_at, updated_at, write_problem)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          activity.pairingId,
          activity.tool ?? "",
          activity.summary,
          activity.outcome,
          activity.problem,
          activity.count,
          JSON.stringify(activity.documentIds),
          JSON.stringify(activity.effects),
          activity.durationMs,
          requestId ?? null,
          at,
          at,
          activity.writeProblem ?? null,
        ],
      );
      db.run(
        `UPDATE agent_activity SET deleted_at = ?, updated_at = ?
         WHERE pairing_id = ? AND deleted_at IS NULL AND id NOT IN (
           SELECT id FROM agent_activity WHERE pairing_id = ? AND deleted_at IS NULL
           ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
        [at, at, activity.pairingId, activity.pairingId, BigInt(ACTIVITY_KEPT)],
      );
      passageCites.flush();
    });
    const request = requestId ? (requests.texts([requestId]).get(requestId) ?? null) : null;
    options.called({ ...activity, request, id, at });
  };

  /** Counted from the calls kept, those the activity list has let go too. */
  const notesWrittenSince = (pairingId: string, since: string): number => {
    const row = db.get<{ written: number | bigint }>(
      `SELECT COUNT(*) AS written FROM agent_activity
       WHERE pairing_id = ? AND tool = 'create_mind' AND outcome = 'done' AND created_at >= ?`,
      [pairingId, since],
    );
    return Number(row?.written ?? 0);
  };

  /** Counted from the calls kept, as `notesWrittenSince` counts. */
  const doneSince = (pairingId: string, tools: readonly AgentToolName[], since: string): number => {
    const row = db.get<{ done: number | bigint }>(
      `SELECT COUNT(*) AS done FROM agent_activity
       WHERE pairing_id = ? AND outcome = 'done' AND created_at >= ?
         AND tool IN (${tools.map(() => "?").join(", ")})`,
      [pairingId, since, ...tools],
    );
    return Number(row?.done ?? 0);
  };

  const partBoundOf = (
    pairingId: string,
    started: boolean,
    startedVersion?: string | null,
    deliveryVerified = false,
  ) => partBoundFor(findPairing(pairingId)?.client, started, startedVersion, deliveryVerified);
  /** One access per connection for its replies' Citations, which keeps what it read (#3677). */
  const replyCitations = new Map<string, ReturnType<typeof createAgentAccess>>();
  const accessDeps: AgentAccessDeps = {
    ...options.access,
    admit,
    resultBound: (id) => resultBoundFor(findPairing(id)?.client),
    transcriptPreloadBytes: (id) => transcriptPreloadBytesFor(findPairing(id)?.client),
    partBound: partBoundOf,
    handedPlans: new Map(),
    reachOf,
    record,
    notesWrittenSince,
    doneSince,
    checkRuns: createCheckRuns(),
    workings: createAgentWorkings(),
    handOverTurns: createHandOverTurns(),
    versions: new Map(),
    passageCites,
    citations,
    requests: {
      ofPairing: requests.ofPairing,
      byId: requests.byId,
      forMind: requests.forMind,
      markRead: (id, text, named) => {
        const read = requests.markRead(id, text, named);
        if (read) options.requested(shownRequest(read));
        return read;
      },
    },
    askedChecks,
    clock: options.clock,
    now: options.now,
    newId: randomUUID,
    onOutsideCall: (info) =>
      options.outsideUsage?.onCall({
        ...info,
        client: findPairing(info.pairingId)?.client ?? null,
      }),
    onHandedFile: options.onHandedFile,
    onOutsideMindCheck: ({ startedBy, usage }) =>
      options.onOutsideMindCheck?.(
        checkRunFields({
          startedBy,
          program: "in-app",
          outcome: usage.outcome,
          durationMs: usage.durationMs,
          verdicts: usage.verdicts,
        }),
      ),
    fixAskMindOf: (pairingId) => options.outsideUsage?.fixAskMindOf(pairingId) ?? null,
    onFixAskLanded: options.onFixAskLanded,
    reportError: options.reportError,
  };

  const hostedAccessDeps: AgentAccessDeps = { ...accessDeps, admit: admitHosted };

  /**
   * What the pairing reads asked in this Note now: with the examples lent to it, this one too,
   * read only once something is out of its Folders' reach.
   */
  const lendingIn = (pairing: AdmittedPairing, mindId: string | null): AgentAccessDeps => {
    let lent: Lent | null = null;
    return {
      ...accessDeps,
      lent: () => {
        lent ??= lentExamples(accessDeps, pairing, { askedIn: mindId });
        return lent;
      },
    };
  };

  /**
   * The grants of runs IncarnaMind started (`checkGrant`, `conversationGrant`, `conversationLease`),
   * by their token's digest, each with the connections opened with it.
   */
  const grants = new Map<
    string,
    {
      pairingId: string;
      access: () => AgentAccess;
      token: string;
      connections: Set<ServedConnection>;
      markToolsListed: (outcome: AgentToolsListOutcome, connection?: ServedConnection) => void;
      conversationMindId?: string;
      activeAccess?: () => AgentAccess | null;
    }
  >();

  const hasSheets = (pairingId: string, mindId: string) => {
    const reach = new Set(hostedAccessDeps.documentsIn(reachOf(pairingId).folderIds));
    const sheets = hostedAccessDeps.checkSheets?.(mindId, reach);
    return Boolean(sheets?.ok && sheets.value.sheets.length > 0);
  };

  /** A grant admitted as the pairing, held in memory only until `end`, which closes its connections. */
  const grantFor = (
    pairingId: string,
    grant: RunGrant,
    sharedAccess?: () => AgentAccess | null,
  ) => {
    const token = `im_${randomBytes(32).toString("base64url")}`;
    const key = digest(token).toString("hex");
    const connections = new Set<ServedConnection>();
    const readiness = createFencedGrantReadiness(
      clientAcceptsDiscoverAsReady(findPairing(pairingId)?.client),
      connections,
    );
    const access = () => sharedAccess?.() ?? createAgentAccess(hostedAccessDeps, pairingId, grant);
    grants.set(key, {
      pairingId,
      access,
      token,
      connections,
      markToolsListed: readiness.markToolsListed,
      ...(grant.kind === "conversation" && {
        conversationMindId: grant.front.mindId,
        activeAccess: access,
      }),
    });
    return {
      launch: launchFor(token, true),
      waitForToolsListed: readiness.waitForToolsListed,
      onToolsUnavailable: readiness.onToolsUnavailable,
      discoverOnlyUnlisted: readiness.discoverOnlyUnlisted,
      resetReadiness: readiness.resetReadiness,
      end: async () => {
        grants.delete(key);
        readiness.clear();
        await Promise.all([...connections].map((connection) => connection.close()));
      },
    };
  };

  const prepareCheckFor = (access: AgentAccess, pairingId: string, mindId: string, again = false) =>
    prepareCheckTaskOn(access, mindId, () => hasSheets(pairingId, mindId), options.log, again);

  const convFiles = createConversationFilesAgentHelpers({
    conversationFiles: options.conversationFiles,
    admissible: (pairingId) => admissible(pairingId, undefined, true),
    lendingIn,
    record,
    clientOf: (pairingId) => findPairing(pairingId)?.client,
    grantFor,
    createAccess: (id, grant) => createAgentAccess(hostedAccessDeps, id, grant),
    prepareCheckFor,
    log: options.log,
  });

  const leaseFor = (pairingId: string, scope: { conversationId: string; mindId: string }) =>
    createConversationLease(
      {
        newId: () => randomUUID(),
        newToken: () => `im_${randomBytes(32).toString("base64url")}`,
        digest,
        grants,
        launchFor,
        createAccess: (id, grant) => createAgentAccess(hostedAccessDeps, id, grant),
        resultBound: (id) => resultBoundFor(findPairing(id)?.client),
        partBound: (id) => partBoundOf(id, true),
        tools: convFiles.toolsFor,
        ...conversationLeaseFileOptions(options.conversationFiles),
        acceptsDiscover: clientAcceptsDiscoverAsReady(findPairing(pairingId)?.client),
        prepareCheckTask: prepareCheckFor,
        prepareMeetingTranscript: (access, docId) =>
          prepareMeetingTranscriptOn(access, docId, options.log),
      },
      pairingId,
      scope,
    );

  const checkGrantFor = (pairingId: string, run: Omit<CheckRun, "reportedModel">) => {
    let model: string | null = null;
    const issued = grantFor(pairingId, { ...run, reportedModel: () => model });
    return {
      ...issued,
      setModel(reported: string | null) {
        model = reported;
      },
    };
  };

  /** Whether `token` is still the current stored token for `pairingId` (false after rotateKey or disconnect). */
  const isCurrentToken = (pairingId: string, token: string): boolean => {
    const current = tokens.get(pairingId);
    return current !== undefined && timingSafeEqual(digest(current), digest(token));
  };

  /**
   * The core interface for a token's calls: refused at every call when the token is no pairing's.
   * `grant`: the run grant's key, for a connection opened with one.
   */
  const open = async (token: string): Promise<OpenedAgentConnection> => {
    const key = digest(token).toString("hex");
    const grant = grants.get(key);
    if (grant) {
      return {
        pairingId: grant.pairingId,
        access: grant.access(),
        grant: key,
      };
    }
    const pairingId = await pairingOfToken(token);
    return {
      pairingId,
      access: createAgentAccess(accessDeps, pairingId ?? ""),
      ...(pairingId !== null ? { isCurrent: () => isCurrentToken(pairingId, token) } : {}),
    };
  };

  /**
   * Prepares a v2 mutual HMAC challenge-response session (ADR-0036): signs only
   * the live pairing or active run grant matching `keyId` (returning null when
   * none matches so the shim reports it is no longer connected without warning
   * of an impostor).
   */
  const challenge = async (
    shimNonce: string,
    keyId: string,
    peer?: AgentPeerProcess,
  ): Promise<AgentChallengeSession | null> => {
    const appNonce = randomBytes(32).toString("base64url");
    const serverInput = serverProofInput(shimNonce, appNonce);
    const candidates: Array<{
      token: string;
      open: () => Promise<OpenedAgentConnection | null> | OpenedAgentConnection | null;
    }> = [];
    for (const [key, grant] of grants.entries()) {
      if (keyIdOf(grant.token) !== keyId) continue;
      candidates.push({
        token: grant.token,
        open: () => {
          const active = grants.get(key);
          if (!active) return null;
          return { pairingId: active.pairingId, access: active.access(), grant: key };
        },
      });
    }
    for (const pairing of livePairings()) {
      const token = await tokenOf(pairing.id);
      if (!token) continue;
      if (keyIdOf(token) !== keyId) continue;
      candidates.push({
        token,
        open: () =>
          openGuardedStanding({
            pairingId: pairing.id,
            peer,
            isHostedDescendant: options.isHostedDescendant,
            createBase: () => createAgentAccess(accessDeps, pairing.id),
            reason: (verdict) =>
              options.access.say(
                verdict === "hosted"
                  ? "agents.problem.hostedStanding"
                  : "agents.problem.hostedIndeterminate",
              ),
            isCurrent: () => Boolean(findPairing(pairing.id)) && isCurrentToken(pairing.id, token),
            isLive: () => !closed && Boolean(connections.get(pairing.id)?.size),
            onConnected: () => notifyConnected(pairing.id),
          }),
      });
    }
    if (candidates.length === 0) return null;
    const proofs = candidates.map((entry) => hmacHex(entry.token, serverInput));
    return {
      appNonce,
      proofs,
      verify: async (clientProofHex: string) => {
        const clientInput = clientProofInput(appNonce, shimNonce);
        let matched: (typeof candidates)[number]["open"] | null = null;
        for (const entry of candidates) {
          if (equalHex(clientProofHex, hmacHex(entry.token, clientInput)) && matched === null) {
            matched = entry.open;
          }
        }
        return matched ? matched() : null;
      },
    };
  };

  /** Tells the windows the settings changed because a connection opened or closed, unless the core is closing. */
  const connectionsChanged = () => {
    if (closed) return;
    try {
      changed();
    } catch (error) {
      options.reportError(error);
    }
  };

  const notifyConnected = (pairingId: string) => {
    for (const watcher of watchers) watcher.connected(pairingId);
    connectionsChanged();
  };

  /** Read at each connection; a model that can't be read is no reason to refuse the agent, which gets every Tool. */
  const modelReady = async (): Promise<boolean> => {
    try {
      return await options.modelReady();
    } catch (error) {
      options.reportError(error);
      return true;
    }
  };

  const closeConnections = async (pairingId: string | null) => {
    const open = connections.get(pairingId);
    connections.delete(pairingId);
    await Promise.all([...(open ?? [])].map((connection) => connection.close()));
  };

  const serve = (socket: Socket) => {
    mcp ??= import("./mcp");
    mcp.then(
      ({ serveConnection }) =>
        serveConnection(socket, {
          open,
          challenge,
          modelReady,
          version: options.version,
          paired: (pairingId, connection, grant, handshakeVersion, hostedStandingRefused) => {
            const granted = grant === undefined ? null : grants.get(grant);
            // A grant that ended or a pairing disconnected while its connection opened lets it do nothing.
            if (
              closed ||
              granted === undefined ||
              (pairingId !== null && grant === undefined && !findPairing(pairingId))
            ) {
              void connection.close();
              return;
            }
            granted?.connections.add(connection);
            const list = connections.get(pairingId) ?? new Set<ServedConnection>();
            list.add(connection);
            connections.set(pairingId, list);
            socket.once("close", () => {
              list.delete(connection);
              granted?.connections.delete(connection);
              if (grant === undefined && pairingId !== null && list.size === 0) {
                options.outsideUsage?.onPairingIdle(pairingId);
              }
              if (pairingId !== null) connectionsChanged();
            });
            if (pairingId === null) return;
            if (grant === undefined && handshakeVersion !== undefined) {
              markHandshakeVersion(pairingId, handshakeVersion);
            }
            if (hostedStandingRefused) return;
            notifyConnected(pairingId);
          },
          toolsListed: (grant, outcome, connection) => {
            grants.get(grant)?.markToolsListed(outcome, connection);
          },
          reportError: options.reportError,
          oversized: (tool, size) => options.log.warn("agents.resultOverBound", { tool, ...size }),
        }),
      (error: unknown) => {
        options.reportError(error);
        socket.destroy();
      },
    );
  };

  const defaultSocketProblemPath = () =>
    isWindowsPipe(options.socketPath) ? options.socketPath : dirname(options.socketPath);

  const socketError = () => {
    if (listenProblem === "untrusted") {
      return new InvalidInputError({
        key: "error.agent.socketUntrusted",
        values: { path: listenProblemPath ?? defaultSocketProblemPath() },
      });
    }
    if (listenProblem === "too-long" || !isSocketPathUsable(options.socketPath)) {
      return new InvalidInputError({ key: "error.agent.socketTooLong" });
    }
    return new InvalidInputError({
      key: "error.agent.socketUnavailable",
      values: { path: listenProblemPath ?? defaultSocketProblemPath() },
    });
  };

  const ensureReachable = async (): Promise<void> => {
    if (!isSocketPathUsable(options.socketPath)) {
      listenProblem = isWindowsPipe(options.socketPath) ? "untrusted" : "too-long";
      listenProblemPath = defaultSocketProblemPath();
      throw socketError();
    }
    if (shouldListen() && !listener) {
      await syncListening();
      if (!listener) throw socketError();
    } else if (!shouldListen() && listenProblem !== null) {
      throw socketError();
    }
  };

  /** Listens while connecting agents or any hosted program is on; stops when neither is on. */
  const syncListening = (): Promise<void> => {
    listening = listening.then(async () => {
      if (closed) return;
      const hadProblem = listenProblem !== null;
      if (shouldListen() && !listener) {
        try {
          const opened = await listenForAgents(options.socketPath, serve, {
            signal: closing.signal,
          });
          if (closed) {
            await opened.close();
            return;
          }
          listener = opened;
          listenProblem = null;
          listenProblemPath = null;
        } catch (error) {
          if (closed) return;
          const code = (error as NodeJS.ErrnoException).code;
          listenProblem =
            error instanceof AgentEndpointError && error.reason === "untrusted"
              ? "untrusted"
              : (error instanceof AgentEndpointError && error.reason === "too-long") ||
                  !isSocketPathUsable(options.socketPath) ||
                  code === "ENAMETOOLONG"
                ? "too-long"
                : "unavailable";
          listenProblemPath =
            error instanceof AgentEndpointError && error.path
              ? error.path
              : defaultSocketProblemPath();
          // Another copy of IncarnaMind on this data folder is listening already, or the socket can't open.
          options.reportError(error);
        }
      } else if (!shouldListen() && listener) {
        listenProblem = null;
        listenProblemPath = null;
        await stopListening();
      }
      if ((listenProblem !== null) !== hadProblem) changed();
    });
    return listening;
  };

  /**
   * Deletes for good the calls and requests marked deleted `RECENTLY_DELETED_DAYS` ago, by
   * Disconnect or a list's limit, once a later sync has had that long to see them (#3430).
   */
  const forgetGone = () => {
    const before = earliestRestorable(options.now());
    db.transaction(() => {
      db.run("DELETE FROM agent_activity WHERE deleted_at IS NOT NULL AND deleted_at < ?", [
        before,
      ]);
      requests.forgetGone(before);
    });
  };

  const stopListening = async () => {
    const stopping = listener;
    listener = null;
    await Promise.all([...connections.keys()].map((pairingId) => closeConnections(pairingId)));
    await stopping?.close();
  };

  const connectPairing = async (
    input: unknown,
    extra?: { tickedOnly?: boolean; hostedOnly?: boolean },
  ): Promise<ConnectedAgent> => {
    if (!isRecord(input)) throw new InvalidInputError("connectAgent expects an object.");
    const name = parseName(input.name, null);
    const folderIds = parseFolders(input.folderIds);
    const client = parseClient(input.client);
    const propose = parsePropose(input.propose, false);
    await ensureReachable();
    const id = randomUUID();
    const token = `im_${randomBytes(32).toString("base64url")}`;
    // The token is stored first: a pairing without one could never be used.
    await options.secrets.set(secretName(id), token);
    const at = options.now();
    db.run(
      `INSERT INTO agent_pairings (id, name, folder_ids, client, propose, share_tag_names, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      [id, name, JSON.stringify(folderIds), client, propose ? 1 : 0, at, at],
    );
    tokens.set(id, token);
    const pairing = requirePairing(id);
    if (extra?.tickedOnly) markTickedOnly(id, true);
    if (extra?.hostedOnly) {
      options.consent.choose(["hosted-agents"], agentServiceOf(pairing));
    } else {
      chooseFlows({ id, name }, client);
    }
    changed();
    return { pairing, launch: launchFor(token) } satisfies ConnectedAgent;
  };

  const disconnectPairing = async (
    pairingIdInput: unknown,
    disconnectOptions?: { keepConversations?: boolean },
  ): Promise<void> => {
    const pairing = requirePairing(pairingIdInput);
    options.outsideUsage?.onDisconnected(pairing.id);
    const at = options.now();
    db.transaction(() => {
      db.run(
        "UPDATE agent_pairings SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [at, at, pairing.id],
      );
      db.run(
        `UPDATE agent_activity SET deleted_at = ?, updated_at = ?
         WHERE pairing_id = ? AND deleted_at IS NULL`,
        [at, at, pairing.id],
      );
      requests.forget(pairing.id, at);
      if (!disconnectOptions?.keepConversations) {
        passageCites.forgetPairing(pairing.id, at);
      }
    });
    tokens.delete(pairing.id);
    forgetTold(accessDeps.versions, (pairingId) => pairingId === pairing.id);
    const removedLegacy = legacyShims.delete(pairing.id);
    const removedTicked = tickedOnly.delete(pairing.id);
    if (!disconnectOptions?.keepConversations) {
      options.consent.revoke("agents", serviceOf(pairing).id);
    }
    options.consent.revoke("hosted-agents", serviceOf(pairing).id);
    changed();
    await closeConnections(pairing.id);
    await options.secrets.delete(secretName(pairing.id));
    await Promise.all(
      [...watchers].map((watcher) =>
        watcher.disconnected(pairing.id, disconnectOptions).catch(options.reportError),
      ),
    );
    if (removedLegacy) {
      try {
        saveLegacyShims();
      } catch (error) {
        options.reportError(error);
      }
    }
    if (removedTicked) {
      try {
        saveTickedOnly();
      } catch (error) {
        options.reportError(error);
      }
    }
  };

  return {
    settings,

    /** The core interface for a token (see ./access); for transports other than the socket. */
    open,

    /** How the server starts with this token (see `AgentLaunch`). */
    launchFor,

    /** Rejects unless IncarnaMind's local agent socket can be reached (#3598). */
    ensureReachable,

    /** Starts or stops the local listener to match outside-agent and hosted-program state. */
    syncListening,

    /**
     * The agents the User can ask about this Note now (#3373): each would be let in, and reads it
     * as `read_mind` does; with no Note, each that would be let in. The one connected or used
     * last comes first. In an example, those asking there would lend it (`lentExamples`, #3791).
     */
    askable(
      mindId: string | null,
      documentId?: string,
      askableOptions?: { hosted?: boolean },
    ): AgentPairing[] {
      if (listenProblem !== null) return [];
      const mind =
        mindId === null
          ? null
          : (options.access.minds().find((each) => each.id === mindId) ??
            options.access.fileCheckTarget?.(mindId));
      if (mind === undefined) return [];
      const latest = (pairing: AgentPairing) =>
        pairing.lastUsedAt !== null && pairing.lastUsedAt > pairing.createdAt
          ? pairing.lastUsedAt
          : pairing.createdAt;
      const hosted = askableOptions?.hosted === true;
      return livePairings()
        .reverse()
        .filter((pairing) => {
          try {
            const admitted = admissible(pairing.id, undefined, hosted);
            const deps = lendingIn(admitted, mindId);
            const reached = reachedFolders(deps, admitted);
            if (mind && !pairingReaches(deps, admitted, mind, reached)) return false;
            return (
              !documentId ||
              documentsReadBy(deps, admitted, reached).has(documentId) ||
              deckReachedByPairing(deps, admitted, documentId, reached)?.kind === "pptx"
            );
          } catch (error) {
            if (error instanceof AgentRefusedError) return false;
            throw error;
          }
        })
        .sort((a, b) => latest(b).localeCompare(latest(a)));
    },

    /**
     * Of these Folders and Documents, those this pairing can read now (#3533), asked in the Note
     * `mindId` names, which lends it when it is an example (#3791).
     */
    reads(
      pairingId: string,
      named: {
        folderIds: readonly string[];
        documentIds: readonly string[];
        tagIds?: readonly string[];
      },
      mindId: string | null = null,
      askableOptions?: { hosted?: boolean },
    ): { folderIds: string[]; documentIds: string[]; tagIds: string[] } {
      try {
        const admitted = admissible(pairingId, undefined, askableOptions?.hosted === true);
        const deps = lendingIn(admitted, mindId);
        const reached = reachedFolders(deps, admitted);
        const readable = documentsReadBy(deps, admitted, reached);
        return {
          folderIds: named.folderIds.filter((id) => reached.has(id)),
          documentIds: named.documentIds.filter((id) => readable.has(id)),
          tagIds: readableTagIds(db, named.tagIds, admitted.shareTagNames === true, readable),
        };
      } catch (error) {
        if (error instanceof AgentRefusedError)
          return { folderIds: [], documentIds: [], tagIds: [] };
        throw error;
      }
    },

    /**
     * Live Documents filed in `folderIds` (and reachable sub-Folders) within the pairing's reach,
     * honoring work walls and Transcript isolation (#3977).
     */
    folderDocuments(
      pairingId: string,
      folderIds: readonly string[],
      mindId: string | null = null,
      askableOptions?: { hosted?: boolean },
    ): string[] {
      if (folderIds.length === 0) return [];
      try {
        const admitted = admissible(pairingId, undefined, askableOptions?.hosted === true);
        const deps = lendingIn(admitted, mindId);
        const reached = reachedFolders(deps, admitted);
        const expanded = new Set<string>();
        for (const id of folderIds) {
          if (!reached.has(id)) continue;
          if (id === NOT_IN_A_FOLDER_ID) expanded.add(id);
          else {
            for (const sub of deps.foldersInside(id)) {
              if (reached.has(sub)) expanded.add(sub);
            }
          }
        }
        if (expanded.size === 0) return [];
        return documentsForPairing(deps, admitted, [...expanded], reached);
      } catch (error) {
        if (error instanceof AgentRefusedError) return [];
        throw error;
      }
    },

    conversationReach: convFiles.conversationReach,
    recordFileRead: convFiles.recordFileRead,
    recordFilesClearFailed: convFiles.recordFilesClearFailed,

    async setEnabled(value: unknown): Promise<AgentSettings> {
      if (typeof value !== "boolean") throw new InvalidInputError("enabled must be true or false.");
      if (value && !isSocketPathUsable(options.socketPath)) {
        listenProblem = isWindowsPipe(options.socketPath) ? "untrusted" : "too-long";
        listenProblemPath = defaultSocketProblemPath();
        throw socketError();
      }
      options.writeValue(ENABLED_KEY, value);
      await syncListening();
      if (value && !listener) {
        options.writeValue(ENABLED_KEY, false);
        changed();
        throw socketError();
      }
      changed();
      return settings();
    },

    async connect(input: unknown) {
      return connectPairing(input);
    },

    /**
     * The User allowed an agent again that is connected already: the same pairing, under its name,
     * reads and writes what they chose now, with their consent recorded as `connect` records it.
     * Its token stays, unless its agent last connected with an out-of-date shim (ADR-0036) or the
     * token can't be read here: then it gets a new one and the old one stops working.
     */
    async connectAgain(
      pairingId: string,
      input: { folderIds: unknown; propose?: unknown },
    ): Promise<ConnectedAgent & { before: ConnectedBefore }> {
      const pairing = requirePairing(pairingId);
      const folderIds = parseFolders(input.folderIds);
      const propose = parsePropose(input.propose, pairing.propose);
      await ensureReachable();
      const stored = legacyShims.has(pairing.id) ? null : await tokenOf(pairing.id);
      const token = stored ?? (await renewToken(pairing.id));
      const reach = { folderIds: pairing.folderIds, propose: pairing.propose };
      writeReach(pairing.id, folderIds, propose);
      const consents = chooseFlows(pairing, pairing.client);
      changed();
      const before: ConnectedBefore = { ...reach, renewed: stored === null, consents };
      return { pairing: requirePairing(pairing.id), launch: launchFor(token), before };
    },

    /**
     * Takes back what `connectAgain` changed on a connection that stays: what it reads and writes,
     * and each decision on its data flows as it stood before the press, or, for a flow with none,
     * the press's taken back (`consent.putBack`). A renewed token stays new: the one before it
     * works nowhere.
     */
    putBack(pairingId: string, before: ConnectedBefore): AgentPairing {
      const pairing = requirePairing(pairingId);
      writeReach(pairing.id, before.folderIds, before.propose);
      options.consent.putBack(before.consents);
      changed();
      return requirePairing(pairing.id);
    },

    update(pairingIdInput: unknown, input: unknown): AgentPairing {
      const pairing = requirePairing(pairingIdInput);
      if (!isRecord(input)) throw new InvalidInputError("updateAgent expects an object.");
      const name = input.name === undefined ? pairing.name : parseName(input.name, pairing.id);
      const folderIds =
        input.folderIds === undefined ? pairing.folderIds : parseFolders(input.folderIds);
      const propose = parsePropose(input.propose, pairing.propose);
      const at = options.now();
      db.run(
        "UPDATE agent_pairings SET name = ?, folder_ids = ?, propose = ?, share_tag_names = ?, updated_at = ? WHERE id = ?",
        [
          name,
          JSON.stringify(folderIds),
          propose ? 1 : 0,
          input.shareTagNames === true || !pairing.tagNamesNotShared ? 1 : 0,
          at,
          pairing.id,
        ],
      );
      changed();
      return requirePairing(pairing.id);
    },

    async disconnect(pairingIdInput: unknown): Promise<void> {
      return disconnectPairing(pairingIdInput);
    },

    isTickedOnly: (pairingId: string): boolean => tickedOnly.has(pairingId),

    markTickedOnly,

    /**
     * Ticks or unticks a found command-line AI program without writing any settings file or Skill.
     * Ticking grants hosted Note use only (never changing external outside-access consent);
     * unticking revokes hosted-agents consent and keeps saved conversations intact.
     */
    async setOwnAiProgram(
      clientInput: unknown,
      onInput: unknown,
      customName?: string,
    ): Promise<{ settings: AgentSettings; newlyConnected: boolean }> {
      if (typeof clientInput !== "string" || !isNoteConversationClient(clientInput)) {
        throw new InvalidInputError({ key: "error.agent.unknownProgram" });
      }
      if (typeof onInput !== "boolean") {
        throw new InvalidInputError({ key: "error.agent.enabledChoice" });
      }
      const def = clientDefinition(clientInput);
      if (!def) throw new InvalidInputError({ key: "error.agent.unknownProgram" });
      const prev = programQueues.get(clientInput) ?? Promise.resolve();
      const next = prev
        .catch(() => undefined)
        .then(async () => {
          const existing = livePairings().filter((each) => each.client === clientInput);
          if (onInput) {
            if (!isSocketPathUsable(options.socketPath)) {
              listenProblem = isWindowsPipe(options.socketPath) ? "untrusted" : "too-long";
              listenProblemPath = defaultSocketProblemPath();
              throw socketError();
            }
            let newlyConnected = false;
            let createdId: string | null = null;
            const previousConsents: ReturnType<typeof options.consent.choose>[] = [];
            const desiredName = customName?.trim() || def.name || "ACP program";
            if (existing.length === 0) {
              const names = livePairings().map((each) => each.name);
              const name = pickUniquePairingName(desiredName, names, MAX_NAME_CHARS);
              const created = await connectPairing(
                { name, client: clientInput, folderIds: [ALL_SHARED_ID], propose: true },
                { tickedOnly: true, hostedOnly: true },
              );
              createdId = created.pairing.id;
              newlyConnected = true;
            } else {
              for (const pairing of existing) {
                if (customName)
                  renameCustomPairing(
                    db,
                    options.now,
                    pairing,
                    desiredName,
                    livePairings(),
                    MAX_NAME_CHARS,
                  );
                previousConsents.push(
                  options.consent.choose(["hosted-agents"], agentServiceOf(pairing)),
                );
              }
            }
            await syncListening();
            if (!listener) {
              const error = socketError();
              if (createdId !== null) {
                await disconnectPairing(createdId, { keepConversations: true });
              } else {
                for (const prevConsent of previousConsents) options.consent.putBack(prevConsent);
              }
              if (!shouldListen()) {
                listenProblem = null;
                listenProblemPath = null;
              }
              changed();
              throw error;
            }
            if (!newlyConnected) changed();
            return { settings: settings(), newlyConnected };
          }
          for (const pairing of existing) {
            options.consent.revoke("hosted-agents", serviceOf(pairing).id);
          }
          await syncListening();
          changed();
          return { settings: settings(), newlyConnected: false };
        });
      programQueues.set(clientInput, next);
      try {
        return await next;
      } finally {
        if (programQueues.get(clientInput) === next) {
          programQueues.delete(clientInput);
        }
      }
    },

    /** Hears each connection of a pairing's agent, and each pairing disconnected. */
    watch(events: PairingEvents): void {
      watchers.add(events);
    },

    /** Every pairing this database has held: those disconnected too, which stay marked deleted. */
    held(): string[] {
      return db.all<{ id: string }>("SELECT id FROM agent_pairings").map((row) => row.id);
    },

    /** Records the settings files and folders that setting this pairing's agent up created. */
    recordCreated(pairingId: string, paths: readonly string[]): void {
      const all = new Set([...createdPaths(pairingId), ...paths]);
      db.run("UPDATE agent_pairings SET created_paths = ? WHERE id = ?", [
        JSON.stringify([...all]),
        pairingId,
      ]);
    },

    created: createdPaths,

    async launch(pairingIdInput: unknown): Promise<AgentLaunch> {
      const pairing = requirePairing(pairingIdInput);
      const token = await tokenOf(pairing.id);
      if (!token) {
        throw new NotFoundError({ key: "error.agent.keyUnreadable" });
      }
      return launchFor(token);
    },

    /**
     * Issues a new pairing key and revokes the previous one, closing any open
     * connections on it (#2049, ADR-0036). Keeps any legacy-shim marker until a
     * v2 shim proves itself with the new key.
     */
    async rotateKey(pairingIdInput: unknown): Promise<AgentLaunch> {
      const pairing = requirePairing(pairingIdInput);
      return launchFor(await renewToken(pairing.id));
    },

    activity(pairingIdInput: unknown): AgentActivity[] {
      const pairing = requirePairing(pairingIdInput);
      const rows = db.all<ActivityRow>(
        `SELECT id, pairing_id, tool, summary, outcome, problem, result_count, document_ids,
           effects, duration_ms, request_id, created_at, write_problem
         FROM agent_activity WHERE pairing_id = ? AND deleted_at IS NULL
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        [pairing.id, BigInt(ACTIVITY_KEPT)],
      );
      const texts = requests.texts(
        rows.flatMap((row) => (row.request_id === null ? [] : [row.request_id])),
      );
      return rows.map((row) =>
        toActivity(row, row.request_id === null ? null : (texts.get(row.request_id) ?? null)),
      );
    },

    /**
     * Keeps what a request to the User's own AI holds beyond its line, for this pairing to read
     * with `read_request` (#3419).
     */
    keepRequest(request: Parameters<typeof requests.keep>[0]): AgentRequest {
      const kept = shownRequest(requests.keep(request));
      options.requested(kept);
      return kept;
    },

    /** The User asked this agent to check the Note: its marks land there while the ask stands (#3622). */
    askedToCheck: askedChecks.asked,

    /**
     * A check the User pressed, for IncarnaMind to start this agent with (ADR-0032): its server's
     * launch carries a grant admitted as the pairing, for that Note and the check's Tools alone,
     * held in memory only until `end`, which closes every connection opened with it. An agent asked
     * before to check the Note no longer may (./askedChecks).
     */
    checkGrant(
      pairingId: string,
      mindId: string,
      stopped?: () => boolean,
      share?: CheckShare,
      called?: (call: RunCall) => void,
      onRepeated?: CheckRun["onRepeated"],
      runPrefix?: string,
      stoppedFor?: CheckRun["stoppedFor"],
      onShareTask?: (task: string) => void,
      requestTrace?: CheckRun["requestTrace"],
      narrow?: CheckRun["narrow"],
      onShareChanged?: CheckRun["onShareChanged"],
    ) {
      askedChecks.withdraw(mindId);
      return checkGrantFor(pairingId, {
        kind: "check",
        mindId,
        tools: CHECK_RUN_TOOLS,
        ...(stopped && { stopped }),
        ...(stoppedFor && { stoppedFor }),
        ...(share && { share }),
        ...(onShareTask && { onShareTask }),
        ...(onShareChanged && { onShareChanged }),
        ...(requestTrace && { requestTrace }),
        ...(called && { called }),
        ...(onRepeated && { onRepeated }),
        ...(runPrefix && { runPrefix }),
        ...(narrow && { narrow }),
      });
    },

    /**
     * A check the User pressed on a Note conversation reply (#3889): sealed to that reply and the
     * check's Tools alone, scoped to the reply's Note's reach.
     */
    replyCheckGrant(
      pairingId: string,
      turnId: string,
      scopeMindId: string,
      stopped?: () => boolean,
      called?: (call: RunCall) => void,
      onRepeated?: CheckRun["onRepeated"],
      runPrefix?: string,
      stoppedFor?: CheckRun["stoppedFor"],
      requestTrace?: CheckRun["requestTrace"],
    ) {
      const targetId = replyTargetId(turnId);
      askedChecks.withdraw(targetId);
      return checkGrantFor(pairingId, {
        kind: "check",
        mindId: targetId,
        reply: { turnId, scopeMindId },
        ...(requestTrace && { requestTrace }),
        tools: CHECK_RUN_TOOLS,
        ...(stopped && { stopped }),
        ...(stoppedFor && { stoppedFor }),
        ...(called && { called }),
        ...(onRepeated && { onRepeated }),
        ...(runPrefix && { runPrefix }),
      });
    },

    /**
     * A request the User typed at a Note's foot, for IncarnaMind to start this agent with
     * (ADR-0034): its server's launch carries a grant that stands for the pairing, with its reach
     * and write switch and every Tool but a file by its path, held in memory only until `end`.
     */
    conversationGrant: convFiles.conversationGrant,

    /**
     * A turn-gated MCP lease for a warm Note conversation process or pooled server: zero tool
     * access between turns (`beginTurn` / `end`), closed on idle, disconnect, consent revocation,
     * Local mode, or shutdown.
     */
    conversationLease(pairingId: string, scope: { conversationId: string; mindId: string }) {
      return leaseFor(pairingId, scope);
    },

    /**
     * Of `tokens`, the Citations IncarnaMind gave this connection or persisted on the reply,
     * checked against their Document as it is now within the connection's reach; none once the
     * connection is gone. Unfound or cant-check Citations stay so they show as such (#3889).
     * When `mindId` is an example Note, lends its example Documents without polluting the
     * pairing's grantless cache.
     */
    citationsOf(
      pairingId: string,
      tokens: readonly string[],
      stored?: ReadonlyMap<string, NoteCitation>,
      mindId?: string,
    ): NoteCitation[] {
      if (tokens.length === 0) return [];
      const scoped = mindId !== undefined && accessDeps.exampleNotes().includes(mindId);
      let access = scoped
        ? createAgentAccess(hostedAccessDeps, pairingId, undefined, mindId)
        : replyCitations.get(pairingId);
      if (!access) {
        access = createAgentAccess(hostedAccessDeps, pairingId);
        replyCitations.set(pairingId, access);
      }
      let checked: ReturnType<typeof access.citationsNow>;
      try {
        checked = access.citationsNow(tokens, stored);
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        if (!scoped) replyCitations.delete(pairingId);
        if (!stored) return [];
        return tokens.flatMap((token) => {
          const saved = stored.get(token);
          return saved ? [saved] : [];
        });
      }
      return checked.flatMap(({ report, citation }, index) => {
        const token = tokens[index];
        return token && citation
          ? [
              {
                token,
                documentName: report.document ?? citation.documentName ?? "",
                quote: report.quote ?? citation.quote ?? "",
                citation,
              },
            ]
          : [];
      });
    },

    /**
     * Resolves sentence handles and inline quotes in a completed Note conversation reply into
     * durable Citation tokens before saving the reply (#3753, #3889).
     */
    persistReplyCitations(
      pairingId: string,
      reply: string,
      mindId?: string,
    ): PersistedReplyCitations {
      const safe = trimIncompleteCitationTail(reply, { landed: true });
      if (!safe.includes("[cite:") && !safe.includes("[:")) return { reply: safe, citations: [] };
      const scoped = mindId !== undefined && accessDeps.exampleNotes().includes(mindId);
      let access = scoped
        ? createAgentAccess(hostedAccessDeps, pairingId, undefined, mindId)
        : replyCitations.get(pairingId);
      if (!access) {
        access = createAgentAccess(hostedAccessDeps, pairingId);
        replyCitations.set(pairingId, access);
      }
      try {
        return access.persistReplyCitations(safe);
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        if (!scoped) replyCitations.delete(pairingId);
        return { reply: safe, citations: [] };
      }
    },

    /**
     * Read-only Citation preview for a streaming Note conversation reply: resolves complete
     * verified handles without writing to SQLite and trims unfinished trailing handles.
     */
    previewReplyCitations(
      pairingId: string,
      reply: string,
      mindId?: string,
      cache?: Map<string, Citation | null>,
    ): PersistedReplyCitations {
      const scoped = mindId !== undefined && accessDeps.exampleNotes().includes(mindId);
      let access = scoped
        ? createAgentAccess(accessDeps, pairingId, undefined, mindId)
        : replyCitations.get(pairingId);
      if (!access) {
        access = createAgentAccess(accessDeps, pairingId);
        replyCitations.set(pairingId, access);
      }
      try {
        return access.previewReplyCitations(reply, cache);
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        if (!scoped) replyCitations.delete(pairingId);
        return { reply: "", citations: [] };
      }
    },

    /**
     * The Folder a Note is in, with the parts its Documents' whole text is read in, for the request
     * the Note's conversation hands the connection's AI; null for one it doesn't reach (#3970).
     */
    folderParts(
      pairingId: string,
      folderId: string,
      startedVersion?: string | null,
      deliveryVerified = false,
    ): AgentNoteFolderParts | null {
      const started = {
        ...hostedAccessDeps,
        partBound: (id: string) => partBoundOf(id, true, startedVersion, deliveryVerified),
      };
      try {
        return createAgentAccess(started, pairingId).folderParts(folderId);
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        return null;
      }
    },

    noteFolderParts(
      pairingId: string,
      mindId: string,
      startedVersion?: string | null,
      deliveryVerified = false,
    ): AgentNoteFolderParts | null {
      // Counted as the run IncarnaMind starts with this request reads them.
      const started = {
        ...hostedAccessDeps,
        partBound: (id: string) => partBoundOf(id, true, startedVersion, deliveryVerified),
      };
      try {
        return createAgentAccess(started, pairingId).noteFolderParts(mindId);
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        return null;
      }
    },

    /** As `AgentAccess.examplesNotShared`, for a request asked in `mindId` (#4392). */
    examplesNotShared(pairingId: string, mindId: string): string | null {
      return createAgentAccess(hostedAccessDeps, pairingId, undefined, mindId).examplesNotShared();
    },

    draftTarget(
      pairingId: string,
      mindId: string,
      front: Pick<ConversationRun["front"], "mindId" | "selection" | "reviseProposal">,
      version?: string,
    ) {
      try {
        let active: AgentAccess | null = null;
        for (const entry of grants.values()) {
          if (entry.pairingId !== pairingId || entry.conversationMindId !== front.mindId) continue;
          const candidate = entry.activeAccess?.() ?? null;
          if (candidate) {
            active = candidate;
            break;
          }
        }
        return (active ?? createAgentAccess(hostedAccessDeps, pairingId)).draftTarget(
          mindId,
          front,
          version,
        );
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        return null;
      }
    },

    readNamed(pairingId: string, ref: AgentReadNamedRef) {
      let access = replyCitations.get(pairingId);
      if (!access) {
        access = createAgentAccess(hostedAccessDeps, pairingId);
        replyCitations.set(pairingId, access);
      }
      try {
        return access.readNamed(ref);
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        replyCitations.delete(pairingId);
        return null;
      }
    },

    /** The requests made about a Note, of the agents still connected, the newest first (#3419). */
    requestsFor(mindId: string): AgentRequest[] {
      return requests.forMind(mindId).map(shownRequest);
    },

    /** Local mode was turned on or off: pairings are paused or go on. */
    localModeChanged: changed,

    /** Drops told Note versions for Notes no longer live, so delete-and-restore cannot keep stale place state (#4033). */
    mindsChanged(): void {
      const live = new Set(accessDeps.minds().map((mind) => mind.id));
      forgetTold(accessDeps.versions, (_, mindId) => !live.has(mindId));
    },

    /** A model of IncarnaMind's own became ready, or none is now: each connection's Tool list follows (#3533). */
    modelChanged(ready: boolean): void {
      for (const open of connections.values()) {
        for (const connection of open) connection.modelChanged(ready);
      }
    },

    /** Tells the windows the settings changed, e.g. after a Skill was written. */
    announce: changed,

    /** Starts listening, if connecting agents was left on. */
    start: () => {
      try {
        forgetGone();
      } catch (error) {
        options.reportError(error);
      }
      if (!options.offered && (turnedOn() || livePairings().length > 0)) {
        options.log.info("agents.notOffered", {
          turnedOn: turnedOn(),
          pairings: livePairings().length,
        });
      }
      return syncListening();
    },

    /** Stops listening and closes every connection. Safe to call twice. */
    async close(): Promise<void> {
      if (closed) return;
      options.outsideUsage?.clear();
      closed = true;
      closing.abort();
      passageCites.flush();
      askedChecks.close();
      const stopping = listener;
      listener = null;
      // Release the listening socket before yielding so a restart on the same data folder
      // doesn't race an already-closed instance for the path (#1741).
      const stopped = stopping?.close();
      await listening;
      await stopped;
      await stopListening();
    },
  };
}

export type Agents = ReturnType<typeof createAgents>;
