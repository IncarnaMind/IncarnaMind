import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { AgentLaunch, CoreBridge } from "../src/core/api";
import { allItemByKey, openAll } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  installKeyLatency,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  takeKeyLatency,
} from "./app";
import { INPUT_CEILING_MS } from "./feel";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";
import { rendererWork, withRendererWork } from "./rendererWork";

/*
 * A Note of bullet points the User's own AI wrote from ten interview transcripts, each sentence
 * ending in one to three Citations, then checked by that AI, its results handed back ten at a time
 * (#3943). No model: the spec plays the AI over IncarnaMind's server. Checked, the Note types,
 * scrolls and opens as it does unchecked, and so while its marks arrive; its cards open at once.
 */

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

const PEOPLE = [
  ["Odile Fenwright", "store manager", "Harrowgate Lane"],
  ["Bastian Quell", "night baker", "Mill Cross"],
  ["Mireille Okonta", "delivery driver", "the North depot"],
  ["Tobiah Strand", "area manager", "the North shops"],
  ["Linnet Varga", "finance analyst", "head office"],
  ["Casimir Holt", "store manager", "Fenby Road"],
  ["Wenna Achebe-Lowe", "customer service lead", "the call centre"],
  ["Rafferty Nyquist", "IT lead", "the tablet rollout"],
  ["Selby Oduya", "trainee baker", "Kettle Street"],
  ["Thea Brannock", "union representative", "the bakers' branch"],
] as const;
const ITEMS = [
  "sourdough",
  "white bloomer",
  "seeded rye",
  "croissant",
  "iced bun",
  "baguette",
  "wholemeal",
  "focaccia",
];
const STATEMENTS = 24;
const SECTIONS = 10;
const TITLE = "Pilot interviews: summary";

const person = (d: number) => PEOPLE[d % PEOPLE.length] ?? PEOPLE[0];
const ordered = (d: number, k: number) => 40 + d * 7 + k * 3;
const sold = (d: number, k: number) => ordered(d, k) - (k % 5) - 2;
const item = (d: number, k: number) => ITEMS[(d + k) % ITEMS.length] ?? "";

const statement = (d: number, k: number) =>
  `In week ${k + 1} the ${item(d, k)} order at ${person(d)[2]} came to ${ordered(d, k)} trays, and ${sold(d, k)} of them sold before noon.`;

function transcript(d: number): { name: string; text: string } {
  const [name, role] = person(d);
  const lines = [`# Interview ${d + 1}: ${name}, ${role}`, "", "Recorded for the pilot review."];
  for (let k = 0; k < STATEMENTS; k++)
    lines.push("", `Interviewer: How did week ${k + 1} go?`, "", `${name}: ${statement(d, k)}`);
  return {
    name: `Interview ${String(d + 1).padStart(2, "0")} - ${name}.md`,
    text: lines.join("\n"),
  };
}

/** Sentence `i` of the Note, and the statements it cites: one to three. */
function noteSentence(i: number): { text: string; cites: [number, number][] } {
  const d = i % PEOPLE.length;
  const k = Math.floor(i / PEOPLE.length) % 20;
  const cites: [number, number][] = [[d, k]];
  if (i % 3 >= 1) cites.push([d, 20 + (k % 4)]);
  if (i % 3 === 2) cites.push([(d + 1) % PEOPLE.length, k]);
  return {
    text: `${person(d)[0].split(" ")[0]} says the ${item(d, k)} order at ${person(d)[2]} came to ${ordered(d, k)} trays in week ${k + 1}, with ${sold(d, k)} sold before noon.`,
    cites,
  };
}

/** What the AI reports for sentence `i`: most supported, one in eight needs a look, a few not found. */
function verdictOf(i: number): "supported" | "overstated" | "not found" {
  if (i % 25 === 12) return "not found";
  if (i % 8 === 5) return "overstated";
  return "supported";
}

async function connect(launch: AgentLaunch): Promise<Client> {
  const agent = new Client({ name: "test-agent", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  return agent;
}

/** The ten transcripts in their Folder, and Claude Code connected to it. */
async function library(window: Page): Promise<{ launch: AgentLaunch; folderId: string }> {
  const paths: string[] = [];
  for (let d = 0; d < PEOPLE.length; d++) {
    const doc = transcript(d);
    const path = join(sources, doc.name);
    await writeFile(path, `${doc.text}\n`);
    paths.push(path);
  }
  const made = await window.evaluate(async (files) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await core.createLibraryGroup({ name: "Pilot interviews", description: "" });
    await core.addDocuments(files, { groupId: folder.id });
    await core.setAgentsEnabled(true);
    const agent = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return { launch: agent.launch, folderId: folder.id };
  }, paths);
  await expectReadyDocuments(window, PEOPLE.length);
  return made;
}

/** Each statement's `[cite:…]` handle as read_passages gives it, by "d:k". */
async function handles(window: Page, agent: Client): Promise<Map<string, string>> {
  const docs = await window.evaluate(async () =>
    (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments()).map(
      (each) => each.id,
    ),
  );
  const lines = new Map<string, string>();
  for (const documentId of docs) {
    let from: string | null = null;
    do {
      const read = (
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId, cited: true, ...(from && { from }) },
        })
      ).structuredContent as { passages: { text: string }[]; next: string | null };
      for (const passage of read.passages)
        for (const match of passage.text.matchAll(
          /(\[:\d+\.\d+[a-z]{2}\]|\[cite:[a-z2-9]{5,6}\.\d+\]) ([^\n]*)/g,
        ))
          if (match[1] && match[2]) lines.set(match[2], match[1]);
      from = read.next;
    } while (from);
  }
  const found = new Map<string, string>();
  for (let d = 0; d < PEOPLE.length; d++)
    for (let k = 0; k < STATEMENTS; k++) {
      const handle = lines.get(`${person(d)[0]}: ${statement(d, k)}`);
      if (!handle) throw new Error(`No handle for statement ${d}:${k}.`);
      found.set(`${d}:${k}`, handle);
    }
  return found;
}

