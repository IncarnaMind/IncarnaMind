import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { AgentToolName, CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  capture,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  launchApp,
  motionSettled,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * One-line working state and grouped steps in a Note's conversation (#3940):
 * - While working, one non-wrapping line (truncated with ellipsis in a narrow box) with count
 *   for consecutive Document reads ("Reading 10 Documents"), time so far, and chevron.
 * - Steps open at the start of each request, and closing them keeps the box compact.
 * - One row per Document regardless of how many parts it was read in (no percentages, no "it is
 *   long"); a run of reads collapses to "Read 10 Documents" opening to their names; changes and
 *   commands stay one row each.
 * - After the reply, "Worked for Ns" opens to the same grouped steps.
 * - A question card shows by itself with the waiting line.
 * - Failed steps / unreadable Documents stay visible without opening anything when the turn ends.
 */

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));

const LONG_DOC_NAME =
  "Quarterly harbour operations, freight loading, and passenger boarding timetable review – North Pier and Kestrel Bay 2026";
const TENTH_DOC_NAME = "Ferry interview 9 – harbour log";
const BAD_DOC_NAME = "Corrupt harbour scan";

type AgentCallHoldGlobal = {
  incarnamindAgentCallHold?: {
    hold(tool: AgentToolName, summary?: string): void;
    heldCount(): number;
    release(): void;
  };
};

const holdAgentCall = (app: ElectronApplication, tool: AgentToolName, summary?: string) =>
  app.evaluate(
    (_electron, args) => {
      const hold = (globalThis as unknown as AgentCallHoldGlobal).incarnamindAgentCallHold;
      if (!hold)
        throw new Error("Agent call hold hook is off: launch with INCARNAMIND_TEST_HOOKS=1.");
      hold.hold(args.tool, args.summary);
    },
    { tool, summary },
  );

const heldAgentCalls = (app: ElectronApplication) =>
  app.evaluate(
    () => (globalThis as unknown as AgentCallHoldGlobal).incarnamindAgentCallHold?.heldCount() ?? 0,
  );

const releaseAgentCalls = (app: ElectronApplication) =>
  app.evaluate(() => {
    (globalThis as unknown as AgentCallHoldGlobal).incarnamindAgentCallHold?.release();
  });

function longReportMarkdown(): string {
  const sections = Array.from(
    { length: 150 },
    (_, index) =>
      `## Section ${index + 1}: Pier ${index + 1} crossing observations\n\n` +
      `During week ${index + 1} of the autumn timetable at Kestrel Bay, the 07:40 ferry crossing ` +
      `loaded freight vans ahead of foot passengers on pier ${index + 1}. Dispatch logs recorded ` +
      `average departures fourteen minutes behind schedule, causing regular commuters to miss the ` +
      `08:15 regional rail connection into Port Arden and creating queues back to the ticket kiosk.`,
  );
  return `# ${LONG_DOC_NAME}\n\n${sections.join("\n\n")}\n`;
}

async function setupHarbourTenDocs(window: Page): Promise<{
  mindId: string;
  longDocId: string;
  docIds: string[];
  badDocId: string;
}> {
  const paths: string[] = [];
  const longPath = join(sources, `${LONG_DOC_NAME}.md`);
  await writeFile(longPath, longReportMarkdown());
  paths.push(longPath);

  const otherNames: string[] = [];
  for (let index = 1; index <= 9; index += 1) {
    const name = `Ferry interview ${index} – harbour log`;
    otherNames.push(name);
    const filePath = join(sources, `${name}.md`);
    await writeFile(
      filePath,
      `# ${name}\n\nCrossing log ${index}: the 07:40 ferry left late because freight vans boarded first.\n`,
    );
    paths.push(filePath);
  }
  const badPath = join(sources, `${BAD_DOC_NAME}.pdf`);
  await writeFile(badPath, "not a valid pdf");

  const setup = await window.evaluate(
    async ({ readablePaths, brokenPath, longName, others, badName }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await bridge.addDocuments(readablePaths, { groupId: folder.id });
      await bridge.addDocuments([brokenPath], { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const docs = await bridge.listDocuments();
      const byName = new Map(docs.map((doc) => [doc.name, doc.id]));
      return {
        folderId: folder.id,
        longDocId: byName.get(longName) ?? "",
        docIds: others.map((name) => byName.get(name) ?? "").filter(Boolean),
        badDocId: byName.get(badName) ?? "",
      };
    },
    {
      readablePaths: paths,
      brokenPath: badPath,
      longName: LONG_DOC_NAME,
      others: otherNames,
      badName: BAD_DOC_NAME,
    },
  );
  await expectReadyDocuments(window, 10);
  await expect
    .poll(
      () =>
        window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const doc = (await bridge.listDocuments()).find((each) => each.id === id);
          return doc?.status ?? "";
        }, setup.badDocId),
      { timeout: 20_000 },
    )
    .toBe("failed");

  const mindId = await writeNote(
    window,
    "Harbour notes",
    [{ text: "Summary of the Kestrel Bay 07:40 crossing reports." }],
    { folderId: setup.folderId },
  );
  await openKestrelNote(window, mindId);
  return { mindId, longDocId: setup.longDocId, docIds: setup.docIds, badDocId: setup.badDocId };
}

const outcomesOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.noteTurnsForMind(id)).map((turn) => turn.outcome);
  }, mindId);

async function ended(window: Page, mindId: string, before: number) {
  await expect
    .poll(
      async () => {
        const outcomes = await outcomesOf(window, mindId);
        return outcomes.length > before && outcomes.at(-1) !== "working";
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

async function assertSingleNonWrappingLine(toggle: Locator) {
  const metrics = await toggle.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const label = element.querySelector<HTMLElement>(".note-column-live-text");
    const style = label ? getComputedStyle(label) : null;
    return {
      height: Math.round(rect.height),
      overflowX: label ? label.scrollWidth > label.clientWidth : false,
      whiteSpace: style?.whiteSpace ?? "",
      textOverflow: style?.textOverflow ?? "",
    };
  });
  expect(metrics.height).toBeLessThanOrEqual(34);
  expect(metrics.whiteSpace).toBe("nowrap");
  expect(metrics.textOverflow).toBe("ellipsis");
  return metrics;
}

test("working shows one non-wrapping line, groups reads to one row per Document, preserves question cards, and keeps failures visible at the end in English and Chinese (#3940)", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const { mindId, longDocId, docIds, badDocId } = await setupHarbourTenDocs(window);
    expect(longDocId).not.toBe("");
    expect(docIds).toHaveLength(9);
    expect(badDocId).not.toBe("");
    await writeFile(join(bin, "mode.docs"), JSON.stringify({ longDocId, docIds, badDocId }));

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const panel = group.getByTestId("note-ask-panel");
    const column = window.getByTestId("note-column");

    await stepTo(0);
    await nextRun("many-reads");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Compare all ten harbour reports and update the note");
    await window.keyboard.press("Enter");

    // Open the upward conversation box at the Note's foot.
    await stepTo(2);
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(panel).toBeVisible();

    // Steps start open. Close them to inspect the compact working line.
    const liveToggle = panel.getByTestId("note-column-live-toggle");
    await expect(liveToggle).toContainText(`Reading “${LONG_DOC_NAME}”`, { timeout: 20_000 });
    await expect(liveToggle).toHaveAttribute("aria-expanded", "true");
    await pointAndClick(window, liveToggle);
    await expect(liveToggle).toHaveAttribute("aria-expanded", "false");
    await expect(panel.getByTestId("note-column-steps-list")).toHaveCount(0);
    await expect(panel).not.toContainText("%");
    await expect(panel).not.toContainText("it is long");

    // In a narrow window, the long Document name is cut with an ellipsis on one line, never wrapped.
    await setWindowSize(app, window, 900, 760);
    const narrowMetrics = await assertSingleNonWrappingLine(liveToggle);
    expect(narrowMetrics.overflowX).toBe(true);
    await capture(window, "working-narrow-ellipsis-en");

    // Back to wide window: measure box height before reading 9 more Documents.
    await setWindowSize(app, window, 1440, 900);
    await window.mouse.move(10, 10);
    await expect(panel).not.toHaveAttribute("data-held", "");
    await expect(liveToggle).toHaveAttribute("aria-expanded", "false");
    await motionSettled(window);
    const boxHeightBefore = Math.round((await panel.boundingBox())?.height ?? 0);

    // Read 9 more Documents, holding the 10th MCP read open on the server before the draft
    // streams: the live line updates in place to "Reading 10 Documents" / "正在读 10 个文档" and
    // the closed box does NOT grow.
    await holdAgentCall(app, "read_passages", TENTH_DOC_NAME);
    await stepTo(3);
    await expect.poll(() => heldAgentCalls(app), { timeout: 20_000 }).toBe(1);
    await expect(liveToggle).toContainText("Reading 10 Documents", { timeout: 20_000 });
    await expect(liveToggle).toHaveAttribute("aria-expanded", "false");
    await assertSingleNonWrappingLine(liveToggle);
    await motionSettled(window);
    const boxHeightAfter = Math.round((await panel.boundingBox())?.height ?? 0);
    expect(Math.abs(boxHeightAfter - boxHeightBefore)).toBeLessThanOrEqual(4);
    await capture(window, "working-one-line-upward-en");
    await setLanguage(window, "zh-CN");
    await expect(liveToggle).toContainText("正在读 10 个文档");
    await setLanguage(window, "en");
    await expect(liveToggle).toContainText("Reading 10 Documents");

    // Move to the left column while the 10th read is still held on the server: side column shows
    // the active "Reading 10 Documents" label in both languages.
    await fromConversationMenu(window, panel, "conversation-move-left");
    await expect(column).toBeVisible();
    const colToggle = column.getByTestId("note-column-live-toggle");
    await expect(colToggle).toContainText("Reading 10 Documents");
    await assertSingleNonWrappingLine(colToggle);
    await capture(window, "working-one-line-column-en");

    await setLanguage(window, "zh-CN");
    await expect(colToggle).toContainText("正在读 10 个文档");
    await capture(window, "working-one-line-column-zh");
    await setLanguage(window, "en");

    // A draft delta arriving while the 10th server read is held open shows in the Note without
    // replacing the active "Reading 10 Documents" live label in either language (#4046).
    await stepTo(4);
    const parallelDraft = group.getByTestId("streamed-draft");
    await expect(parallelDraft).toContainText("Harbour summary draft streaming in parallel.", {
      timeout: 20_000,
    });
    expect(await heldAgentCalls(app)).toBe(1);
    await expect(colToggle).toContainText("Reading 10 Documents");
    await setLanguage(window, "zh-CN");
    await expect(colToggle).toContainText("正在读 10 个文档");
    await setLanguage(window, "en");
    await expect(colToggle).toContainText("Reading 10 Documents");

    // Release ONLY the 10th server read while the streamed draft stays open: the draft remains in
    // the Note and the live line transitions to "Writing the change" / "正在写修改" (#4046).
    await releaseAgentCalls(app);
    await expect.poll(() => heldAgentCalls(app), { timeout: 20_000 }).toBe(0);
    await expect(parallelDraft).toContainText("Harbour summary draft streaming in parallel.");
    await expect(colToggle).toContainText("Writing the change", { timeout: 20_000 });
    await assertSingleNonWrappingLine(colToggle);
    await setLanguage(window, "zh-CN");
    await expect(colToggle).toContainText("正在写修改");
    await expect(parallelDraft).toContainText("Harbour summary draft streaming in parallel.");
    await setLanguage(window, "en");
    await expect(colToggle).toContainText("Writing the change");

    // Release the draft separately: once it clears, the live line switches immediately to
    // "Thinking" / "思考中" while steps hold all 10 distinct Documents (#4046).
    await stepTo(5);
    await expect(parallelDraft).toHaveCount(0, { timeout: 20_000 });
    await expect(colToggle).toContainText("Thinking", { timeout: 20_000 });
    await assertSingleNonWrappingLine(colToggle);

    // Open the steps if the conversation kept them closed when it moved to the left.
    if ((await colToggle.getAttribute("aria-expanded")) === "false") {
      await pointAndClick(window, colToggle);
    }
    await expect(colToggle).toHaveAttribute("aria-expanded", "true");
    const readsToggle = column.getByTestId("note-column-reads-toggle");
    await expect(readsToggle).toContainText("Read 10 Documents");
    await expect(column.getByTestId("note-column-reasoning-row")).toHaveAttribute(
      "data-state",
      "running",
    );
    await capture(window, "working-steps-open-en");

    await pointAndClick(window, readsToggle);
    const docRows = column.getByTestId("note-column-read-doc");
    await expect(docRows).toHaveCount(10);
    const names = await docRows.allTextContents();
    expect(names.filter((name) => name === LONG_DOC_NAME)).toHaveLength(1);
    await expect(column).not.toContainText("%");
    await expect(column).not.toContainText("it is long");
    await capture(window, "working-steps-reads-open-en");

    // Second press closes the steps.
    await pointAndClick(window, colToggle);
    await expect(colToggle).toHaveAttribute("aria-expanded", "false");
    await expect(column.getByTestId("note-column-steps-list")).toHaveCount(0);

    await setLanguage(window, "zh-CN");
    await expect(colToggle).toContainText("思考中");
    await pointAndClick(window, colToggle);
    await expect(column.getByTestId("note-column-reads-toggle")).toContainText("读了 10 个文档");
    await capture(window, "working-steps-open-zh");
    await pointAndClick(window, column.getByTestId("note-column-reads-toggle"));
    await expect(column.getByTestId("note-column-read-doc")).toHaveCount(10);
    const firstReadDocBox = await column
      .getByTestId("note-column-read-doc")
      .first()
      .evaluate((el) => {
        const list = el.closest(".note-column-list")?.getBoundingClientRect();
        const item = el.getBoundingClientRect();
        return {
          fitsInsideList: list ? item.right <= list.right + 1 : false,
          truncated: el.scrollWidth > el.clientWidth,
        };
      });
    expect(firstReadDocBox.fitsInsideList).toBe(true);
    expect(firstReadDocBox.truncated).toBe(true);
    await capture(window, "working-steps-reads-open-zh");
    await pointAndClick(window, colToggle);
    await setLanguage(window, "en");

    // Failed Document read + Note change + Question card: question card stands by itself with waiting line.
    await stepTo(6);
    await expect(column.getByTestId("own-ask-card")).toBeVisible({ timeout: 20_000 });
    await expect(column.getByTestId("own-waiting")).toContainText("Waiting for you");
    await capture(window, "working-question-card-en");

    // Deny the command so the turn finishes with its reply.
    await pointAndClick(window, column.getByTestId("own-ask-deny"));
    await ended(window, mindId, before);

    // After reply: collapsed "Worked for Ns" line (no "only in part"), AND failed Document read visible without opening!
    const doneToggle = column.getByTestId("note-column-steps-toggle").last();
    await expect(doneToggle).toHaveText(/^Worked for \d+s$/);
    await expect(doneToggle).toHaveAttribute("aria-expanded", "false");
    const visibleFailed = column.getByTestId("note-column-failed-steps");
    await expect(visibleFailed).toBeVisible();
    await expect(visibleFailed).toContainText(`Couldn’t read “${BAD_DOC_NAME}”`);
    await expect(visibleFailed).not.toContainText("denied");
    await capture(window, "reply-done-collapsed-with-failure-en");

    await setLanguage(window, "zh-CN");
    await expect(doneToggle).toHaveText(/^用时 \d+ 秒$/);
    await expect(visibleFailed).toContainText(`无法读取“${BAD_DOC_NAME}”`);
    await expect(visibleFailed).not.toContainText("已拒绝");
    await capture(window, "reply-done-collapsed-with-failure-zh");
    await setLanguage(window, "en");

    // Opening "Worked for Ns" shows the same grouped steps: 10-doc run, failed read, Note change, ran command (purpose), denied command (state first + purpose) — no raw command, no "Answered by" row, and own-tools notice out of the list.
    await pointAndClick(window, doneToggle);
    await window.mouse.move(10, 10);
    const stepsList = column.getByTestId("note-column-steps-list");
    await expect(column.getByTestId("note-column-failed-steps")).toHaveCount(0);
    await expect(column.getByTestId("note-column-reads-toggle")).toContainText("Read 10 Documents");
    await expect(stepsList).toContainText(`Couldn’t read “${BAD_DOC_NAME}”`);
    await expect(stepsList).toContainText("Changed “Harbour notes”");
    await expect(stepsList).toContainText("Summarise 07:40 crossing delays for 2026");
    await expect(stepsList).toContainText(
      "Not run, you denied it: Count the late 07:40 crossings and write them to late.md",
    );
    await expect(stepsList).not.toContainText("harbour_summary.py");
    await expect(stepsList).not.toContainText("late_crossings.py");
    await expect(stepsList).not.toContainText("Answered by");
    await expect(stepsList).not.toContainText("couldn’t finish");
    await expect(stepsList).not.toContainText("%");
    await expect(stepsList).not.toContainText("it is long");
    await expect(stepsList.getByTestId("note-column-reasoning-row")).toHaveAttribute(
      "data-state",
      "done",
    );
    await expect(stepsList.getByTestId("own-first")).toHaveCount(0);

    // Every step row stays on one single non-wrapping line.
    const rowHeights = await stepsList
      .locator(".note-column-step-row")
      .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
    expect(rowHeights.length).toBeGreaterThanOrEqual(6);
    for (const height of rowHeights) {
      expect(height).toBeLessThanOrEqual(28);
    }
    await capture(window, "reply-done-steps-open-en");
    await setLanguage(window, "zh-CN");
    await capture(window, "reply-done-steps-open-zh");
    await setLanguage(window, "en");

    // Pressing the unasked command row opens its raw command AND the own-tools notice directly under the code box.
    const cmdRows = stepsList.locator('[data-testid="own-step"][data-kind="command"]');
    await expect(cmdRows).toHaveCount(2);
    await pointAndClick(window, cmdRows.nth(0));
    await window.mouse.move(10, 10);
    await expect(cmdRows.nth(0)).toHaveAttribute("aria-expanded", "true");
    await expect(stepsList.getByTestId("note-column-command-code")).toContainText(
      "harbour_summary.py",
    );
    await expect(stepsList.getByTestId("own-first")).toHaveText(
      "You can see Claude Code’s own tool activity here. IncarnaMind can’t limit or undo those actions.",
    );
    await pointAndClick(window, cmdRows.nth(0));
    await expect(stepsList.getByTestId("note-column-command-code")).toHaveCount(0);
    await expect(stepsList.getByTestId("own-first")).toHaveCount(0);

    // Pressing the denied command row opens its raw command with NO own-tools notice under it.
    await pointAndClick(window, cmdRows.nth(1));
    await window.mouse.move(10, 10);
    await expect(cmdRows.nth(1)).toHaveAttribute("aria-expanded", "true");
    await expect(stepsList.getByTestId("note-column-command-code")).toContainText(
      "late_crossings.py",
    );
    await expect(stepsList.getByTestId("own-first")).toHaveCount(0);
    await pointAndClick(window, cmdRows.nth(1));
    await expect(stepsList.getByTestId("note-column-command-code")).toHaveCount(0);

    // Each request starts with its timeline open.
    await stepTo(0);
    await nextRun("long");
    const beforeSecond = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Check the timetable again");
    await window.keyboard.press("Enter");
    await stepTo(3);
    const secondLive = column.getByTestId("note-column-live-toggle");
    await expect(secondLive).toHaveAttribute("aria-expanded", "true", { timeout: 20_000 });
    await expect(column.getByTestId("note-column-steps-list").last()).toBeVisible();
    await stepTo(99);
    await ended(window, mindId, beforeSecond);
  } finally {
    await releaseAgentCalls(app).catch(() => {});
    await app.close();
  }
});

