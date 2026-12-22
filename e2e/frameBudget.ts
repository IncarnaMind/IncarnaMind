import type { Page } from "@playwright/test";

interface TraceEvent {
  name?: string;
  cat?: string;
  ph?: string;
  pid?: number;
  tid?: number;
  ts?: number;
  dur?: number;
  tdur?: number;
  args?: Record<string, unknown>;
}

export interface FrameCpuStats {
  frameCount: number;
  taskCount: number;
  maxTaskCpuMs: number;
  maxFrameCpuMs: number;
  p95FrameCpuMs: number;
  p50FrameCpuMs: number;
}

let frameBudgetSeq = 0;

/** Chromium's own trace of the main thread's tasks and frames while `run` executes. */
async function traceTasks(window: Page, run: () => Promise<void>): Promise<TraceEvent[]> {
  const cdp = await window.context().newCDPSession(window);
  const events: TraceEvent[] = [];
  const complete = new Promise<void>((resolve) => {
    cdp.on("Tracing.tracingComplete", () => resolve());
  });
  cdp.on("Tracing.dataCollected", (payload: { value?: TraceEvent[] }) => {
    if (Array.isArray(payload.value)) events.push(...payload.value);
  });
  await cdp.send("Tracing.start", {
    categories: "toplevel,cc,blink.user_timing",
    transferMode: "ReportEvents",
  });
  try {
    await run();
  } finally {
    await cdp.send("Tracing.end");
    await complete;
    await cdp.detach();
  }
  return events;
}

/**
 * Measures the renderer main thread's actual CPU work per frame (`tdur` from CDP Tracing) while
 * `run` executes, so `< 50 ms` frame bars catch real JS/layout/paint stalls without flaking when
 * parallel CI workers cause Linux CFS wall-clock preemption or 60 Hz vsync quantization (#1741).
 *
 * When `startOnSelector` is provided, the window starts when that selector first appears in the
 * DOM rather than immediately before `run`.
 */
export async function measureFrameCpu(
  window: Page,
  run: () => Promise<void>,
  options?: { startOnSelector?: string },
): Promise<FrameCpuStats> {
  const seq = ++frameBudgetSeq;
  const startMark = `frame-budget-start-${seq}`;
  const endMark = `frame-budget-end-${seq}`;
  const startOnSelector = options?.startOnSelector;

  if (startOnSelector) {
    await window.evaluate(
      ({ markName, selector }) => {
        const state = {
          marked: false,
          observer: null as MutationObserver | null,
        };
        const check = () => {
          if (state.marked) return;
          if (document.querySelector(selector)) {
            state.marked = true;
            performance.mark(markName);
            state.observer?.disconnect();
          }
        };
        state.observer = new MutationObserver(check);
        state.observer.observe(document.body, { childList: true, subtree: true });
        check();
        (globalThis as unknown as { __frameMarkWatch?: typeof state }).__frameMarkWatch = state;
      },
      { markName: startMark, selector: startOnSelector },
    );
  }

  const events = await traceTasks(window, async () => {
    if (!startOnSelector) {
      await window.evaluate((markName) => {
        performance.mark(markName);
      }, startMark);
    }
    await run();
    await window.evaluate((markName) => {
      performance.mark(markName);
      const w = (
        globalThis as unknown as {
          __frameMarkWatch?: { observer: MutationObserver | null };
        }
      ).__frameMarkWatch;
      w?.observer?.disconnect();
    }, endMark);
  });

  const startEvent = events.find(
    (e) => e.name === startMark && typeof e.ts === "number" && typeof e.pid === "number",
  );
  const endEvent = events.find(
    (e) =>
      e.name === endMark &&
      typeof e.ts === "number" &&
      e.pid === startEvent?.pid &&
      e.tid === startEvent?.tid,
  );
  if (
    !startEvent ||
    !endEvent ||
    startEvent.ts === undefined ||
    endEvent.ts === undefined ||
    startEvent.pid === undefined ||
    startEvent.tid === undefined
  ) {
    return {
      frameCount: 0,
      taskCount: 0,
      maxTaskCpuMs: 0,
      maxFrameCpuMs: 0,
      p95FrameCpuMs: 0,
      p50FrameCpuMs: 0,
    };
  }

  const startTs = startEvent.ts;
  const endTs = endEvent.ts;
  const pid = startEvent.pid;
  const tid = startEvent.tid;

  const tasks = events
    .filter(
      (e): e is Required<Pick<TraceEvent, "ts" | "dur" | "tdur">> & TraceEvent =>
        e.pid === pid &&
        e.tid === tid &&
        e.ph === "X" &&
        e.name === "ThreadControllerImpl::RunTask" &&
        typeof e.ts === "number" &&
        typeof e.dur === "number" &&
        typeof e.tdur === "number" &&
        e.ts + e.dur >= startTs &&
        e.ts <= endTs,
    )
    .sort((a, b) => a.ts - b.ts);

  const frameEnds = events
    .filter(
      (e): e is Required<Pick<TraceEvent, "ts" | "dur">> & TraceEvent =>
        e.pid === pid &&
        e.tid === tid &&
        e.ph === "X" &&
        e.name === "ProxyMain::BeginMainFrame" &&
        typeof e.ts === "number" &&
        typeof e.dur === "number" &&
        e.ts + e.dur >= startTs &&
        e.ts <= endTs,
    )
    .map((e) => e.ts + e.dur)
    .sort((a, b) => a - b);

  const maxTaskCpuMs = tasks.reduce((max, t) => Math.max(max, t.tdur / 1000), 0);
  const frameTotals: number[] = [];
  let taskIdx = 0;
  for (const frameEnd of frameEnds) {
    let cpuUs = 0;
    while (taskIdx < tasks.length && (tasks[taskIdx]?.ts ?? Number.POSITIVE_INFINITY) <= frameEnd) {
      cpuUs += tasks[taskIdx]?.tdur ?? 0;
      taskIdx += 1;
    }
    frameTotals.push(cpuUs / 1000);
  }
  if (taskIdx < tasks.length) {
    let trailingUs = 0;
    while (taskIdx < tasks.length) {
      trailingUs += tasks[taskIdx]?.tdur ?? 0;
      taskIdx += 1;
    }
    frameTotals.push(trailingUs / 1000);
  }

  const sorted = [...frameTotals].sort((a, b) => a - b);
  const pick = (q: number) =>
    sorted.length === 0
      ? 0
      : (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0);
  return {
    frameCount: frameEnds.length,
    taskCount: tasks.length,
    maxTaskCpuMs,
    maxFrameCpuMs: sorted.length === 0 ? 0 : (sorted[sorted.length - 1] ?? 0),
    p95FrameCpuMs: pick(0.95),
    p50FrameCpuMs: pick(0.5),
  };
}

