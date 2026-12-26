/**
 * The four things a User waits for from their own AI, asked of a stand-in program that breaks, and
 * what must hold however it broke (#5179). The core, its Tools and the app's own runner are the
 * real ones; only the program is not.
 */

import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format } from "node:util";
import { vi } from "vitest";
import type { AgentLaunch, NoteTurnEvent, OwnAiCheckEnd } from "../../../src/core/api";
import { createOwnAi } from "../../../src/main/ownAi";
import { claimSpans } from "../../../src/renderer/src/editor/claimChecks";
import { startAgentsCore } from "../agents";
import { checkingModel } from "../checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../documents";
import { connectToFileCheck } from "../fileChecks";
import { connectToMind, type MindClient } from "../mindClient";
import { editMind, note, readMind, shownWithChanges, writeMind } from "../minds";
import { startAcp } from "./acp";
import { ACTS, LOG, NEW_LINE, REPLY, Said, SECRET, type Work } from "./acts";
import { startClaude } from "./claude";
import { startCodex } from "./codex";
import { computer, minutesPass } from "./mocks";
import { type AskFault, type Fault, HARMLESS, ProgramProcess, Request, type Wire } from "./process";
import type { Act, Desk, Started } from "./talk";

/** What the User reads where the program's service ended the work. */
const SERVICE_TOLD: Partial<Record<string, string>> = {
  "reaches its limit": "plan-limit",
  "is signed out": "signed-out",
};

/**
 * What they read without a network, on a computer that has one: that the service couldn't be
 * reached only where the program says so by a type, never by its words. Qwen Code and a check's
 * Codex give none and try on until they are stopped; Goose gives up, in words of its own.
 */
function offlineTold(program: Program, work: Work): string {
  if (program === "goose") return "service";
  const checks = work === "note check" || work === "file check";
  return program === "qwen-code" || (program === "codex" && checks) ? "stalled" : "offline";
}

interface Way {
  command: string;
  /** A version newer than the one the stand-in was read from. */
  newer: string;
  start(started: Started, desk: Desk): ProgramProcess;
  /** Whether it can run a check of its own, or only a Note's conversation. */
  checks: boolean;
}

const WAYS = {
  "claude-code": { command: "claude", newer: "2.2.0", start: startClaude, checks: true },
  codex: { command: "codex", newer: "0.171.0", start: startCodex, checks: true },
  opencode: { command: "opencode", newer: "2.5.0", start: startAcp("opencode"), checks: true },
  "qwen-code": { command: "qwen", newer: "0.30.0", start: startAcp("qwen-code"), checks: true },
  goose: { command: "goose", newer: "1.62.0", start: startAcp("goose"), checks: false },
} satisfies Record<string, Way>;
export type Program = keyof typeof WAYS;
export const PROGRAMS = Object.keys(WAYS) as Program[];
export const worksOf = (program: Program): Work[] =>
  WAYS[program].checks
    ? ["question", "writing", "note check", "file check"]
    : ["question", "writing"];

const LINES = LOG.slice(0, 4);

/** What can become of the program between two requests. */
export const CHANGES = [
  "is updated",
  "is updated and talks as the version before",
  "is removed",
  "is too old",
  "can't be started",
  "says no version",
] as const;
export type Change = (typeof CHANGES)[number];
/** After these it still does all it did. */
const STILL_WORKS: ReadonlySet<Change> = new Set([
  "is updated",
  "is updated and talks as the version before",
]);

export interface Outcome {
  /** How the request ended, as the window hears it. */
  state: string;
  problem: string | null;
  reply?: string;
  request: Request;
  /** What didn't hold. */
  broken: string[];
}

/** How long a request may still be under way once its program is over or silent. */
const WAIT_MS = 30_000;
/** Nothing passed for so long, though neither side is known to be done: each waits for the other. */
const STUCK_MS = 1_500;
/** The window hears of a request's progress no more often than now and then. */
const TOLD_MS = 1_000;
const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

type CheckOutcome = Pick<OwnAiCheckEnd, "outcome"> & { problem: string | null };

