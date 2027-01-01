export type InstancePhase = "starting" | "ready" | "quitting" | "installing";

/** A migration can occupy the main thread, and a slow computer ends the replaced version slowly (#4184). */
const LONG_GRACE_MS = 60_000;

export class InstanceProgress {
  private owner = "";
  private progress: number | null = null;
  private phase: InstancePhase | null = null;
  private deadline: number;

  constructor(
    private readonly waitMs: number,
    now: number,
  ) {
    this.deadline = now + waitMs;
  }

  observe(owner: string, phase: InstancePhase, progress: number | null, now: number): void {
    if (owner === this.owner && phase === this.phase && progress === this.progress) return;
    this.owner = owner;
    this.phase = phase;
    this.progress = progress;
    const long = phase === "starting" || phase === "installing";
    this.deadline = now + (long ? Math.max(this.waitMs, LONG_GRACE_MS) : this.waitMs);
  }

  expired(now: number): boolean {
    return now >= this.deadline;
  }
}
