import type { OwnAiAsk, OwnAiClient, OwnAiDeliverPrompt, OwnAiPrompt } from "../adapters";
import type { AgentLaunch, NoteAnswer } from "../api";
import type { OwnAiProgress } from "./ownAiProgress";
import type { RequestTraceChannel } from "./requestTrace";

/** Parameters for one `OwnAiRunner.run` call. */
export interface OwnAiRunRequest {
  client: OwnAiClient;
  server: AgentLaunch;
  trace?: RequestTraceChannel;
  /** Identifies a warm turn-gated MCP lease when reusing a warm conversation process or server pool. */
  leaseKey?: string;
  /**
   * Resolves once IncarnaMind's grant server finishes answering `tools/list` after this call
   * subscribes, so agents whose MCP servers connect asynchronously can wait before sending a
   * prompt (#3966).
   */
  waitForToolsListed?(signal: AbortSignal, fresh?: boolean): Promise<void>;
  /** False when a warm lease's MCP child connection died between turns, forcing a cold restart. */
  toolsAlive?(): boolean;
  tools: readonly string[] | "all";
  /**
   * The agent works with its own tools too, on the User's own settings for it (#3653): beside
   * IncarnaMind's server it keeps what it can do by itself, IncarnaMind's instructions are added
   * to its own, and each question it asks goes to `ask`, answered as the User answers it.
   * `signal` aborts when the agent withdraws the question or the run ends. Absent: none of its
   * own tools, and nothing it may ask is allowed (ADR-0032).
   */
  own?: {
    ask(asked: OwnAiAsk, signal: AbortSignal): Promise<NoteAnswer>;
    /**
     * Hands the run, once, how to send the agent the requests the User sends while it goes
     * (#3765), each with an id its "taken" step names. The agent takes them in order, at its next
     * step or once its reply ends, and the run goes on until each one has its answer. `takeBack`,
     * where the run can, withdraws one the agent has not taken yet: whether it did.
     */
    meanwhile?(
      send: (id: string, prompt: OwnAiPrompt) => void,
      takeBack?: (id: string) => boolean,
    ): void;
  };
  instructions: string;
  /**
   * The rules a whole check judges by, for an agent that keeps `instructions` as the session's own
   * through clearing and compaction: added to them, and `held` called before the agent starts, its
   * pages name them. Left alone, each page brings them (#4036).
   */
  rules?: { readonly text: string; held(): void };
  prompt: string;
  deliverPrompt?: OwnAiDeliverPrompt;
  /** Optional deferred prompt builder invoked after `initialize` reports the program's version (#4043). */
  buildPrompt?(): string;
  /** Called once `initialize` reports the program's version when the run configured its output limit (#4043). */
  onProgramVersion?(version: string | null): void;
  /** Reports whether the active tool-call delivery path is verified to carry a larger part without cutting it (#3948). */
  onPartDelivery?(verified: boolean): void;
  /** Called once all open Codex tool calls and yielded cells settle cleanly without truncation (#3948). */
  onDeliverySettled?(): void;
  /** Called if the program truncates one of IncarnaMind's own Tool results despite raised limits (#4043, #3948). */
  onOutputTruncated?(keptFraction?: number): void;
  conversation?: { key: string; sessionId: string; resume: boolean };
  /** One of the values a run's "models" step gave; absent: the agent's own default. */
  model?: string;
  /**
   * The agent's permission mode chosen by the input for the conversation (#3765): the run starts
   * in `start`, and each mode `hear`'s listener is given while it runs is asked of the agent at
   * once, which takes it from its next step; one it refuses is heard as a "modeRefused" step.
   * No `start`: the User's own settings for the agent. Nothing is written to those settings.
   */
  modes?: {
    start?: string;
    hear(listener: (mode: string, restore?: boolean) => void): () => void;
  };
  /**
   * Asks the agent, in this run's own process and before the prompt goes, which models it
   * offers: a question it answers itself, with no model call. Heard as a "models" step.
   */
  listModels?: boolean;
  /** Hears what the run is doing as it goes: its words as they come, each call as it starts. */
  progress?(step: OwnAiProgress): void;
  /**
   * Called once, as the request is about to reach the agent's model; a run that ends before it
   * sent nothing. One that ends "unsupported" always ends before it.
   */
  started?(): void;
  signal: AbortSignal;
  /**
   * How `signal` ended (#4144): `stopSignal` aborts, before it, only when the User pressed Stop,
   * which may let the agent end its turn gracefully; `hardStop` on any other stop, as a Note leaving
   * its reach, even one that comes while the User's Stop lets the turn end, and stops it at once.
   */
  stops?: { stopSignal: AbortSignal; hardStop: AbortSignal };
}