export type World = Awaited<ReturnType<typeof startWorld>>;

/** A User with `program` connected, a log in their Library, and nothing asked yet. */
export async function startWorld(program: Program) {
  const way: Way = WAYS[program];
  const bin = await realpath(await mkdtemp(join(tmpdir(), "stray-program-")));
  const path = join(bin, way.command);
  let installs = 0;
  const install = async () => {
    await writeFile(path, `#!/bin/sh\n# ${"i".repeat(++installs)}\nexit 0\n`);
    await chmod(path, 0o755);
    if (process.platform === "win32") await writeFile(`${path}.cmd`, "@exit /b 0\r\n");
  };
  await install();
  await mkdir(join(bin, "scratch"));
  const environment = {
    PATH: bin,
    HOME: join(bin, "home"),
    XDG_CONFIG_HOME: join(bin, "config"),
    XDG_DATA_HOME: join(bin, "data"),
  };
  computer.environment = environment;

  const said: string[] = [];
  for (const how of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, how).mockImplementation((...words) => {
      said.push(format(...words));
    });

  let launch: AgentLaunch | null = null;
  let act: Act = async () => undefined;
  let request = new Request();
  let silent = false;
  let heardAt = 0;
  let calling = 0;
  /** What the program says again each time minutes pass, still trying. */
  let again: (() => void) | null = null;
  /** The User was told it can't reach its service. */
  let unreached = false;
  let change: Change | null = null;
  let host: (what: string) => Promise<void> = async () => undefined;
  let wire: Wire | null = null;
  let running: ProgramProcess[] = [];
  const desk: Desk = {
    launch: () => launch,
    act: () => act,
    request: () => request,
    host: (what) => host(what),
    silent: (now) => {
      silent = now;
    },
    minutes(says) {
      again = says;
    },
    heard(call) {
      heardAt = Date.now();
      calling += call ?? 0;
    },
    started(process, its) {
      running.push(process);
      wire = its;
      process.once("exit", () => {
        silent = false;
        again = null;
      });
    },
    version: () =>
      change === "is too old" ? "0.0.9" : change?.startsWith("is updated") ? way.newer : null,
    talksAs: () => (change === "is updated" ? way.newer : null),
  };
  computer.spawn = async (_command, args, { cwd = bin, env, replaceEnv }) => {
    if (!existsSync(path)) throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
    if (change === "can't be started")
      throw Object.assign(new Error("spawn EACCES"), { code: "EACCES" });
    if (change === "says no version" && args.includes("--version"))
      return ProgramProcess.printing("", 1).asChild;
    return way.start({ args, cwd, env: { ...(!replaceEnv && environment), ...env } }, desk).asChild;
  };

  const turns = new Map<string, NoteTurnEvent>();
  const ends: OwnAiCheckEnd[] = [];
  const open = async (dataDir?: string) => {
    const real = createOwnAi({
      conversations: join(bin, "conversations"),
      stopGraceMs: 50,
      initializeMs: 3_000,
      settleMs: 20,
      acpToolsReadyMs: 1_000,
      acpToolsSettleMs: 1,
      acpStepMs: 1_000,
      acpScratchRoot: join(bin, "scratch"),
    });
    const ownAi = new Proxy(real, {
      get(target, key, receiver) {
        if (key !== "run") return Reflect.get(target, key, receiver);
        return (given: Parameters<typeof real.run>[0]) => {
          launch = given.server;
          return target.run(given);
        };
      },
    });
    const started = await startAgentsCore(
      checkingModel({}, []),
      { ownAi },
      { modelSetUp: false, ...(dataDir && { dataDir }) },
    );
    started.core.on(
      "consent.requested",
      ({ requestId }) => void started.core.respondToConsent(requestId, true),
    );
    started.core.on("agents.noteTurn", (turn) => {
      turns.set(turn.turnId, turn);
      unreached ||= turn.quiet === "unreached";
    });
    started.core.on("agents.ownCheckQuiet", ({ quiet }) => {
      unreached ||= quiet === "unreached";
    });
    started.core.on("agents.ownCheck", (end) => ends.push(end));
    return { ...started, real };
  };
  let app = await open();
  let appClosed = false;

  const sources = await createSourceFolder();
  const [stations] = await addAndProcess(app.core, [
    await writeSourceFile(sources, "Stations.md", ["# Stations", "", ...LOG].join("\n\n")),
  ]);
  if (!stations) throw new Error("The log wasn't added.");
  const coast = await app.core.createLibraryGroup({ name: "Coast", description: "" });
  await app.core.assignDocumentGroup(stations.id, coast.id);
  await app.core.setAgentsEnabled(true);
  await app.core.connectAgent({
    name: "The User's AI",
    client: program,
    folderIds: [coast.id],
    propose: true,
  });
  let files = 0;

  /** Waits until `over` holds, letting minutes pass whenever the program is silent. */
  async function until(over: () => boolean | Promise<boolean>): Promise<boolean> {
    const deadline = Date.now() + WAIT_MS;
    // What it said last is read first: only then has it been silent for minutes.
    for (let quiet = 0; !(await over()); quiet = silent ? quiet + 1 : 0) {
      if (Date.now() > deadline) return false;
      // Only once something went wrong: a request that goes well is slow, never stuck.
      const stuck =
        request.done.some(({ what }) => !HARMLESS.has(what)) &&
        calling === 0 &&
        Date.now() - heardAt > STUCK_MS;
      // What it tells the User shows long before minutes pass.
      const untold = again !== null && !unreached && Date.now() - heardAt < TOLD_MS;
      if ((quiet > 5 || stuck) && !untold) {
        if (minutesPass() === "stall") quiet = 0;
        if (again) {
          again();
          quiet = 0;
        }
      }
      await tick();
    }
    return true;
  }

  /** What a press comes to; its program may hang, or the app close, before the press has an answer. */
  async function pressing<T>(press: Promise<T>, broken: string[]): Promise<T | null> {
    let answered = false;
    const over = () => {
      answered = true;
    };
    press.then(over, over);
    await until(() => answered || appClosed);
    if (!appClosed && answered) return press;
    if (!appClosed) broken.push("the press never had an answer");
    press.catch(() => undefined);
    return null;
  }

  function reset(faults: readonly Fault[], what: Act) {
    request = new Request(faults);
    act = what;
    silent = false;
    again = null;
    unreached = false;
    calling = 0;
    heardAt = Date.now();
  }

  async function closeApp() {
    if (appClosed) return;
    appClosed = true;
    await app.core.close();
  }

  /** The app started again after it closed, as the User finds it. */
  async function reopened(broken: string[]) {
    if (!appClosed) return false;
    if (!(await until(() => running.every((each) => each.over))))
      broken.push("a program outlived the app");
    await closeApp();
    app = await open(app.dataDir);
    appClosed = false;
    return true;
  }

  /** A program still at work once its request is over; one may wait for the next question. */
  async function left(kept: number): Promise<string[]> {
    const gone = await until(() => {
      running = running.filter((each) => !each.over);
      return running.length <= kept;
    });
    return gone ? [] : [`${running.length} programs were left running`];
  }

  function logged(broken: string[], failed: boolean) {
    if (failed && app.log.lines.length + said.length === 0)
      broken.push("it failed and the log says nothing");
    for (const line of [...app.log.lines, ...said])
      if (line.includes(SECRET))
        broken.push(`the log holds the User's words: ${line.slice(0, 300)}`);
    app.log.lines.length = 0;
    said.length = 0;
  }

  /** What only sends more than it must, or in other pieces, may not cost the User their answer. */
  const harmless = () =>
    request.done.length > 0 && request.done.every(({ what }) => HARMLESS.has(what));

  /** Paragraph 2 may hold the change whole, waiting for the User: only a window at work applies it. */
  function asWritten(shown: string[], text: string[], mayWait: boolean): boolean {
    const [now, waiting] = [text.join("\n"), shown.join("\n")];
    if (waiting === now) return true;
    const rejected = waiting.replace(/\{\+.*?\+\}/g, "").replace(/\[-(.*?)-\]/g, "$1");
    const accepted = waiting.replace(/\[-.*?-\]/g, "").replace(/\{\+(.*?)\+\}/g, "$1");
    const whole = text.map((line, at) => (at === 1 ? NEW_LINE : line)).join("\n");
    return mayWait && rejected === now && accepted === whole;
  }

  const textOf = (client: Pick<MindClient, "blocks">) =>
    readMind(client).children.map((block) => block.textContent);

  async function whileAsking(what: AskFault, answer: () => Promise<void>) {
    switch (what) {
      case "dies while it asks":
        running.at(-1)?.exit(1);
        return;
      case "closes its output while it asks":
        void wire?.closeOutput();
        return;
      case "never hears the answer":
        void wire?.halt();
        await answer();
        return;
      default:
        await host(what);
    }
  }

  interface Written {
    mindId: string;
    /** The app closed, or the Note was deleted, before its window could put a change in. */
    waits: boolean;
    client: MindClient;
    /** Its paragraphs, as the User last wrote them. */
    text: string[];
    deleted: boolean;
    /** They rewrote the paragraph the program had read: nothing of its own may land on that. */
    held: boolean;
  }

  /** One request typed at the Note's foot, and what the window hears until it ends. */
  async function asked(mind: Written, work: Work) {
    const broken: string[] = [];
    const { mindId } = mind;
    const words = `What did ${SECRET} log?`;
    const start = await pressing(app.core.askInNote({ mindId, words }), broken);
    if (!start) {
      await reopened(broken);
      return { broken, end: null, problem: "the app closed" };
    }
    if (start.kind !== "started") {
      const problem = "problem" in start ? String(start.problem) : start.kind;
      return { broken, end: null, problem };
    }
    let answered = "";
    const over = await until(async () => {
      if (appClosed) return true;
      const turn = turns.get(start.turnId);
      if (turn?.state !== "working") return turn !== undefined;
      const question = turn.questions[0];
      if (question && question.id !== answered) {
        answered = question.id;
        const answer = () =>
          app.core.answerInNote(
            start.conversationId,
            question.id,
            question.answers.at(-1) ?? "once",
          );
        const fault = request.ask();
        await (fault ? whileAsking(fault.what, answer) : answer());
      }
      return false;
    });
    if (await reopened(broken)) {
      const [last] = (await app.core.noteConversation(start.conversationId)).slice(-1);
      if (last?.outcome === "working") broken.push("the request reads as working after a restart");
      if (!mind.deleted) {
        mind.client = await connectToMind(app.core, mindId);
        mind.waits = shownWithChanges(mind.client).join("\n") !== mind.text.join("\n");
        if (!asWritten(shownWithChanges(mind.client), mind.text, work === "writing"))
          broken.push(`the User's words changed: ${JSON.stringify(shownWithChanges(mind.client))}`);
      }
      return { broken, end: null, problem: "the app closed" };
    }
    const end = turns.get(start.turnId) ?? null;
    if (!over || !end) {
      broken.push("the request never ended");
      await app.core.stopInNote(start.conversationId);
      if (!(await until(() => turns.get(start.turnId)?.state !== "working")))
        broken.push("Stop didn't end it");
      return { broken, end, problem: null };
    }
    if (end.state === "failed" && end.problem === null) broken.push("it failed and says nothing");
    // What it changed, or a command it ran, stays to be seen and is answer enough (#3897).
    const did = end.applied.length > 0 || request.asks > 0;
    if (end.state === "landed" && end.problem === null && end.reply.trim() === "" && !did)
      broken.push("it reads as answered and says nothing");
    if (end.questions.length > 0) broken.push("a question stays on a request that is over");
    if (harmless() && end.reply !== REPLY)
      broken.push(`a harmless thing cost the answer: ${end.state} ${end.problem} ${end.reply}`);
    await mind.client.settled();
    // The window of a deleted Note is gone, and with it whoever would put the change in.
    if (end.applied.length > 0 && !mind.deleted) {
      const done = await app.core.applyAskedChanges({
        answerId: end.turnId,
        mindId,
        requests: end.applied.map((each) => each.request),
      });
      await mind.client.settled();
      const written = textOf(mind.client);
      const whole = mind.text.map((text, at) => (at === 1 && !mind.held ? NEW_LINE : text));
      if (work !== "writing" || written.join("\n") !== whole.join("\n"))
        broken.push(`the Note holds part of a change: ${JSON.stringify(written)}`);
      await app.core.undoAskedChanges(done?.undoId ?? "");
      await mind.client.settled();
    }
    const mayWait = (mind.waits || mind.deleted) && !mind.held;
    if (!asWritten(shownWithChanges(mind.client), mind.text, mayWait))
      broken.push(`the User's words changed: ${JSON.stringify(shownWithChanges(mind.client))}`);
    return { broken, end, problem: end.problem };
  }

  async function newNote(): Promise<Written> {
    const mind = await app.core.createMind({ title: "Tides", folderId: coast.id });
    const client = await connectToMind(app.core, mind.id);
    writeMind(
      client,
      LINES.map((line) => note(line)),
    );
    await client.settled();
    return { mindId: mind.id, client, text: [...LINES], waits: false, deleted: false, held: false };
  }

  /** The User writes another line of the Note while the program works. */
  async function writeOver(mind: Written, at: number, line: string) {
    editMind(mind.client, (blocks) => blocks.map((block, n) => (n === at ? note(line) : block)));
    mind.text = mind.text.map((text, n) => (n === at ? line : text));
    await mind.client.settled();
  }

  /** What the User, or the app, does while the program works. */
  function meanwhile(does: {
    /** Whether the item is gone already: nobody deletes or stops it then. */
    gone(): boolean;
    remove(): Promise<void>;
    change(): Promise<void>;
    stop(): Promise<void>;
  }) {
    const seen = { stopped: false };
    host = async (what) => {
      if (does.gone() && !what.includes("closed")) return;
      if (what.includes("deleted")) await does.remove();
      else if (what.includes("changed")) await does.change();
      else if (what.includes("closed")) await closeApp();
      else {
        seen.stopped = true;
        await does.stop();
      }
    };
    return seen;
  }

  /** The program after `to` happened to it, or as it was at first. */
  async function becomes(to: Change | null) {
    change = to;
    await install();
    if (to === "is removed") {
      await rm(path);
      await rm(`${path}.cmd`, { force: true });
    }
  }

  /** What a request must come to while the program is as `change` left it. */
  function afterChange(state: string, problem: string | null): string[] {
    if (!change) return [];
    // Qwen Code runs a check only in the versions whose own Tools are known, and says so.
    const unread = program === "qwen-code" && problem === "check-unsupported";
    if (STILL_WORKS.has(change) && !unread)
      return state === "landed" ? [] : [`a program that ${change} cost the answer: ${problem}`];
    return state === "landed" || problem !== null ? [] : [`it ${change} and nothing says so`];
  }

  /** Where its service ended the work, why must be what is told, at the start as in the middle. */
  function rightReason(
    work: Work,
    met: Request,
    state: string,
    problem: string | null,
    seen: boolean,
  ): string[] {
    const [fault, other] = met.done;
    if (!fault || other) return [];
    const lost = fault.what === "loses the network";
    const told = lost ? offlineTold(program, work) : SERVICE_TOLD[fault.what];
    // The settings Codex keeps on the computer are read before a check, and no service is asked.
    if (!told || state !== "failed" || problem === "settings-unreadable") return [];
    const wrong = told === problem ? [] : [`it ${fault.what} and the User reads ${problem}`];
    if (seen !== (lost && program !== "goose"))
      wrong.push(
        `it ${fault.what} and "can't reach its AI service" was ${seen ? "" : "never "}told`,
      );
    return wrong;
  }

  /** A question or a change in a new Note, broken by `faults`, then the same asked again. */
  async function conversation(
    work: Work,
    faults: readonly Fault[],
    to: Change | null,
  ): Promise<Outcome> {
    const mind = await newNote();
    if (to) {
      // One waits, warm, for the next question when the program changes.
      reset([], ACTS[work](new Said()));
      await asked(mind, work);
      await becomes(to);
    }
    const user = meanwhile({
      gone: () => mind.deleted,
      async remove() {
        mind.deleted = true;
        await app.core.deleteMind(mind.mindId);
      },
      async change() {
        mind.held = said.read;
        await writeOver(mind, 1, `${SECRET} station 2 was moved inland.`);
      },
      async stop() {
        const turn = [...turns.values()].findLast(({ mindId }) => mindId === mind.mindId);
        if (turn) await app.core.stopInNote(turn.conversationId);
      },
    });
    const said = new Said();
    reset(faults, ACTS[work](said));
    const { broken, end, problem } = await asked(mind, work);
    const seen = unreached;
    mind.held = false;
    const met = request;
    broken.push(...afterChange(end?.state ?? "refused", problem));
    broken.push(...rightReason(work, met, end?.state ?? "refused", problem, seen));
    if (end?.said && end.reply.replace(/\s+/g, " ").includes(end.said))
      broken.push("the User reads the program's own error twice");
    if (to) await becomes(null);
    if (user.stopped && !mind.deleted && end?.state === "failed")
      broken.push("Stop reads as a failure");
    if (!mind.deleted) {
      reset([], ACTS[work](new Said()));
      const again = await asked(mind, work);
      broken.push(...again.broken.map((each) => `asked again: ${each}`));
      if (again.end?.state !== "landed" || again.end.reply !== REPLY)
        broken.push(
          `asked again: ${again.end?.state ?? "refused"} ${again.problem} ${JSON.stringify(again.end?.reply ?? null)}`,
        );
      else if (work === "writing" && again.end.applied.length !== (mind.waits ? 0 : 1))
        broken.push("asked again: nothing was written");
    }
    broken.push(...(await left(1)));
    logged(broken, end?.state === "failed");
    await app.real.closeWarm?.();
    return {
      state: end?.state ?? "refused",
      problem,
      ...(end && { reply: end.reply }),
      request: met,
      broken,
    };
  }

  /** What is checked: its item, its Blocks as the User sees them, and what they do to it meanwhile. */
  async function toCheck(work: Work) {
    if (work === "note check") {
      const mind = await newNote();
      return {
        item: { kind: "note" as const, mindId: mind.mindId },
        blocks: async () => {
          mind.client = await connectToMind(app.core, mind.mindId);
          return mind.client;
        },
        remove: () => app.core.deleteMind(mind.mindId),
        change: () => writeOver(mind, 3, LOG[4] ?? ""),
      };
    }
    const [file] = await addAndProcess(app.core, [
      await writeSourceFile(sources, `Report ${++files}.md`, LINES.join("\n\n")),
    ]);
    if (!file) throw new Error("The report wasn't added.");
    await app.core.assignDocumentGroup(file.id, coast.id);
    return {
      item: { kind: "file" as const, documentId: file.id },
      blocks: () => connectToFileCheck(app.core, file.id),
      remove: async () => void (await app.core.deleteDocument(file.id)),
      change: async () => undefined,
    };
  }

  /** A check of a new Note or file, broken by `faults`, then the rest of it asked for again. */
  async function check(work: Work, faults: readonly Fault[], to: Change | null): Promise<Outcome> {
    const broken: string[] = [];
    if (to) await becomes(to);
    const { item, blocks, remove, change } = await toCheck(work);
    let deleted = false;
    /** How many of its lines a finished check leaves with a result: one written since has none. */
    let toJudge = LINES.length;
    let changes = 0;
    const user = meanwhile({
      gone: () => deleted,
      async remove() {
        deleted = true;
        await remove();
      },
      async change() {
        await change();
        if (work === "note check" && changes === 0) toJudge--;
        changes++;
      },
      stop: async () => void (await app.core.stopItemCheck(item)),
    });
    const results = async () =>
      claimSpans(readMind(await blocks()), null)
        .filter((span) => span.check.state !== undefined)
        .map((span) => ({ text: span.sentence.text, state: String(span.check.state) }));
    async function pressed(what: string): Promise<CheckOutcome | null> {
      ends.length = 0;
      const start = await pressing(app.core.checkItem({ item }), broken);
      if (!start) {
        await reopened(broken);
        return null;
      }
      // Nothing reached its model, so it is asked in its own app instead.
      if (start.kind === "ask" && (to || request.done.length > 0))
        return { outcome: "failed", problem: start.kind };
      if (start.kind !== "own-ai") {
        broken.push(`${what}the check didn't start: ${JSON.stringify(start)}`);
        return null;
      }
      // Ended before anything reached its model: the press itself says why.
      if (start.start.kind === "problem")
        return { outcome: "failed", problem: start.start.problem };
      if (start.start.kind === "stopped") return { outcome: "stopped", problem: null };
      if (start.start.kind !== "started") {
        broken.push(`${what}the check didn't start: ${JSON.stringify(start.start)}`);
        return null;
      }
      if (!(await until(() => appClosed || ends.length > 0))) {
        broken.push(`${what}the check never ended`);
        await app.core.stopItemCheck(item);
        return null;
      }
      return (await reopened(broken)) ? null : (ends[0] ?? null);
    }
    const said = new Said();
    reset(faults, ACTS[work](said));
    const end = await pressed("");
    const seen = unreached;
    const met = request;
    broken.push(...afterChange(end?.outcome ?? "refused", end?.problem ?? null));
    broken.push(...rightReason(work, met, end?.outcome ?? "refused", end?.problem ?? null, seen));
    if (to) await becomes(null);
    if (end?.outcome === "failed" && end.problem === null)
      broken.push("it failed and says nothing");
    if (user.stopped && !deleted && end?.outcome === "failed")
      broken.push("Stop reads as a failure");
    if (harmless() && end?.outcome !== "landed")
      broken.push(`a harmless thing cost the check: ${end?.outcome} ${end?.problem}`);
    if (!deleted) {
      const landed = await results();
      for (const { text, state } of landed)
        if (state === "supported" && !said.supported.has(text))
          broken.push(`marked Supported with no answer that said so: ${text}`);
      for (const text of said.taken) {
        const replaced = (changes > 0 && text === LINES[3]) || (changes > 1 && text === LOG[4]);
        if (!replaced && !landed.some((now) => now.text === text))
          broken.push(`a result that had landed was lost: ${text}`);
      }
      const [state] = await app.core.checkStates([item]);
      if (state?.kind === "checking") broken.push("the check still reads as running");
      if (landed.length < toJudge && state?.kind === "checked" && !state.partly)
        broken.push(`${landed.length} of ${LINES.length} have a result and it reads as whole`);
      if (end?.outcome === "landed" && landed.length < toJudge)
        broken.push(`it reads as done with ${landed.length} of ${LINES.length} results`);
      if (landed.length < LINES.length) {
        reset([], ACTS[work](new Said()));
        const second = await pressed("asked again: ");
        const all = await results();
        if (second && (second.outcome !== "landed" || all.length !== LINES.length))
          broken.push(
            `asked again: ${second.outcome} ${second.problem}, ${all.length} of ${LINES.length} results`,
          );
        for (const before of landed)
          if (!all.some((now) => now.text === before.text && now.state === before.state))
            broken.push(`a result that had landed was lost: ${before.text}`);
      }
    }
    broken.push(...(await left(0)));
    logged(broken, end?.outcome === "failed");
    return {
      state: end?.outcome ?? "refused",
      problem: end?.problem ?? null,
      request: met,
      broken,
    };
  }

  return {
    /** Asks for `work`, with what goes wrong in it or before it, and says what didn't hold. */
    ask: (work: Work, faults: readonly Fault[] = [], to: Change | null = null): Promise<Outcome> =>
      work === "question" || work === "writing"
        ? conversation(work, faults, to)
        : check(work, faults, to),
    async close() {
      await closeApp();
      await rm(bin, { recursive: true, force: true });
    },
  };
}
