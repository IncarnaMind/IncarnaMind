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
  const cdp = await window.context().newCDPSession(window);
  const events: TraceEvent[] = [];
  let doneResolve: (() => void) | null = null;
  const donePromise = new Promise<void>((resolve) => {
    doneResolve = resolve;
  });
  cdp.on("Tracing.dataCollected", (payload: { value?: TraceEvent[] }) => {
    if (Array.isArray(payload.value)) events.push(...payload.value);
  });
  cdp.on("Tracing.tracingComplete", () => doneResolve?.());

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

  await cdp.send("Tracing.start", {
    categories: "toplevel,cc,blink.user_timing",
    transferMode: "ReportEvents",
  });
  try {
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
  } finally {
    await cdp.send("Tracing.end");
    await donePromise;
    await cdp.detach();
  }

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