/** The Note's Markdown: ten sections of bullet points, each sentence ending in its Citations. */
function markdownOf(count: number, cite: Map<string, string>): string {
  const per = Math.ceil(count / SECTIONS);
  const parts: string[] = [];
  for (let s = 0; s * per < count; s++) {
    parts.push(`## ${person(s)[1][0]?.toUpperCase()}${person(s)[1].slice(1)}s and their shops`);
    const bullets: string[] = [];
    for (let i = s * per; i < Math.min(count, (s + 1) * per); i++) {
      const sentence = noteSentence(i);
      const tags = sentence.cites.map(([d, k]) => cite.get(`${d}:${k}`) ?? "").join("");
      bullets.push(`- ${sentence.text.slice(0, -1)} ${tags}.`);
    }
    parts.push(bullets.join("\n"));
  }
  return parts.join("\n\n");
}

/** The results for the sentences given, as the AI reports them. */
function resultsFor(
  given: readonly { n: number; text: string }[],
  count: number,
  cite: Map<string, string>,
) {
  return given.flatMap((each): Record<string, unknown>[] => {
    const i = Array.from({ length: count }, (_, at) => at).find((at) =>
      each.text.startsWith(noteSentence(at).text.slice(0, 40)),
    );
    if (i === undefined) return [];
    const sentence = noteSentence(i);
    const verdict = verdictOf(i);
    const cites = sentence.cites.map(([d, k]) => cite.get(`${d}:${k}`) ?? "");
    if (verdict === "not found")
      return [{ n: each.n, verdict, explanation: "No interview gives this figure." }];
    if (verdict === "overstated")
      return [
        {
          n: each.n,
          verdict,
          cites,
          otherwise: cites.slice(0, 1),
          explanation: "The interview gives the order, not that it held every week.",
        },
      ];
    return [{ n: each.n, verdict, cites }];
  });
}

/** Opens the Note from its item in All, timed from the press to its last bullet and mark drawn. */
async function openTimed(
  window: Page,
  mindId: string,
  bullets: number,
  marks: number,
): Promise<number> {
  await openAll(window);
  const item = allItemByKey(window, `mind:${mindId}`);
  await expect(item).toBeVisible();
  await window.evaluate(
    ({ id, wanted, marked }) => {
      const w = window as unknown as { __opened?: number | null };
      w.__opened = null;
      document.addEventListener(
        "pointerdown",
        (event) => {
          const start = event.timeStamp;
          const pane = `article[data-mind-id="${CSS.escape(id)}"]`;
          const wait = () => {
            const drawn = document.querySelectorAll(`${pane} .ProseMirror li`).length;
            const shown = document.querySelectorAll(`${pane} [data-testid="claim-mark"]`).length;
            if (drawn >= wanted && shown >= marked)
              requestAnimationFrame(() => {
                w.__opened = performance.now() - start;
              });
            else requestAnimationFrame(wait);
          };
          requestAnimationFrame(wait);
        },
        { capture: true, once: true },
      );
    },
    { id: mindId, wanted: bullets, marked: marks },
  );
  await item.getByTestId("all-open").click();
  await expect
    .poll(
      () => window.evaluate(() => (window as unknown as { __opened: number | null }).__opened),
      {
        timeout: 60_000,
      },
    )
    .not.toBeNull();
  return Math.round(
    (await window.evaluate(() => (window as unknown as { __opened: number }).__opened)) ?? 0,
  );
}

/**
 * Keydown to the next frame: the middle key of twenty, and the slowest; and how many places in the
 * text a key had measured on the screen (ProseMirror's `coordsAtPos`).
 */
interface Keys {
  median: number;
  slowest: number;
  measures: number;
}

/** The same, with the window's own work for the middle key and for the one that took the most. */
interface WorkedKeys extends Keys {
  work: { median: number; most: number };
}

/** The key at `share` of the way from the fastest to the slowest, to a tenth of a millisecond. */
const quantile = (keys: readonly number[], share: number) => {
  const sorted = [...keys].sort((a, b) => a - b);
  const at = sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
  return Math.round(at * 10) / 10;
};

/**
 * Counts each place in the text measured on the screen, in every editor of the window: the work
 * the margin does for each mark it places.
 */
async function countMeasures(editor: Locator) {
  await editor.evaluate((dom) => {
    const w = window as unknown as { __measures?: number };
    if (w.__measures !== undefined) return;
    w.__measures = 0;
    const { view } = (dom as unknown as { editor: Editor }).editor;
    const prototype = Object.getPrototypeOf(view) as typeof view;
    const own = prototype.coordsAtPos;
    prototype.coordsAtPos = function (this: typeof view, ...args) {
      w.__measures = (w.__measures ?? 0) + 1;
      return own.apply(this, args);
    };
  });
}

const measures = (window: Page) =>
  window.evaluate(() => (window as unknown as { __measures?: number }).__measures ?? 0);

/**
 * Twenty keys at the end of bullet `index`, as a person types them: each from keydown to the next
 * frame, and the places in the text the twenty had measured.
 */
async function typeKeys(
  window: Page,
  index: number,
): Promise<{ keys: number[]; works: number[]; measured: number }> {
  const target = frontMind(window).locator(".ProseMirror li").nth(index);
  await target.scrollIntoViewIfNeeded();
  await countMeasures(frontMind(window).getByTestId("mind-editor"));
  await pointAndClick(window, target);
  await takeKeyLatency(window);
  await window.keyboard.press("End");
  await takeKeyLatency(window, { keys: 1 });
  const before = await measures(window);
  const work = await rendererWork(window);
  const works: number[] = [];
  let read = await work.readMs();
  for (const key of " and more".padEnd(20, "x").slice(0, 20)) {
    await window.keyboard.type(key, { delay: 40 });
    const now = await work.readMs();
    works.push(now - read);
    read = now;
  }
  await work.stop();
  await expect
    .poll(() => window.evaluate(() => (window as unknown as { __keys: number[] }).__keys.length))
    .toBeGreaterThanOrEqual(20);
  const measured = (await measures(window)) - before;
  const typed = await window.evaluate(() => {
    const w = window as unknown as { __keys: number[] };
    const keys = w.__keys;
    w.__keys = [];
    return keys;
  });
  // Takes the words back, so each measure types into the same Note.
  for (let n = 0; n < 20; n++) await window.keyboard.press("Backspace");
  await takeKeyLatency(window, { keys: 20 });
  return { keys: typed, works, measured };
}

