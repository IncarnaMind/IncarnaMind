/** What a stand-in program does in one request, whichever way it talks (#5179). */
import type { AgentLaunch } from "../../../src/core/api";
import { MAX_LINE_BYTES } from "../../../src/main/agentStreamErrors";
import {
  type CallFault,
  never,
  type ProgramProcess,
  type Request,
  Wire,
  type WireEvents,
} from "./process";
import { type Answer, ToolLine } from "./toolLine";

/** One request's work, as the program would do it: the same for every way of talking. */
export type Act = (talk: Talk) => Promise<void>;

/** What the test hands the programs it starts, and what it hears of them. */
export interface Desk {
  /** IncarnaMind's server, as the run under way gave it. */
  launch(): AgentLaunch | null;
  act(): Act;
  /** The request under way, with what goes wrong in it. */
  request(): Request;
  host(what: string): Promise<void>;
  silent(now: boolean): void;
  minutes(again: () => void): void;
  /** Something passed between it and IncarnaMind, or a call of a Tool is under way. */
  heard(calling?: 1 | -1): void;
  started(process: ProgramProcess, wire: Wire): void;
  /** The version `--version` prints, or null for the one the stand-in was read from. */
  version(): string | null;
  /** The version it names once it talks. */
  talksAs(): string | null;
}

/** How a program was started. */
export interface Started {
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
}

/** The program's line to IncarnaMind's Tools, gone when it is. */
export async function toolsOf(desk: Desk, child: ProgramProcess): Promise<Tools> {
  const launch = desk.launch();
  const line = launch && (await ToolLine.open(launch));
  const tools: Tools = { line, outlives: false };
  if (line) child.once("close", () => !tools.outlives && line.close());
  return tools;
}

export interface Tools {
  /** Null once IncarnaMind takes no calls from it. */
  line: ToolLine | null;
  /** A call was already on its way when the User pressed Stop. */
  outlives: boolean;
}

export abstract class Talk {
  private nextCall = 1;
  /** IncarnaMind ended this turn: nothing more is said in it. */
  over = false;

  constructor(
    readonly prompt: string,
    private readonly wire: Wire,
    private readonly desk: Desk,
    private readonly tools: Tools,
  ) {}

  protected async send(message: object, label: string): Promise<void> {
    if (this.over) await never();
    await this.wire.send(message, label);
  }

  protected flush(): void {
    this.wire.flush();
  }

  abstract begin(): Promise<void>;
  abstract think(): Promise<void>;
  abstract say(text: string): Promise<void>;
  /** Asks the User before it runs a command of its own; whether they allowed it. */
  abstract ask(command: string): Promise<boolean>;
  abstract end(): Promise<void>;
  protected abstract callStarts(id: string, name: string, args: object): Promise<void>;
  protected abstract callEnds(id: string, name: string, args: object, got: Answer): Promise<void>;

  /** Calls one of IncarnaMind's Tools; `sent` is told what it is given once all of it is on its way. */
  async call(
    name: string,
    args: Record<string, unknown>,
    sent?: (given: Record<string, unknown>) => void,
  ): Promise<Answer> {
    const id = `call-${this.nextCall++}`;
    const fault = this.desk.request().call();
    const what: CallFault | undefined = fault?.what;
    const { tools } = this;
    const line = tools.line;
    const given = fault?.what === "calls with wrong arguments" ? wrong(args, fault.pick) : args;
    await this.callStarts(id, name, given);
    if (!line) return this.wire.halt();
    if (what === "calls after Stop") tools.outlives = true;
    if (
      what === "calls after Stop" ||
      what === "calls for a deleted Note" ||
      what === "calls for a changed Note"
    )
      await this.desk.host(what);
    if (what === "dies with a call half sent") {
      await line.cut(name, given);
      this.wire.child.exit(1);
      return never();
    }
    sent?.(given);
    this.desk.heard(1);
    const answered = line.call(name, given).finally(() => this.desk.heard(-1));
    if (what === "dies in a call") {
      this.wire.child.exit(1);
      return never();
    }
    if (what === "hangs in a call") {
      await answered;
      // Stopped meanwhile, it took the Stop: what hangs is the turn, not the program.
      if (this.over) return never();
      return this.wire.halt();
    }
    const again = what === "calls twice" ? line.call(name, given) : null;
    const got = await answered;
    await again;
    if (tools.outlives) {
      tools.outlives = false;
      if (this.wire.child.over) line.close();
    }
    await this.callEnds(id, name, given, got);
    return got;
  }
}

function wrong(args: Record<string, unknown>, pick: number): Record<string, unknown> {
  const keys = Object.keys(args);
  const key = keys[pick % Math.max(1, keys.length)] ?? "mindId";
  const others: unknown[] = [undefined, null, 7, "nothing-like-it", [], { seven: 7 }];
  return { ...args, [key]: others[pick % others.length] };
}

export function wireFor(
  desk: Desk,
  child: ProgramProcess,
  events: Pick<WireEvents, "service" | "stranger">,
): Wire {
  const wire = new Wire(
    child,
    {
      ...events,
      request: () => desk.request(),
      host: (what) => desk.host(what),
      silent: (now) => desk.silent(now),
      minutes: (again) => desk.minutes(again),
      heard: () => desk.heard(),
    },
    MAX_LINE_BYTES,
  );
  child.stdin.on("data", () => desk.heard());
  desk.started(child, wire);
  return wire;
}
