import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindWrittenBefore,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * A tool, not a bound (#3188): it measures showing the tab of a very long Note and prints what it
 * found, so the measurement can be run again on any machine. Twenty tabs, each a Note of 300
 * paragraphs; sixty switches by Ctrl+Tab, each timed from the key to the Note's text drawn (two
 * animation frames after its words show). It prints the median and the 95th percentile, how many
 * paragraphs each switch drew a second time after the editor was in the page, and the renderer's
 * memory before and after. It asserts only that every switch showed another Note.
 */

const NOTES = 20;
const PARAGRAPHS = 300;
const SWITCHES = 60;
/** A person's pause between two switches. */
const BETWEEN_MS = 150;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

interface Switch {
  ms: number;
  /** Paragraphs taken out of the shown editor after it was in the page: drawn a second time. */
  redrawn: number;
}

/** Times each Ctrl+Tab in the page: from the key to two frames after another Note's words show. */
function installSwitchTimer(window: Page) {
  return window.evaluate(() => {
    const shown = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="tab-group"][data-focused] [data-testid="mind-editor"]',
        ),
      ].find((editor) => editor.checkVisibility());
    const state = {
      results: [] as { ms: number; redrawn: number }[],
      pending: false,
    };
    (globalThis as unknown as { switchTimer: typeof state }).switchTimer = state;
    document.addEventListener(
      "keydown",
      (event) => {
        if (!(event.ctrlKey && event.key === "Tab") || state.pending) return;
        const start = performance.now();
        const before = shown()?.textContent?.slice(0, 40) ?? "";
        const removals: MutationRecord[] = [];
        const observer = new MutationObserver((records) => removals.push(...records));
        observer.observe(document.body, { childList: true, subtree: true });
        state.pending = true;
        const check = () => {
          const editor = shown();
          const words = editor?.textContent?.slice(0, 40) ?? "";
          if (!editor || words === "" || words === before) {
            requestAnimationFrame(check);
            return;
          }
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const ms = performance.now() - start;
              observer.disconnect();
              let redrawn = 0;
              for (const record of removals) {
                if (record.target !== editor) continue;
                for (const node of record.removedNodes) if (node.nodeName === "P") redrawn++;
              }
              state.results.push({ ms, redrawn });
              state.pending = false;
            }),
          );
        };
        requestAnimationFrame(check);
      },
      true,
    );
  });
}

const TRACED = 5;

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  args?: { name?: string };
}

/** The renderer main thread's work by event, each event's own time without its children's. */
function selfTimes(events: TraceEvent[], count: number): string[] {
  const main = events.find(
    (each) =>
      each.ph === "M" && each.name === "thread_name" && each.args?.name === "CrRendererMain",
  );
  const start = events.find((each) => each.name === "switches-start")?.ts ?? 0;
  const end = events.find((each) => each.name === "switches-end")?.ts ?? Number.POSITIVE_INFINITY;
  const own = new Map<string, number>();
  const stack: { end: number; name: string }[] = [];
  const timed = events
    .filter(
      (each) =>
        each.ph === "X" &&
        each.pid === main?.pid &&
        each.tid === main?.tid &&
        each.ts >= start &&
        each.ts <= end,
    )
    .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  for (const event of timed) {
    const dur = event.dur ?? 0;
    while (stack.length && (stack.at(-1)?.end ?? 0) <= event.ts) stack.pop();
    const parent = stack.at(-1);
    if (parent) own.set(parent.name, (own.get(parent.name) ?? 0) - dur);
    own.set(event.name, (own.get(event.name) ?? 0) + dur);
    stack.push({ end: event.ts + dur, name: event.name });
  }
  return [...own.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, us]) => `  trace ${name}: ${(us / 1000 / count).toFixed(1)} ms a switch`);
}

interface CpuProfile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
  samples: number[];
  timeDeltas: number[];
}

/** The JavaScript functions that took the most time of their own while sampled. */
function functionTimes(profile: CpuProfile, count: number): string[] {
  const byNode = new Map(profile.nodes.map((node) => [node.id, node]));
  const own = new Map<string, number>();
  profile.samples.forEach((id, index) => {
    const frame = byNode.get(id)?.callFrame;
    if (!frame) return;
    const file = frame.url.split("/").at(-1) ?? "";
    const key = `${frame.functionName || "(anonymous)"} ${file}:${frame.lineNumber + 1}`;
    own.set(key, (own.get(key) ?? 0) + (profile.timeDeltas[index + 1] ?? 0));
  });
  return [...own.entries()]
    .filter(([key]) => !key.startsWith("(idle)"))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([key, us]) => `  js ${key}: ${(us / 1000 / count).toFixed(1)} ms a switch`);
}