/** What the page shows once a change is done: `count` elements of `selector`, holding `text`. */
export interface VisibleCheck {
  selector: string;
  count: number | "some";
  text?: string;
}

export interface InputToPaint {
  /** The main thread's CPU time in every task from the input until the change is painted. */
  cpuMs: number;
  /** The clock's time for the same, with what else the computer ran meanwhile. */
  wallMs: number;
}

/**
 * What a change costs from the input event `act` makes to the painted frame in which `shows` first
 * holds. The clock also counts the times a shared runner gave the processor to something else;
 * the main thread's CPU time (`tdur`, as `measureFrameCpu` reads it) doesn't, nor does it count a
 * wait: hold the core's answer to prove the change doesn't wait for it.
 */
export async function measureInputToPaint(
  window: Page,
  act: () => Promise<void>,
  shows: VisibleCheck,
): Promise<InputToPaint> {
  const seq = ++frameBudgetSeq;
  const inputMark = `input-to-paint-input-${seq}`;
  const paintMark = `input-to-paint-paint-${seq}`;
  let wallMs = 0;
  const events = await traceTasks(window, async () => {
    await window.evaluate(
      ({ inputMark, paintMark, selector, count, text }) => {
        const holder = globalThis as unknown as { inputToPaintMs: number | null };
        holder.inputToPaintMs = null;
        const holds = () => {
          const found = [...document.querySelectorAll(selector)].filter((each) =>
            (each.textContent ?? "").includes(text),
          ).length;
          return count === "some" ? found > 0 : found === count;
        };
        const onInput = (event: Event) => {
          if (
            event instanceof KeyboardEvent &&
            ["Control", "Meta", "Shift", "Alt"].includes(event.key)
          )
            return;
          globalThis.removeEventListener("keydown", onInput, true);
          globalThis.removeEventListener("pointerdown", onInput, true);
          const at = event.timeStamp;
          performance.mark(inputMark, { startTime: at });
          const frame = () => {
            if (!holds()) {
              if (performance.now() - at < 30_000) requestAnimationFrame(frame);
              return;
            }
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
              performance.mark(paintMark);
              holder.inputToPaintMs = performance.now() - at;
            };
            channel.port2.postMessage(0);
          };
          requestAnimationFrame(frame);
        };
        globalThis.addEventListener("keydown", onInput, true);
        globalThis.addEventListener("pointerdown", onInput, true);
      },
      { inputMark, paintMark, ...shows, text: shows.text ?? "" },
    );
    await act();
    const took = await window.waitForFunction(
      () => (globalThis as unknown as { inputToPaintMs: number | null }).inputToPaintMs,
      undefined,
      { polling: "raf", timeout: 30_000 },
    );
    wallMs = (await took.jsonValue()) ?? 0;
  });

  const input = events.find((each) => each.name === inputMark);
  const paint = events.find((each) => each.name === paintMark && each.tid === input?.tid);
  if (input?.ts === undefined || paint?.ts === undefined) {
    throw new Error("The trace holds no input or no paint for this change.");
  }
  const from = input.ts;
  const to = paint.ts;
  const tasks = events.filter(
    (each) =>
      each.pid === input.pid &&
      each.tid === input.tid &&
      each.ph === "X" &&
      each.name === "ThreadControllerImpl::RunTask" &&
      each.ts !== undefined &&
      each.ts < to &&
      each.ts + (each.dur ?? 0) > from,
  );
  if (tasks.length === 0)
    throw new Error("The trace holds no task between the input and the paint.");
  // A processor that can't count a thread's own time leaves `tdur` out: the clock's is the bound then.
  const cpuUs = tasks.reduce((sum, each) => sum + (each.tdur ?? each.dur ?? 0), 0);
  return { cpuMs: cpuUs / 1000, wallMs };
}
