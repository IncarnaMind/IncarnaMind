/**
 * What a sealed run may call (ADR-0032, #4348). The program has IncarnaMind's server alone, each of
 * its Tools under a prefix of the server's name, and none of its own. A call by the bare name of one
 * of the Tools the run was given names nothing the program has, so the program refuses it itself,
 * nothing runs, and the model calls again: the run goes on. Any other call is a flag that didn't
 * hold, and stops the run. Every stop and every bare name is written down by the tool's name alone,
 * never its input, which may hold the User's words.
 */
import type { RequestTraceChannel } from "../core/agents/requestTrace";
import { AGENT_TOOLS } from "../core/api";
import { acpToolName } from "./acpAsks";
import { object } from "./agentCommand";

/** A model that names a Tool bare this many times in a row isn't correcting itself. */
const BARE_NAMES_IN_A_ROW = 3;

/** The most names of tools of its own a stop at the start writes down. */
const NAMES_SHOWN = 5;

/**
 * The run showed something no check run should: a flag didn't hold. The flags are what hold the
 * run to IncarnaMind's Tools; this only notices when they didn't, so anything it can't read stops.
 */
export class StrayRunError extends Error {
  constructor(what: string, program = "Claude Code") {
    super(`A check run on ${program} showed ${what}, so it was stopped.`);
    this.name = `StrayRunError (${what})`;
  }
}

/** A tool's name as a log line may hold it. */
const shown = (name: unknown) =>
  typeof name !== "string" || name === ""
    ? "a tool with no name"
    : /^[A-Za-z][\w.:-]{0,95}$/.test(name)
      ? name
      : "a name it can't show";

/** Names, as a log line may hold them, leaving out what isn't there. */
const shownNames = (...names: unknown[]) =>
  names
    .filter((name) => name !== undefined)
    .map(shown)
    .join(" ");

const named = (names: readonly unknown[]) =>
  names.length > NAMES_SHOWN
    ? `${names.slice(0, NAMES_SHOWN).map(shown).join(", ")} and ${names.length - NAMES_SHOWN} more`
    : names.map(shown).join(", ");

/** The calls a run makes by the bare name of one of its Tools, counted in a row and in all. */
export function bareNames(
  program: string,
  tools: readonly string[] | "all",
  trace?: RequestTraceChannel,
) {
  const given = new Set<string>(tools === "all" ? AGENT_TOOLS : tools);
  const counted = new Set<string>();
  let inARow = 0;
  let total = 0;
  /** Whether call `id` is told for the first time, as a call is told again in its whole message. */
  const first = (id: string) => {
    if (id === "") return true;
    if (counted.has(id)) return false;
    counted.add(id);
    return true;
  };
  const slip = (name: string, id: string) => {
    if (!first(id)) return null;
    inARow += 1;
    total += 1;
    if (inARow >= BARE_NAMES_IN_A_ROW) return `${name} without its prefix ${inARow} times in a row`;
    trace?.current()?.record("tool.bareName", { name, inARow, total });
    console.warn(
      `A check run on ${program} called ${name} without its prefix, which ${program} refuses; the run goes on (${inARow} in a row, ${total} in all).`,
    );
    return null;
  };
  return {
    /** A call of one of the run's Tools by its right name: the count in a row starts again. */
    ours(tool: unknown, id: string) {
      if (first(id) && typeof tool === "string" && given.has(tool)) inARow = 0;
    },
    /**
     * A call that isn't one of the run's Tools by its right name: `what` the run stops for, or
     * null for the bare `name` of one of them, call `id` counted once, until too many in a row.
     */
    stray(name: unknown, id: string, what: string): string | null {
      return typeof name === "string" && given.has(name) ? slip(name, id) : what;
    },
  };
}

type BareNames = ReturnType<typeof bareNames>;

/**
 * An item of a sealed run on Codex that isn't a call of its Tools: what the run stops for, or null.
 * From 0.178 Codex shows a call it refused, having no tool by that name, as a `tool_call` item.
 */
export const codexStrayItem = (bare: BareNames, item: Record<string, unknown>, id: string) =>
  bare.stray(
    item.type === "tool_call" ? item.tool : null,
    id,
    `an item of its own (${shownNames(item.type, item.server, item.tool) || "with no type"})`,
  );

/** A call over ACP, named by `name` or its `_meta`; never by its title, which may hold its input. */
export const acpStrayCall = (bare: BareNames, call: Record<string, unknown>, id: string) => {
  const name = acpToolName(call);
  return bare.stray(name, id, `a tool call outside IncarnaMind's server (${shown(name)})`);
};

/** A sealed run on Claude Code, whose start lists its tools and servers, each Tool `mcp__<server>__<tool>`. */
export function claudeStrayCalls(
  server: string,
  tools: readonly string[] | "all",
  trace?: RequestTraceChannel,
) {
  const prefix = `mcp__${server}__`;
  const bare = bareNames("Claude Code", tools, trace);
  return {
    /** Only IncarnaMind's server, connected, and only its Tools. */
    start(message: Record<string, unknown>) {
      const { tools: listed, mcp_servers: servers } = message;
      if (!Array.isArray(listed)) throw new StrayRunError("no list of its tools");
      const own = listed.filter((tool) => typeof tool !== "string" || !tool.startsWith(prefix));
      if (own.length > 0) throw new StrayRunError(`tools of its own at the start: ${named(own)}`);
      if (!Array.isArray(servers)) throw new StrayRunError("no list of its servers");
      const others = servers.map(object).filter((each) => each.name !== server);
      if (others.length > 0) {
        throw new StrayRunError(`another server: ${named(others.map((each) => each.name))}`);
      }
      if (servers.length !== 1 || object(servers[0]).status !== "connected") {
        throw new StrayRunError("IncarnaMind's server not connected");
      }
    },
    /** A call as it starts, and again in its whole message: the same call counts once. */
    call(part: Record<string, unknown>) {
      const { type, name } = part;
      if (typeof type !== "string" || !type.endsWith("tool_use")) return;
      if (type === "tool_use" && typeof name === "string" && name.startsWith(prefix)) {
        bare.ours(name.slice(prefix.length), typeof part.id === "string" ? part.id : "");
        return;
      }
      const id = typeof part.id === "string" ? part.id : "";
      const over = bare.stray(type === "tool_use" ? name : null, id, `a call to ${shown(name)}`);
      if (over !== null) throw new StrayRunError(over);
    },
  };
}
