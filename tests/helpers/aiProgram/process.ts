/**
 * A stand-in for an AI program that runs inside the test's own process, so thousands of its
 * failures can be tried in a minute (#5179): the child process our runner starts, and the wire it
 * talks on, which breaks at the message a fault names.
 */
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

/** Never resolves: a program that hangs, or has nothing more to do. */
export const never = () => new Promise<never>(() => undefined);

/** The child process our runner sees. It has no pid, so nothing on this computer is ever killed. */
export class ProgramProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  /** Ended, by itself or by us. */
  over = false;

  constructor() {
    super();
    // Written to after it ended, as an EPIPE our runner has to live with.
    this.stdin.on("error", () => undefined);
  }

  get asChild(): ChildProcess {
    return this as unknown as ChildProcess;
  }

  private inputOver = false;
  private working = 0;

  /** Each line it is sent, never in the moment it is written, as no other process could. */
  hears(line: (text: string) => void): void {
    createInterface({ input: this.stdin })
      .on("line", (text) => setImmediate(() => !this.over && line(text)))
      .on("close", () =>
        setImmediate(() => {
          this.inputOver = true;
          this.leaveIfDone();
        }),
      );
  }

  /** One request's work. A program whose input is over ends once it has nothing left to do. */
  async works(on: () => Promise<void>): Promise<void> {
    this.working++;
    await on();
    this.working--;
    this.leaveIfDone();
  }

  private leaveIfDone(): void {
    if (this.inputOver && this.working === 0) this.exit(0);
  }

  exit(code: number): void {
    if (this.over) return;
    this.over = true;
    this.exitCode = code;
    this.leave();
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.over) return false;
    this.over = true;
    this.signalCode = signal;
    this.leave();
    return true;
  }

  private leave(): void {
    if (!this.stdout.writableEnded) this.stdout.end();
    if (!this.stderr.writableEnded) this.stderr.end();
    // Only the "close" waits for the output to be read out, as with a real process.
    setImmediate(() => {
      this.emit("exit", this.exitCode, this.signalCode);
      setImmediate(() => this.emit("close", this.exitCode, this.signalCode));
    });
  }

  /** A command that only prints and ends, as `--version` does. */
  static printing(text: string, code = 0): ProgramProcess {
    const child = new ProgramProcess();
    child.stdout.write(text);
    setImmediate(() => child.exit(code));
    return child;
  }
}

/** What can go wrong with the program's own words, or with the program, at one of its messages. */
export const WIRE_FAULTS = [
  "dies",
  "hangs",
  "closes its output",
  "cuts a line in half",
  "sends a line in two pieces",
  "sends two lines in one",
  "sends a very long line",
  "sends a line past the limit",
  "sends words that aren't UTF-8",
  "sends an event we don't know",
  "leaves a field out",
  "sends a field of another type",
  "sends an event twice",
  "sends two events out of order",
  "reaches its limit",
  "is signed out",
  "loses the network",
  "is stopped by the User",
  "has its Note deleted",
  "has its Note changed",
  "has the app closed on it",
] as const;

/** What can go wrong with one of its calls of our Tools. */
export const CALL_FAULTS = [
  "calls with wrong arguments",
  "calls twice",
  "calls for a deleted Note",
  "calls for a changed Note",
  "calls after Stop",
  "dies in a call",
  "dies with a call half sent",
  "hangs in a call",
] as const;

/** What can go wrong while it waits for the User to answer its question. */
export const ASK_FAULTS = [
  "dies while it asks",
  "closes its output while it asks",
  "never hears the answer",
  "is stopped while it asks",
  "has its Note deleted while it asks",
  "has the app closed while it asks",
] as const;

export type AskFault = (typeof ASK_FAULTS)[number];
export type WireFault = (typeof WIRE_FAULTS)[number];
export type CallFault = (typeof CALL_FAULTS)[number];
export type Fault =
  | { on: "message"; at: number; what: WireFault; pick: number }
  | { on: "call"; at: number; what: CallFault; pick: number }
  | { on: "ask"; at: number; what: AskFault; pick: number };

/** Faults the program survives: its run goes on as if nothing had happened. */
export const HARMLESS: ReadonlySet<string> = new Set([
  "sends a line in two pieces",
  "sends a very long line",
  "sends an event we don't know",
]);