async function typeAt(window: Page, index: number): Promise<WorkedKeys> {
  const { keys, works, measured } = await typeKeys(window, index);
  return {
    median: quantile(keys, 0.5),
    slowest: quantile(keys, 0.95),
    measures: Math.round((measured / keys.length) * 10) / 10,
    work: { median: quantile(works, 0.5), most: quantile(works, 0.95) },
  };
}

/** What `during` gives, and the length of each frame drawn while it ran. */
async function framesDuring<T>(
  window: Page,
  during: () => Promise<T>,
): Promise<{ result: T; frames: number[] }> {
  await window.evaluate(() => {
    const w = window as unknown as { __landingFrames: number[]; __landing: boolean };
    w.__landingFrames = [];
    w.__landing = true;
    let last = performance.now();
    const tick = (now: number) => {
      w.__landingFrames.push(now - last);
      last = now;
      if (w.__landing) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const result = await during();
  const frames = await window.evaluate(() => {
    const w = window as unknown as { __landingFrames: number[]; __landing: boolean };
    w.__landing = false;
    return w.__landingFrames.slice(1);
  });
  return { result, frames };
}

/** The Note scrolled from its top to its end by the wheel: each frame drawn during the scroll. */
async function scrollFrames(window: Page): Promise<number[]> {
  const pane = frontMind(window);
  const box = await pane.evaluate((element) => {
    const scroller = element.closest<HTMLElement>('[data-testid="mind-scroller"]');
    if (!scroller) return null;
    scroller.scrollTop = 0;
    const { x, y, width, height } = scroller.getBoundingClientRect();
    const wheelY = y + height / 2;
    // Wheel over an uncovered point inside the scroller so an open check card never eats the wheel (#1741).
    const candidates = [x + 24, x + width - 24, x + width / 2];
    const wheelX =
      candidates.find((cx) => {
        const hit = document.elementsFromPoint(cx, wheelY);
        return (
          hit.includes(scroller) &&
          !hit.some((node) => node instanceof Element && node.closest('[data-testid="claim-card"]'))
        );
      }) ?? x + 24;
    return { wheelX, wheelY, scroll: scroller.scrollHeight - scroller.clientHeight };
  });
  if (!box) throw new Error("The Note's scroller isn't drawn.");
  await window.mouse.move(box.wheelX, box.wheelY, { steps: 4 });
  await window.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __framing: boolean };
    w.__frames = [];
    w.__framing = true;
    let last = performance.now();
    const tick = (now: number) => {
      w.__frames.push(now - last);
      last = now;
      if (w.__framing) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (let moved = 0; moved < box.scroll + 400; moved += 80) await window.mouse.wheel(0, 80);
  await expect
    .poll(() =>
      pane.evaluate((element) => {
        const scroller = element.closest<HTMLElement>('[data-testid="mind-scroller"]');
        return (
          !!scroller && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
        );
      }),
    )
    .toBe(true);
  return window.evaluate(async () => {
    const w = window as unknown as { __frames: number[]; __framing: boolean };
    await new Promise((resolve) => requestAnimationFrame(resolve));
    w.__framing = false;
    return w.__frames.slice(1);
  });
}

/** The Note scrolled from its top to its end by the wheel: its longest frame. */
async function scrollThrough(window: Page): Promise<number> {
  return Math.round(Math.max(0, ...(await scrollFrames(window))));
}

interface ScrollMetrics {
  p95: number;
  max: number;
  taskPerFrame: number;
}

/** One full wheel scroll: 95th-percentile frame, slowest frame, and renderer task ms per frame. */
async function scrollStats(window: Page): Promise<ScrollMetrics> {
  const { value: frames, workMs } = await withRendererWork(window, () => scrollFrames(window));
  return {
    p95: quantile(frames, 0.95),
    max: Math.round(Math.max(0, ...frames)),
    taskPerFrame: Math.round((workMs / Math.max(1, frames.length)) * 10) / 10,
  };
}

const scrollOf = (runs: readonly ScrollMetrics[]): ScrollMetrics => ({
  p95: middleOf(runs.map((each) => each.p95)),
  max: middleOf(runs.map((each) => each.max)),
  taskPerFrame: middleOf(runs.map((each) => each.taskPerFrame)),
});

/**
 * The middle of what was measured. A busy computer can hold a frame or a key back for a second
 * while the app does a few milliseconds' work, at any pass, checked or not; what the Note's own
 * work costs shows in every pass.
 */
const middleOf = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

const keysOf = (runs: readonly Keys[]): Keys => ({
  median: middleOf(runs.map((each) => each.median)),
  slowest: middleOf(runs.map((each) => each.slowest)),
  measures: Math.max(...runs.map((each) => each.measures)),
});

const workedKeysOf = (runs: readonly WorkedKeys[]): WorkedKeys => ({
  ...keysOf(runs),
  work: {
    median: middleOf(runs.map((each) => each.work.median)),
    most: middleOf(runs.map((each) => each.work.most)),
  },
});

/**
 * What CI's runners add to a frame, beyond twice the unchecked Note's: two to five times slower
 * than a laptop, they share their cores with the core and with the AI handing results back, and
 * a busy one held this Note's frames for 350 ms. Reading every check again for each batch of
 * results held them for 200 ms and more at 110 sentences on a quiet one (#3943).
 */
const FRAME_ALLOWANCE_MS = 100;

/**
 * The slowest keys of a checked Note against its middle key, in the same run: at most 0.8 of this
 * bound in every run on Linux, macOS and Windows, and a slowest key three times as slow passes it
 * in none. While results arrive, the slowest key reached 4.7 times the middle one on Linux and
 * 11.8 on macOS, as the core and the AI share the runner's cores: those keys keep to the ceiling.
 */
const MOST_TO_MIDDLE = 2.5;
const MOST_ALLOWANCE_MS = 15;

/** A real check's results land a batch at a time, a second or two apart (#3943). */
const LANDING_GAP_MS = 1_500;

/** From a press on `target` to `selector` drawn with a label other than before it, and a frame after. */
async function timePress(window: Page, target: Locator, selector: string): Promise<number> {
  const before = await window.evaluate(
    (sel) => document.querySelector(sel)?.getAttribute("aria-label") ?? null,
    selector,
  );
  await window.evaluate(
    ({ sel, was }) => {
      const w = window as unknown as { __pressed?: number | null };
      w.__pressed = null;
      document.addEventListener(
        "pointerdown",
        (event) => {
          const start = event.timeStamp;
          const wait = () => {
            const shown = [...document.querySelectorAll<HTMLElement>(sel)].find(
              (each) => each.checkVisibility() && each.getAttribute("aria-label") !== was,
            );
            if (shown)
              requestAnimationFrame(() => {
                w.__pressed = performance.now() - start;
              });
            else requestAnimationFrame(wait);
          };
          requestAnimationFrame(wait);
        },
        { capture: true, once: true },
      );
    },
    { sel: selector, was: before },
  );
  await pointAndClick(window, target);
  await expect
    .poll(() =>
      window.evaluate(() => (window as unknown as { __pressed: number | null }).__pressed),
    )
    .not.toBeNull();
  return Math.round(
    (await window.evaluate(() => (window as unknown as { __pressed: number }).__pressed)) ?? 0,
  );
}

async function checkTask(agent: Client, mindId: string, again: boolean) {
  const reply = await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again } });
  expect(reply.isError ?? false, JSON.stringify(reply.content)).toBe(false);
  return reply.structuredContent as {
    task: string;
    sentences: { n: number; text: string }[];
    more?: string;
  };
}