test("own-tools notice shows as a quiet foot line when an unasked turn has no command row, never while closed (#3940)", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const { mindId } = await setupHarbourTenDocs(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const panel = group.getByTestId("note-ask-panel");

    await nextRun("auto-read");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Read the timetable file");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);

    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(panel).toBeVisible();
    // The settled steps start closed.
    await expect(panel.getByTestId("own-first")).toHaveCount(0);

    // Opening steps shows the notice as the quiet last item at the foot of the list.
    await pointAndClick(window, panel.getByTestId("note-column-steps-toggle").last());
    const list = panel.getByTestId("note-column-steps-list");
    await expect(list.getByTestId("own-first")).toHaveText(
      "You can see Claude Code’s own tool activity here. IncarnaMind can’t limit or undo those actions.",
    );
    const lastIsNotice = await list.evaluate((ol) =>
      Boolean(ol.lastElementChild?.querySelector('[data-testid="own-first"]')),
    );
    expect(lastIsNotice).toBe(true);

    // Same in Simplified Chinese.
    await setLanguage(window, "zh-CN");
    await expect(list.getByTestId("own-first")).toHaveText(
      "你可以查看 Claude Code 自行调用工具的步骤，IncarnaMind 无法限制或撤销这些操作。",
    );
  } finally {
    await app.close();
  }
});