/** The parts of a message a fault can take away or change, each as the path to it. */
function fieldsOf(value: unknown, path: string[] = []): string[][] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => [
    [...path, key],
    ...fieldsOf(inner, [...path, key]),
  ]);
}

const kindOf = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

/** `pick` counts through the message's fields, and then again for each other type one can have. */
function changed(message: object, pick: number, how: "gone" | "other"): object {
  const copy = structuredClone(message) as Record<string, unknown>;
  const paths = fieldsOf(copy);
  const path = paths[pick % Math.max(1, paths.length)];
  if (!path) return copy;
  let holder = copy;
  for (const key of path.slice(0, -1)) holder = holder[key] as Record<string, unknown>;
  const last = path.at(-1) ?? "";
  if (how === "gone") delete holder[last];
  else {
    const was = kindOf(holder[last]);
    const others = [null, 7, "seven", ["seven"], { seven: 7 }, true].filter(
      (other) => kindOf(other) !== was,
    );
    holder[last] = others[Math.floor(pick / paths.length) % others.length];
  }
  return copy;
}

const line = (message: object) => `${JSON.stringify(message)}\n`;

/** What one request met, over every program started for it. */
export class Request {
  sent = 0;
  calls = 0;
  asks = 0;
  /** The faults that came to pass. */
  readonly done: Fault[] = [];
  readonly labels: string[] = [];
  /** What each message holds, as the paths a fault can break. */
  readonly fields: string[][][] = [];

  constructor(readonly faults: readonly Fault[] = []) {}

  private take(on: Fault["on"], at: number): Fault | undefined {
    const fault = this.faults.find((each) => each.on === on && each.at === at);
    if (fault) this.done.push(fault);
    return fault;
  }

  message(label: string, message: object) {
    this.labels.push(label);
    this.fields.push(fieldsOf(message));
    return this.take("message", this.sent++) as (Fault & { on: "message" }) | undefined;
  }

  call() {
    return this.take("call", this.calls++) as (Fault & { on: "call" }) | undefined;
  }

  ask() {
    return this.take("ask", this.asks++) as (Fault & { on: "ask" }) | undefined;
  }
}

/** What it says once its service failed it. */
export interface Failed {
  says: object[];
  /** It tries again and never gives up by itself: `says` holds a few minutes of that. */
  triesOn?: true;
  /** What it says once it gave up, minutes later. */
  gaveUp?: object[];
}

/** It asks its AI for nothing while a call or an ask of its own is open. */
const OPEN: ReadonlySet<string> = new Set([
  "call starts",
  "call",
  "call ends",
  "own call",
  "asks",
  "own call ends",
]);

export interface WireEvents {
  request(): Request;
  /** The User's side of a fault: Stop, or their Note deleted or changed meanwhile. */
  host(what: string): Promise<void>;
  /**
   * The program's own way to say, in place of `message`, that its service ended the request; null
   * while it hasn't asked its service for anything, and says `message` as ever.
   */
  service(what: "limit" | "signed-out" | "offline", message: object): Failed | null;
  /** Called again each time minutes pass, for as long as this request is the one under way. */
  minutes(again: () => void): void;
  /** An event of the program's that IncarnaMind doesn't know, harmless. */
  stranger(words: string): object;
  /** Whether it says and does nothing from now on, still running. */
  silent(now: boolean): void;
  heard(): void;
}

/** The program's output, which breaks at the messages its request's faults name. */
export class Wire {
  private held: object | null = null;
  private halted = false;
  /** Its service fails it as soon as it is asked for something in this request. */
  private later: { request: Request; what: "limit" | "signed-out" | "offline" } | null = null;

  constructor(
    readonly child: ProgramProcess,
    readonly events: WireEvents,
    /** The longest line IncarnaMind reads. */
    readonly longLine: number,
  ) {}

  /** What it says while a line of its is half out: one process never mixes two lines. */
  private behind: (string | Buffer)[] | null = null;

  private write(chunk: string | Buffer): void {
    if (this.behind) {
      this.behind.push(chunk);
      return;
    }
    this.events.heard();
    if (!this.child.over && !this.child.stdout.writableEnded) this.child.stdout.write(chunk);
  }