for (const size of [30, 110, 200])
  test(`a Note of ${size} checked sentences types, scrolls and opens as it does unchecked`, async () => {
    test.setTimeout(1_200_000);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setWindowSize(app, window, 1440, 900);
      await installKeyLatency(window);
      const { launch, folderId } = await library(window);
      const agent = await connect(launch);
      try {
        const cite = await handles(window, agent);
        const { mindId } = (
          await agent.callTool({
            name: "create_mind",
            arguments: { title: TITLE, markdown: markdownOf(size, cite), folderId },
          })
        ).structuredContent as { mindId: string };
        const elsewhere = await window.evaluate(
          async () =>
            (
              await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.createMind({
                title: "Elsewhere",
              })
            ).id,
        );
        /** Opened again from the sidebar three times, as the User comes back to it. */
        const measure = async (marks: number) => {
          const opens: number[] = [];
          for (let n = 0; n < 3; n++) {
            await window.evaluate(async (id) => {
              await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.changeLayout(
                "main",
                {
                  type: "open",
                  item: { kind: "mind", mindId: id },
                  where: { in: "place" },
                },
              );
            }, elsewhere);
            await expect(frontMind(window)).toHaveAttribute("data-mind-id", elsewhere);
            opens.push(await openTimed(window, mindId, size, marks));
          }
          const opened = middleOf(opens);
          const bullets = await frontMind(window).locator(".ProseMirror li").count();
          const typed = [
            await typeAt(window, 1),
            await typeAt(window, Math.floor(bullets / 2)),
            await typeAt(window, bullets - 2),
          ];
          const scrolled = [
            await scrollThrough(window),
            await scrollThrough(window),
            await scrollThrough(window),
          ];
          return { opened, typed: workedKeysOf(typed), scrolled: middleOf(scrolled) };
        };
        /**
         * The AI hands its results back ten at a time, `gapMs` apart, while `during` runs again
         * and again; a change to the Note sends it back for the sentences left, as report_check
         * tells it to.
         */
        const arrive = async <T>(again: boolean, during: () => Promise<T>, gapMs = 250) => {
          let marked = 0;
          let finished = false;
          const reporting = (async () => {
            try {
              let { task, sentences, more } = await checkTask(agent, mindId, again);
              let results = resultsFor(sentences, size, cite);
              for (let sent = 0; (results.length > 0 || more !== undefined) && sent < 100; sent++) {
                if (results.length === 0) {
                  ({ task, sentences, more } = await checkTask(agent, mindId, again));
                  results = resultsFor(sentences, size, cite);
                  if (results.length === 0) break;
                }
                const reply = await agent.callTool({
                  name: "report_check",
                  arguments: { mindId, task, results: results.slice(0, 10) },
                });
                if (reply.isError === true) {
                  ({ task, sentences, more } = await checkTask(agent, mindId, false));
                  results = resultsFor(sentences, size, cite);
                  continue;
                }
                marked += (reply.structuredContent as { marked: number }).marked;
                results = results.slice(10);
                await new Promise((resolve) => setTimeout(resolve, gapMs));
              }
            } finally {
              finished = true;
            }
          })();
          const runs: T[] = [];
          while (!finished) runs.push(await during());
          await reporting;
          return { marked, runs };
        };

        const unchecked = await measure(0);
        const bullets = await frontMind(window).locator(".ProseMirror li").count();
        const typedUnchecked = await framesDuring(window, async () => [
          ...(await typeKeys(window, bullets - 2)).keys,
          ...(await typeKeys(window, bullets - 2)).keys,
          ...(await typeKeys(window, bullets - 2)).keys,
        ]);
        // The check's first run, its marks landing as a real one lands them while the User types.
        const landing = await framesDuring(window, () =>
          arrive(false, async () => (await typeKeys(window, bullets - 2)).keys, LANDING_GAP_MS),
        );
        const landed = landing.result.runs.flat();
        const whileLanding = {
          keys: landed.length,
          typedP95: quantile(landed, 0.95),
          typedP95Unchecked: quantile(typedUnchecked.result, 0.95),
          frame: Math.round(Math.max(0, ...landing.frames)),
          frameUnchecked: Math.round(Math.max(0, ...typedUnchecked.frames)),
          framesOver50: landing.frames.filter((frame) => frame > 50).length,
        };
        await expect(frontMind(window).locator('[data-testid="claim-mark"]')).toHaveCount(size);
        const typing = await arrive(true, () => typeAt(window, bullets - 2));
        const typedWhile = keysOf(typing.runs);
        const checked = await measure(size);
        const arrivals: number[] = [];
        for (let n = 0; n < 3; n++)
          arrivals.push(Math.max(...(await arrive(true, () => scrollThrough(window))).runs));
        const scrolledWhile = middleOf(arrivals);
        const markCard = await timePress(
          window,
          frontMind(window).locator('[data-testid="claim-mark"]:not([data-quiet])').first(),
          '[data-testid="claim-card"]',
        );
        await window.keyboard.press("Escape");
        const checkCard = await timePress(window, noteCheck(window), '[data-testid="check-card"]');
        const next = await timePress(
          window,
          window.getByTestId("health-look"),
          '[data-testid="claim-card"]',
        );
        const result = {
          unchecked,
          checked,
          whileArriving: { typed: typedWhile, scrolled: scrolledWhile },
          whileLanding,
          cards: { markCard, checkCard, next },
        };
        console.log(`A Note of ${size} checked sentences (ms): ${JSON.stringify(result)}`);
        test.info().annotations.push({ type: "speed", description: JSON.stringify(result) });

        expect(landing.result.marked, "every sentence marked").toBeGreaterThanOrEqual(size);
        // Every check read again at each key, or every mark and Citation drawn again, made a
        // checked Note's keys many times slower than the same Note's unchecked.
        const keys = unchecked.typed.median * 1.5 + 15;
        expect(checked.typed.median, "keydown to the next frame, checked").toBeLessThanOrEqual(
          keys,
        );
        expect(
          typedWhile.median,
          "keydown to the next frame while marks arrive",
        ).toBeLessThanOrEqual(keys);
        expect(checked.typed.work.median, "a key's work was measured").toBeGreaterThan(0);
        expect(checked.typed.work.most, "the most work a key took, checked").toBeLessThanOrEqual(
          checked.typed.work.median * MOST_TO_MIDDLE + MOST_ALLOWANCE_MS,
        );
        expect(checked.typed.slowest, "the slowest keys, checked").toBeLessThanOrEqual(
          INPUT_CEILING_MS,
        );
        expect(typedWhile.slowest, "the slowest keys while marks arrive").toBeLessThanOrEqual(
          INPUT_CEILING_MS,
        );
        // The margin measured every checked sentence again at each key: a key measures the
        // sentence typed in, however many the Note holds.
        expect(checked.typed.measures, "places measured at a key, checked").toBeLessThanOrEqual(
          unchecked.typed.measures + 4,
        );
        // Every check's Citations drawn again for each batch of results held a frame for as long.
        const frames = unchecked.scrolled * 2 + FRAME_ALLOWANCE_MS;
        expect(checked.scrolled, "the longest frame scrolling, checked").toBeLessThanOrEqual(
          frames,
        );
        expect(scrolledWhile, "the longest frame scrolling while marks arrive").toBeLessThanOrEqual(
          frames,
        );
        expect(checked.opened, "opening the checked Note").toBeLessThanOrEqual(
          unchecked.opened * 2 + 100,
        );
        for (const [name, time] of Object.entries(result.cards))
          expect(time, name).toBeLessThanOrEqual(INPUT_CEILING_MS);
      } finally {
        await agent.close();
      }
    } finally {
      await app.close();
    }
  });

