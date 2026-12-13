/**
 * What a sealed run may call (ADR-0032, #4348). The program has IncarnaMind's server alone, each of
 * its Tools under a prefix of the server's name, and none of its own. A call by the bare name of one
 * of the Tools the run was given names nothing the program has, so the program refuses it, nothing
 * runs, and the model calls again: the run goes on for as long as all the program shows of that call
 * is that it was asked for and refused. Anything more, as a call going ahead, done or giving back
 * what it found, says a tool ran, and any other call says a flag didn't hold: both stop the run.
 * Every stop and every bare name is written down by the tool's name alone, never its input, which
 * may hold the User's words.
 */
import type { RequestTraceChannel } from "../core/agents/requestTrace";
import { AGENT_TOOLS } from "../core/api";
import { acpToolName } from "./acpAsks";
import { object } from "./agentCommand";

/** A model that names a Tool bare this many times in a row isn't correcting itself, */
const BARE_NAMES_IN_A_ROW = 3;
/** nor one that does it this many times in a run, whatever right calls it makes between. */
const BARE_NAMES_IN_A_RUN = 10;

/** The most names of tools of its own a stop at the start writes down. */
const NAMES_SHOWN = 5;

/** What a program shows of a call: asked for and not answered yet, refused, or that it ran. */
export type CallShown = "asked" | "refused" | "ran";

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

/**
 * A name as a log line may hold it: one word, as a tool's or a mode's is. A word of a Document's
 * may pass as one, the price of knowing which tool a run stopped for.
 */
export const shown = (name: unknown, none = "a tool with no name") =>
  typeof name !== "string" || name === ""
    ? none
    : /^[A-Za-z][\w.:-]{0,95}$/.test(name)
      ? name
      : "a name it can't show";

/** Names, as a log line may hold them, leaving out what isn't there. */
const shownNames = (...names: unknown[]) =>
  names
    .filter((name) => name !== undefined)
    .map((name) => shown(name))
    .join(" ");

const named = (names: readonly unknown[]) =>
  names.length > NAMES_SHOWN
    ? `${names
        .slice(0, NAMES_SHOWN)
        .map((name) => shown(name))
        .join(", ")} and ${names.length - NAMES_SHOWN} more`
    : names.map((name) => shown(name)).join(", ");

/** The calls a run makes by the bare name of one of its Tools: what each showed, and how many. */
export function bareNames(
  program: string,
  tools: readonly string[] | "all",
  trace?: RequestTraceChannel,
) {
  const given = new Set<string>(tools === "all" ? AGENT_TOOLS : tools);
  const bare = new Map<string, { name: string; refused: boolean }>();
  const right = new Set<string>();
  let inARow = 0;
  let total = 0;
  const ran = (name: string) => `a call to ${name} without its prefix that ${program} ran`;
  const count = (name: string) => {
    inARow += 1;
    total += 1;
    if (inARow >= BARE_NAMES_IN_A_ROW) return `${name} without its prefix ${inARow} times in a row`;
    if (total >= BARE_NAMES_IN_A_RUN) return `${name} without its prefix ${total} times in the run`;
    trace?.current()?.record("tool.bareName", { name, inARow, total });
    console.warn(
      `A check run on ${program} called ${name} without its prefix, which ${program} refuses; the run goes on (${inARow} in a row, ${total} in all).`,
    );
    return null;
  };
  return {
    /** A new call of one of the run's Tools by its right name: the count in a row starts again. */
    ours(tool: unknown, id: string) {
      if (id === "" || right.has(id) || typeof tool !== "string" || !given.has(tool)) return;
      right.add(id);
      inARow = 0;
    },
    /**
     * A call that isn't one of the run's Tools by its right name: `what` the run stops for, or null
     * while it is the bare `name` of one of them that its program `shows` asked for or refused. A
     * call told again by its `id` counts once, and one asked for again once refused, again. One
     * asked for with no id can't be followed to its answer.
     */
    stray(name: unknown, id: string, what: string, shows: CallShown): string | null {
      if (typeof name !== "string" || !given.has(name)) return what;
      if (shows === "ran") return ran(name);
      if (id === "" && shows === "asked") return `a call to ${name} without its prefix or an id`;
      const before = bare.get(id);
      if (id !== "") bare.set(id, { name, refused: shows === "refused" });
      const again =
        before !== undefined && before.name === name && !(before.refused && shows === "asked");
      return again ? null : count(name);
    },
    /** The program's answer to call `id`: for a bare call, anything but its refusal says it ran. */
    answered(id: string, refused: boolean): string | null {
      const call = bare.get(id);
      if (call === undefined) return null;
      if (!refused) return ran(call.name);
      call.refused = true;
      return null;
    },
  };
}

type BareNames = ReturnType<typeof bareNames>;

/** What a Codex item may carry and still be one it refused: its name, and that it failed. */
const CODEX_REFUSAL = new Set(["id", "type", "tool", "status", "error"]);

/**
 * An item of a sealed run on Codex that isn't a call of its Tools: what the run stops for, or null.
 * From 0.178 Codex shows a call it answered with no tool of its own as a `tool_call` item of the
 * name alone, once answered (PR 66906); its check before the run proved it was given no tool by a
 * bare name, so that answer was its refusal. An item with a server, what the call gave back, or a
 * status but failed, ran.
 */
export const codexStrayItem = (
  bare: BareNames,
  item: Record<string, unknown>,
  id: string,
  answered: boolean,
) =>
  bare.stray(
    item.type === "tool_call" ? item.tool : null,
    id,
    `an item of its own (${shownNames(item.type, item.server, item.tool) || "with no type"})`,
    Object.keys(item).some((key) => !CODEX_REFUSAL.has(key)) ||
      (item.status !== undefined && item.status !== "failed")
      ? "ran"
      : answered || item.status === "failed"
        ? "refused"
        : "asked",
  );

const something = (value: unknown) =>
  value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0);

/** Whether an ACP call gave anything back: what it found, or what it did. */
const gaveBack = (call: Record<string, unknown>) =>
  something(call.rawOutput) || something(call.content);

/**
 * A call over ACP, named by `name` or its `_meta`, never by its title, which may hold its input:
 * refused once it failed, asked for while pending with nothing given back, and anything else ran.
 */
export const acpStrayCall = (bare: BareNames, call: Record<string, unknown>, id: string) => {
  const name = acpToolName(call);
  const status = call.status ?? "pending";
  return bare.stray(
    name,
    id,
    `a tool call outside IncarnaMind's server (${shown(name)})`,
    status === "failed" ? "refused" : status === "pending" && !gaveBack(call) ? "asked" : "ran",
  );
};

/** A sealed run on Claude Code, whose start lists its tools and servers, each Tool `mcp__<server>__<tool>`. */
export function claudeStrayCalls(
  server: string,
  tools: readonly string[] | "all",
  trace?: RequestTraceChannel,
) {
  const prefix = `mcp__${server}__`;
  const bare = bareNames("Claude Code", tools, trace);
  const idOf = (value: unknown) => (typeof value === "string" ? value : "");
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
        bare.ours(name.slice(prefix.length), idOf(part.id));
        return;
      }
      const what = `a call to ${shown(name)}`;
      const over = bare.stray(type === "tool_use" ? name : null, idOf(part.id), what, "asked");
      if (over !== null) throw new StrayRunError(over);
    },
    /** Claude Code's answer to a call, which for a bare name is "No such tool available", an error. */
    answered(part: Record<string, unknown>) {
      const over = bare.answered(idOf(part.tool_use_id), part.is_error === true);
      if (over !== null) throw new StrayRunError(over);
    },
  };
}