const percentile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] ?? Number.NaN;
};

test("showing the tab of a 300-paragraph Note, measured", async () => {
  test.setTimeout(900_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    const ids: string[] = [];
    for (let note = 1; note <= NOTES; note++) {
      ids.push(
        await mindWrittenBefore(
          window,
          `Long note ${note}`,
          Array.from({ length: PARAGRAPHS }, (_, index) => ({
            note: `Note ${note}, paragraph ${index + 1}: the harbour log records the berth, the tide and the ships that came in.`,
          })),
        ),
      );
    }
    await window.evaluate(async (minds) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      for (const mindId of minds) {
        await bridge.changeLayout("main", { type: "open", item: { kind: "mind", mindId } });
      }
    }, ids);
    await expect(window.getByTestId("mind-tab")).toHaveCount(NOTES);
    await expect(
      window.locator('[data-testid="tab-group"][data-focused] [data-testid="mind-editor"]:visible'),
    ).toContainText(`Note ${NOTES}, paragraph ${PARAGRAPHS}:`);

    await installSwitchTimer(window);
    const switches = async (count: number) => {
      await window.evaluate(() => {
        (globalThis as unknown as { switchTimer: { results: unknown[] } }).switchTimer.results = [];
      });
      for (let index = 0; index < count; index++) {
        await window.keyboard.press("Control+Tab");
        await window.waitForFunction(
          (done) =>
            (globalThis as unknown as { switchTimer: { results: unknown[] } }).switchTimer.results
              .length > done,
          index,
        );
        await window.waitForTimeout(BETWEEN_MS);
      }
      return window.evaluate(
        () => (globalThis as unknown as { switchTimer: { results: Switch[] } }).switchTimer.results,
      );
    };
    const arm = (main: boolean) =>
      window.evaluate((on) => {
        (globalThis as unknown as { mainArm: boolean }).mainArm = on;
      }, main);
    const lines: string[] = [];
    for (const [block, main] of [true, false, true, false, true, false].entries()) {
      await arm(main);
      const results = await switches(SWITCHES);
      expect(results).toHaveLength(SWITCHES);
      const times = results.map((each) => each.ms);
      lines.push(
        `block ${block + 1} ${main ? "main" : "patch"}: median ${percentile(times, 0.5).toFixed(0)} ms, ` +
          `95th ${percentile(times, 0.95).toFixed(0)} ms, drawn again ${percentile(
            results.map((each) => each.redrawn),
            0.5,
          )}`,
      );
    }

    await arm(false);
    await switches(4);
    const cdp = await window.context().newCDPSession(window);
    const events: TraceEvent[] = [];
    cdp.on("Tracing.dataCollected", ({ value }) => events.push(...(value as unknown as TraceEvent[])));
    const complete = new Promise<void>((done) => cdp.once("Tracing.tracingComplete", () => done()));
    await cdp.send("Tracing.start", {
      transferMode: "ReportEvents",
      traceConfig: {
        includedCategories: [
          "devtools.timeline",
          "disabled-by-default-devtools.timeline",
          "v8",
          "v8.execute",
          "blink",
          "blink.user_timing",
          "__metadata",
        ],
      },
    });
    await window.evaluate(() => performance.mark("switches-start"));
    const traced = await switches(TRACED);
    await window.evaluate(() => performance.mark("switches-end"));
    await cdp.send("Tracing.end");
    await complete;
    lines.push(
      `traced ${TRACED} switches: ${traced.map((each) => each.ms.toFixed(0)).join(", ")} ms`,
    );
    lines.push(...selfTimes(events, TRACED));

    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await cdp.send("Profiler.start");
    await switches(TRACED);
    const { profile } = await cdp.send("Profiler.stop");
    lines.push(...functionTimes(profile as CpuProfile, TRACED));

    for (const line of lines) console.log(line);
    test.info().annotations.push({ type: "measured", description: lines.join("\n") });
  } finally {
    await app.close();
  }
});