/**
 * A realistic Note of headings, prose paragraphs, bullets and three checked tables with figure
 * marks, exercised with a check card open: typing in a table cell measures only that cell rather
 * than every mark in the table, pasting a multi-sentence paragraph shifts marks below without
 * re-measuring the Note, and scrolling with a card open stays smooth (#3943).
 */
test("a realistic Note with paragraphs, bullets and checked tables types, pastes and scrolls with a card open", async () => {
  test.setTimeout(600_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await installKeyLatency(window);
    const { launch, folderId } = await library(window);
    const agent = await connect(launch);
    try {
      const cite = await handles(window, agent);
      const SHOPS = [
        "Harrowgate",
        "Mill Cross",
        "Fenby Road",
        "Kettle Street",
        "North Depot",
        "River Quay",
        "Abbey Gate",
        "Station Yard",
        "Market Hill",
        "East Wharf",
        "West Bridge",
        "Oak Terrace",
        "Bridge End",
        "Crown Walk",
        "Park Lane",
      ] as const;
      const parts: string[] = [];
      let sentenceIdx = 0;
      const proseSentences = 120;
      const perSection = Math.ceil(proseSentences / SECTIONS);
      for (let s = 0; s < SECTIONS; s++) {
        parts.push(`## ${person(s)[1][0]?.toUpperCase()}${person(s)[1].slice(1)}s and their shops`);
        const lead: string[] = [];
        for (let k = 0; k < 3 && sentenceIdx < proseSentences; k++) {
          const item = noteSentence(sentenceIdx++);
          const tags = item.cites.map(([d, c]) => cite.get(`${d}:${c}`) ?? "").join("");
          lead.push(`${item.text.slice(0, -1)} ${tags}.`);
        }
        parts.push(lead.join(" "));
        if (s === 1 || s === 4 || s === 7) {
          const tableIdx = s === 1 ? 0 : s === 4 ? 1 : 2;
          const rows = Array.from({ length: 5 }, (_, r) => {
            const shop = SHOPS[(tableIdx * 5 + r) % SHOPS.length] ?? `Shop ${r + 1}`;
            const w1 = 120 + tableIdx * 30 + r * 14;
            const w2 = 135 + tableIdx * 25 + r * 11;
            const w3 = 148 + tableIdx * 20 + r * 9;
            return { shop, w1, w2, w3, total: w1 + w2 + w3 };
          });
          const sum = (pick: (row: (typeof rows)[number]) => number) =>
            rows.reduce((acc, row) => acc + pick(row), 0);
          parts.push(
            [
              "| Shop | Week 1 | Week 2 | Week 3 | Total |",
              "| --- | ---: | ---: | ---: | ---: |",
              ...rows.map((r) => `| ${r.shop} | ${r.w1} | ${r.w2} | ${r.w3} | ${r.total} |`),
              `| Total | ${sum((r) => r.w1)} | ${sum((r) => r.w2)} | ${sum((r) => r.w3)} | ${sum((r) => r.total)} |`,
            ].join("\n"),
          );
        }
        const bullets: string[] = [];
        const sectionEnd = Math.min(proseSentences, (s + 1) * perSection);
        while (sentenceIdx < sectionEnd) {
          const item = noteSentence(sentenceIdx++);
          const tags = item.cites.map(([d, c]) => cite.get(`${d}:${c}`) ?? "").join("");
          bullets.push(`- ${item.text.slice(0, -1)} ${tags}.`);
        }
        if (bullets.length > 0) parts.push(bullets.join("\n"));
      }
      const { mindId } = (
        await agent.callTool({
          name: "create_mind",
          arguments: { title: TITLE, markdown: parts.join("\n\n"), folderId },
        })
      ).structuredContent as { mindId: string };
      const elsewhere = await window.evaluate(
        async () =>
          (
            await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.createMind({
              title: "Elsewhere",
            })
          ).id,
      );
      await openTimed(window, mindId, 1, 0);
      const bulletCount = await frontMind(window).locator(".ProseMirror li").count();
      const fallbackCite = cite.get("0:0") ?? "";

      const ensureCardOpen = async () => {
        const card = window.getByTestId("claim-card").filter({ visible: true });
        if ((await card.count()) > 0) return;
        const opened = await window.evaluate(() => {
          const marks = [
            ...document.querySelectorAll<HTMLElement>(
              'article[data-mind-id] [data-testid="claim-mark"]:not([data-quiet])',
            ),
          ];
          const inView =
            marks.find((mark) => {
              const box = mark.getBoundingClientRect();
              return box.top >= 60 && box.bottom <= globalThis.innerHeight - 60 && box.width > 0;
            }) ?? marks[0];
          if (!inView) return false;
          inView.dispatchEvent(
            new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 }),
          );
          inView.dispatchEvent(
            new MouseEvent("mouseup", { bubbles: true, cancelable: true, detail: 1 }),
          );
          inView.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
          );
          return true;
        });
        expect(opened, "visible non-quiet mark opened").toBe(true);
        await expect(card.first()).toBeVisible({ timeout: 10_000 });
      };

      const dismissCard = async (testId = "claim-card") => {
        const card = window.getByTestId(testId).filter({ visible: true });
        if ((await card.count()) > 0) {
          await window.keyboard.press("Escape");
          await expect(card).toHaveCount(0, { timeout: 5_000 });
        }
      };

      const typeInTable = async (withCard: boolean): Promise<Keys> => {
        const tables = frontMind(window).locator(".ProseMirror table");
        const runs: Keys[] = [];
        for (let t = 0; t < 3; t++) {
          const cell = tables.nth(t).locator("tr").nth(2).locator("td").nth(1);
          await cell.scrollIntoViewIfNeeded();
          await countMeasures(frontMind(window).getByTestId("mind-editor"));
          await pointAndClick(window, cell);
          await takeKeyLatency(window);
          await window.keyboard.press("End");
          await takeKeyLatency(window, { keys: 1 });
          if (withCard) await ensureCardOpen();
          const before = await measures(window);
          // 24 keys guarantee three hits of any 1-in-8 stall, caught by the 90th percentile (#1741).
          await window.keyboard.type("123456789012345678901234", { delay: 40 });
          await expect
            .poll(() =>
              window.evaluate(() => (window as unknown as { __keys: number[] }).__keys.length),
            )
            .toBeGreaterThanOrEqual(24);
          const measured = (await measures(window)) - before;
          const typed = await window.evaluate(() => {
            const w = window as unknown as { __keys: number[] };
            const keys = w.__keys;
            w.__keys = [];
            return keys;
          });
          if (withCard) await dismissCard();
          for (let n = 0; n < 24; n++) await window.keyboard.press("Backspace");
          await takeKeyLatency(window, { keys: 24 });
          runs.push({
            median: quantile(typed, 0.5),
            slowest: quantile(typed, 0.9),
            measures: Math.round((measured / typed.length) * 10) / 10,
          });
        }
        return keysOf(runs);
      };

      const pasteParagraph = async (withCard: boolean) => {
        const pasteText =
          "During the autumn audit, regional managers compared morning bake schedules across four bakeries and noted steady demand for sourdough loaves. Delivery logs confirmed that early vans arrived fifteen minutes ahead of schedule in three districts. Store supervisors agreed to keep the revised tray counts through November.";
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), pasteText);
        const paras = frontMind(window).locator(".ProseMirror > p");
        const target = paras.nth(Math.floor((await paras.count()) / 2));
        await target.scrollIntoViewIfNeeded();
        await countMeasures(frontMind(window).getByTestId("mind-editor"));
        await pointAndClick(window, target);
        await window.keyboard.press("End");
        await takeKeyLatency(window);
        const mod = process.platform === "darwin" ? "Meta" : "Control";
        const times: number[] = [];
        const tasks: number[] = [];
        const pasteMeasures: number[] = [];
        for (let pass = 0; pass < 7; pass++) {
          if (withCard) await ensureCardOpen();
          const before = await measures(window);
          await window.evaluate(() => {
            const w = window as unknown as { __pasteReady?: Promise<number> };
            w.__pasteReady = new Promise<number>((resolve) => {
              document.addEventListener(
                "paste",
                (event) => {
                  const t0 = event.timeStamp;
                  requestAnimationFrame(() => {
                    const channel = new MessageChannel();
                    channel.port1.onmessage = () => resolve(performance.now() - t0);
                    channel.port2.postMessage(0);
                  });
                },
                { capture: true, once: true },
              );
            });
          });
          const { value: ms, workMs } = await withRendererWork(window, async () => {
            await window.keyboard.press(`${mod}+v`);
            return window.evaluate(
              () => (window as unknown as { __pasteReady: Promise<number> }).__pasteReady,
            );
          });
          pasteMeasures.push((await measures(window)) - before);
          times.push(ms);
          tasks.push(Math.round(workMs * 10) / 10);
          if (withCard) await dismissCard();
          await window.keyboard.press(`${mod}+z`);
          await new Promise((resolve) => setTimeout(resolve, 200));
          await takeKeyLatency(window);
        }
        return {
          median: quantile(times, 0.5),
          slowest: quantile(times, 0.75),
          task: quantile(tasks, 0.5),
          measures: middleOf(pasteMeasures),
        };
      };

      const reopen = async (marks: number) => {
        const walls: number[] = [];
        const tasks: number[] = [];
        for (let n = 0; n < 3; n++) {
          await window.evaluate(async (id) => {
            await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.changeLayout(
              "main",
              { type: "open", item: { kind: "mind", mindId: id }, where: { in: "place" } },
            );
          }, elsewhere);
          await expect(frontMind(window)).toHaveAttribute("data-mind-id", elsewhere);
          const { value: wall, workMs } = await withRendererWork(window, () =>
            openTimed(window, mindId, bulletCount, marks),
          );
          walls.push(wall);
          tasks.push(Math.round(workMs));
        }
        return { wall: middleOf(walls), task: middleOf(tasks) };
      };

      /**
       * On Linux runs `measure` once; on other systems runs two passes so every measure's two takes
       * sit on opposite sides of all the other steps (never back to back inside one VM stall) and
       * keeps the lower timing of each (#1741).
       */
      const measureTwoApart = async <T>(
        measure: () => Promise<T>,
        lower: (a: T, b: T) => T,
      ): Promise<T> => {
        const first = await measure();
        return process.platform === "linux" ? first : lower(first, await measure());
      };

      const lowerOpened = (
        a: { wall: number; task: number },
        b: { wall: number; task: number },
      ) => ({ wall: Math.min(a.wall, b.wall), task: Math.min(a.task, b.task) });

      const lowerKeys = (a: Keys, b: Keys): Keys => ({
        median: Math.min(a.median, b.median),
        slowest: Math.min(a.slowest, b.slowest),
        measures: Math.max(a.measures, b.measures),
      });

      const lowerPaste = (
        a: Awaited<ReturnType<typeof pasteParagraph>>,
        b: Awaited<ReturnType<typeof pasteParagraph>>,
      ) => ({
        median: Math.min(a.median, b.median),
        slowest: Math.min(a.slowest, b.slowest),
        task: Math.min(a.task, b.task),
        measures: Math.max(a.measures, b.measures),
      });

      const lowerScroll = (a: ScrollMetrics, b: ScrollMetrics): ScrollMetrics => ({
        p95: Math.min(a.p95, b.p95),
        max: Math.min(a.max, b.max),
        taskPerFrame: Math.min(a.taskPerFrame, b.taskPerFrame),
      });

      const measureScroll = async (withCard: boolean) => {
        if (withCard) await ensureCardOpen();
        try {
          return scrollOf([
            await scrollStats(window),
            await scrollStats(window),
            await scrollStats(window),
          ]);
        } finally {
          if (withCard) await dismissCard();
        }
      };

      const measureCardPress = async (
        target: Locator,
        selector: string,
        cardTestId: string,
      ): Promise<number> => {
        const times: number[] = [];
        for (let n = 0; n < 3; n++) {
          times.push(await timePress(window, target, selector));
          await dismissCard(cardTestId);
        }
        return middleOf(times);
      };

      const unchecked = await measureTwoApart(
        async () => ({
          opened: await reopen(0),
          table: await typeInTable(false),
          paste: await pasteParagraph(false),
          scrolled: await measureScroll(false),
        }),
        (a, b) => ({
          opened: lowerOpened(a.opened, b.opened),
          table: lowerKeys(a.table, b.table),
          paste: lowerPaste(a.paste, b.paste),
          scrolled: lowerScroll(a.scrolled, b.scrolled),
        }),
      );

      // Check every prose, bullet and table sentence via report_check, plus real table figure checks.
      for (let loop = 0; loop < 30; loop++) {
        const { task, sentences } = await checkTask(agent, mindId, false);
        if (sentences.length === 0) break;
        const mapped = sentences.map((each) => {
          const found = resultsFor([each], proseSentences, cite)[0];
          return found ?? { n: each.n, verdict: "supported", cites: [fallbackCite] };
        });
        for (let off = 0; off < mapped.length; off += 25) {
          const rep = await agent.callTool({
            name: "report_check",
            arguments: { mindId, task, results: mapped.slice(off, off + 25) },
          });
          expect(rep.isError ?? false, JSON.stringify(rep.content)).toBe(false);
        }
      }
      const tableFigureRows = await window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const schedule = await core.getFigureSchedule(id);
        return schedule.rows
          .filter((row) => row.place.table && row.locator.kind === "text")
          .map((row) => ({
            id: row.id,
            locator: row.locator,
            reading: row.reading,
            context: row.context ?? "",
            footing: row.footing,
          }));
      }, mindId);
      expect(tableFigureRows.length, "table figure rows found").toBeGreaterThanOrEqual(50);
      await frontMind(window)
        .getByTestId("mind-editor")
        .evaluate((dom, rows) => {
          const editor = (dom as unknown as { editor: Editor }).editor;
          const byBlock = new Map<string, (typeof rows)[number][]>();
          for (const row of rows) {
            if (row.locator.kind !== "text") continue;
            const list = byBlock.get(row.locator.from.blockId) ?? [];
            list.push(row);
            byBlock.set(row.locator.from.blockId, list);
          }
          const claimType = editor.state.schema.marks.claimCheck;
          if (!claimType) return;
          const tr = editor.state.tr;
          editor.state.doc.descendants((node, pos) => {
            if (!node.isTextblock) return true;
            const blockId = node.attrs.id;
            if (typeof blockId !== "string") return false;
            const cellRows = byBlock.get(blockId);
            if (!cellRows?.length) return false;
            node.forEach((child, offset) => {
              if (!child.isText) return;
              const mark = child.marks.find((each) => each.type === claimType);
              if (!mark) return;
              const attrs = mark.attrs as Record<string, unknown>;
              const { parts: _parts, figures: _figs, remainder: _rem, ...basis } = attrs;
              const figures = cellRows.map((row) => ({
                ...basis,
                id: row.id,
                locator: row.locator,
                reading: row.reading,
                calculated: null,
                context: row.context,
                sourceInput: null,
                roundedFrom: null,
                difference: null,
                footing: row.footing,
              }));
              const from = pos + 1 + offset;
              tr.removeMark(from, from + child.nodeSize, claimType);
              tr.addMark(
                from,
                from + child.nodeSize,
                claimType.create({ ...basis, figures, remainder: null }),
              );
            });
            return false;
          });
          if (tr.docChanged) editor.view.dispatch(tr);
        }, tableFigureRows);
      const markCount = await frontMind(window).locator('[data-testid="claim-mark"]').count();
      expect(markCount, "realistic Note has prose, bullet and table marks").toBeGreaterThanOrEqual(
        180,
      );

      const checked = await measureTwoApart(
        async () => {
          const table = await typeInTable(true);
          const paste = await pasteParagraph(true);
          const scrolled = await measureScroll(true);
          const markCard = await measureCardPress(
            frontMind(window).locator('[data-testid="claim-mark"]:not([data-quiet])').first(),
            '[data-testid="claim-card"]',
            "claim-card",
          );
          const checkCard = await measureCardPress(
            noteCheck(window),
            '[data-testid="check-card"]',
            "check-card",
          );
          const opened = await reopen(markCount);
          return { opened, table, paste, scrolled, markCard, checkCard };
        },
        (a, b) => ({
          opened: lowerOpened(a.opened, b.opened),
          table: lowerKeys(a.table, b.table),
          paste: lowerPaste(a.paste, b.paste),
          scrolled: lowerScroll(a.scrolled, b.scrolled),
          markCard: Math.min(a.markCard, b.markCard),
          checkCard: Math.min(a.checkCard, b.checkCard),
        }),
      );
      const {
        opened: checkedOpened,
        table: checkedTable,
        paste: checkedPaste,
        scrolled: checkedScroll,
        markCard,
        checkCard,
      } = checked;

      const summary = { marks: markCount, unchecked, checked };
      console.log(`Realistic checked Note with tables (ms): ${JSON.stringify(summary)}`);
      test.info().annotations.push({ type: "speed", description: JSON.stringify(summary) });

      // Typing in a checked table cell must not re-measure every mark in the table (#3943).
      expect(
        checkedTable.measures,
        "places measured per key in a checked table cell",
      ).toBeLessThanOrEqual(unchecked.table.measures + 4);
      expect(
        checkedTable.median,
        "keydown to next frame in a checked table cell",
      ).toBeLessThanOrEqual(unchecked.table.median * 1.5 + 15);
      expect(
        checkedTable.slowest,
        "90th-percentile key in a checked table cell",
      ).toBeLessThanOrEqual(Math.max(unchecked.table.slowest, checkedTable.median) * 3);

      // Pasting a multi-sentence paragraph shifts marks below without re-measuring the Note (#3943).
      expect(
        checkedPaste.measures,
        "places measured pasting into a checked paragraph",
      ).toBeLessThanOrEqual(unchecked.paste.measures + 11);
      expect(unchecked.paste.task, "unchecked paste measured renderer task work").toBeGreaterThan(
        0,
      );
      if (process.platform === "linux") {
        // Sharp renderer task bound on Linux (catches a 50 ms regression 10 of 10; #1741).
        expect(
          checkedPaste.task,
          "renderer task work pasting into a checked paragraph",
        ).toBeLessThanOrEqual(unchecked.paste.task * 3);
      }
      // Backstop only: on a 30 Hz display wall time moves in whole 33 ms frames (#1741).
      expect(checkedPaste.median, "paste latency with a check card open").toBeLessThanOrEqual(
        unchecked.paste.median * 3.5,
      );
      expect(
        checkedPaste.slowest,
        "second-slowest paste latency with a check card open",
      ).toBeLessThanOrEqual(Math.max(unchecked.paste.slowest, checkedPaste.median) * 2.5);

      // Scrolling with an open check card must stay within a small multiple of unchecked scrolling (#3943).
      expect(
        unchecked.scrolled.taskPerFrame,
        "unchecked scroll measured renderer task work",
      ).toBeGreaterThan(0);
      expect(
        checkedScroll.p95,
        "95th-percentile frame scrolling with a check card open",
      ).toBeLessThanOrEqual(unchecked.scrolled.p95 * 2);
      expect(
        checkedScroll.max,
        "longest frame scrolling with a check card open",
      ).toBeLessThanOrEqual(unchecked.scrolled.max * 6);
      expect(
        checkedScroll.taskPerFrame,
        "renderer task work per scroll frame with a check card open",
      ).toBeLessThanOrEqual(unchecked.scrolled.taskPerFrame * 3.5);
      expect(markCard, "opening a check card").toBeLessThanOrEqual(checkCard * 4);
      expect(checkedOpened.wall, "reopening the realistic checked Note").toBeLessThanOrEqual(
        unchecked.opened.wall * 2 + 100,
      );
    } finally {
      await agent.close();
    }
  } finally {
    await app.close();
  }
});
