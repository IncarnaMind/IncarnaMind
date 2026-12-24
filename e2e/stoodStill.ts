import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

/** A stretch in which a process that ticks all the time didn't, in milliseconds since 1970. */
export interface Gap {
  from: number;
  to: number;
}

const TICK = 100;
const STILL = 1_000;

/**
 * The longest stretch in which both processes missed their ticks between `from` and `to`. An app
 * that keeps itself busy holds up neither of them, so only a machine that stopped is found here.
 */
export function stoodStill(ours: Gap[], theirs: Gap[], { from, to }: Gap): Gap | undefined {
  let longest: Gap | undefined;
  for (const a of ours)
    for (const b of theirs) {
      const both = { from: Math.max(a.from, b.from), to: Math.min(a.to, b.to) };
      if (both.to - both.from < STILL || both.from > to || both.to < from) continue;
      if (!longest || both.to - both.from > longest.to - longest.from) longest = both;
    }
  return longest;
}

/** Both watchers run this one function, the second in a process that has nothing else to do. */
function watch(tick: number, still: number, tell: (gap: Gap) => void) {
  let last = Date.now();
  return setInterval(() => {
    const now = Date.now();
    if (now - last >= still) tell({ from: last, to: now });
    last = now;
  }, tick);
}

/**
 * Says so beside a failed test when nothing on the machine moved while it ran (#4184). The test
 * stays failed: this only tells whoever reads the run where to look.
 */
export default class StoodStill implements Reporter {
  private readonly ours: Gap[] = [];
  private readonly theirs: Gap[] = [];
  private readonly failed: { title: string; ran: Gap }[] = [];
  private idle: ChildProcess | undefined;
  private ticking: NodeJS.Timeout | undefined;

  printsToStdio() {
    return false;
  }

  onBegin() {
    this.ticking = watch(TICK, STILL, (gap) => this.ours.push(gap));
    this.idle = spawn(
      process.execPath,
      ["-e", `(${watch})(${TICK}, ${STILL}, (gap) => process.send(gap))`],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    this.idle.on("message", (gap) => this.theirs.push(gap as Gap));
    this.idle.on("error", (error) => console.log(`The idle watcher didn't start: ${error}`));
  }

  onTestEnd(test: TestCase, { startTime, duration, status }: TestResult) {
    if (status === test.expectedStatus || status === "skipped") return;
    const from = startTime.getTime();
    this.failed.push({
      title: test.titlePath().slice(2).join(" › "),
      ran: { from, to: from + duration },
    });
  }

  async onEnd() {
    if (this.failed.length > 0) await new Promise((resolve) => setTimeout(resolve, 3 * TICK));
    clearInterval(this.ticking);
    this.idle?.kill();
    for (const { title, ran } of this.failed) {
      const still = stoodStill(this.ours, this.theirs, ran);
      if (!still) continue;
      const said = `Nothing on this machine moved for ${((still.to - still.from) / 1_000).toFixed(1)} s from ${new Date(still.from).toISOString()}, while this test ran and failed: ${title}`;
      console.log(`::warning title=The machine stood still::${said}`);
      if (process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${said}\n`);
    }
  }
}