  halt(): Promise<never> {
    this.halted = true;
    this.events.silent(true);
    return never();
  }

  closeOutput(): Promise<never> {
    this.child.stdout.end();
    return this.halt();
  }

  async send(message: object, label = ""): Promise<void> {
    if (this.halted || this.child.over) await never();
    const request = this.events.request();
    const fault = request.message(label, message);
    const later = this.later?.request === request ? this.later.what : null;
    const text = line(message);
    const before = this.held;
    if (before) this.events.silent(false);
    this.held = null;
    if (fault) await this.broken(fault, message, label);
    else if (later) await this.service(later, message, label);
    else this.write(text);
    if (before) this.write(line(before));
    // Stopped meanwhile, as with the app that closed: it does nothing more.
    if (this.child.over) await never();
  }

  private async broken(
    fault: Fault & { on: "message" },
    message: object,
    label: string,
  ): Promise<void> {
    const text = line(message);
    switch (fault.what) {
      case "dies":
        this.child.exit(1);
        return never();
      case "hangs":
        return this.halt();
      case "closes its output":
        return this.closeOutput();
      case "cuts a line in half":
        this.write(`${text.slice(0, Math.floor(text.length / 2))}\n`);
        return;
      case "sends a line in two pieces": {
        const bytes = Buffer.from(text);
        // In the middle of a character of more than one byte, where there is one.
        const wide = bytes.findIndex((byte) => byte >= 0xc0);
        const cut = wide >= 0 ? wide + 1 : Math.floor(bytes.length / 2);
        this.write(bytes.subarray(0, cut));
        const behind: (string | Buffer)[] = [];
        this.behind = behind;
        await new Promise((resolve) => setImmediate(resolve));
        this.behind = null;
        for (const chunk of [bytes.subarray(cut), ...behind]) this.write(chunk);
        return;
      }
      case "sends two lines in one":
        this.write(`${text.trimEnd()}${text}`);
        return;
      case "sends a very long line":
        this.write(line(this.events.stranger("w".repeat(200_000))));
        this.write(text);
        return;
      case "sends a line past the limit": {
        const words = Buffer.alloc(1024 * 1024, "w");
        for (let sent = 0; sent <= this.longLine; sent += words.length) this.write(words);
        return;
      }
      case "sends words that aren't UTF-8": {
        const bytes = Buffer.from(text);
        const letter = bytes.lastIndexOf("e");
        if (letter >= 0) bytes[letter] = 0xff;
        this.write(bytes);
        return;
      }
      case "sends an event we don't know":
        this.write(line(this.events.stranger("something new")));
        this.write(text);
        return;
      case "leaves a field out":
        this.write(line(changed(message, fault.pick, "gone")));
        return;
      case "sends a field of another type":
        this.write(line(changed(message, fault.pick, "other")));
        return;
      case "sends an event twice":
        this.write(text);
        this.write(text);
        return;
      case "sends two events out of order":
        this.held = message;
        // Nothing follows while IncarnaMind waits on this one: the program is silent.
        setTimeout(() => this.held === message && this.events.silent(true), 50);
        return;
      case "reaches its limit":
        return this.service("limit", message, label);
      case "is signed out":
        return this.service("signed-out", message, label);
      case "loses the network":
        return this.service("offline", message, label);
      default:
        await this.events.host(fault.what);
        this.write(text);
    }
  }

  private async service(
    what: "limit" | "signed-out" | "offline",
    message: object,
    label: string,
  ): Promise<void> {
    const waits = what === "offline" && OPEN.has(label);
    const failed = waits ? null : this.events.service(what, message);
    this.later = failed ? null : { request: this.events.request(), what };
    if (!failed) return this.write(line(message));
    const say = (messages: object[]) => {
      for (const each of messages) this.write(line(each));
    };
    say(failed.says);
    if (failed.triesOn || failed.gaveUp) {
      this.events.minutes(() => {
        say(failed.gaveUp ?? failed.says);
        if (failed.gaveUp) this.events.minutes(() => undefined);
      });
      this.events.silent(true);
    }
    // The request is over, not the program, which waits for the next one.
    return never();
  }

  /** Nothing more comes: a message held back to go after the next one never had a next one. */
  flush(): void {
    if (this.held) this.write(line(this.held));
    this.held = null;
  }
}
