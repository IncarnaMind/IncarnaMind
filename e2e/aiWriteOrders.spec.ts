import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Checkpoint, CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  askInNote,
  connectClaudeCode,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  noteAskBox,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  toggleConversationFromPageMenu,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

/*
 * Order table for AI writes into a Note (#4272, #4213):
 * One AI turn produces one accept History version and one Cmd+Z Undo step across visible, hidden,
 * closed-tab, failed, stopped, multi-turn, multi-Note, typing, and held-change orders.
 */

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const SEED = "The harbour handled 1,240 ship calls in 2025.";
const AI_PATTERN = /Order (?:[AB] )?write \d|Ferry interviews|Commuters miss/;

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
const setStep = (step: number) => writeFile(join(bin, "mode.step"), String(step));
const undoKey = (window: Page) => window.keyboard.press("ControlOrMeta+z");
const redoKey = (window: Page) => window.keyboard.press("ControlOrMeta+Shift+z");
const norm = (text: string) => text.replace(/\s+/g, " ").trim();

const editorText = (window: Page) =>
  frontMind(window)
    .locator(".ProseMirror")
    .first()
    .evaluate((pm) => {
      const clone = pm.cloneNode(true) as HTMLElement;
      for (const el of Array.from(clone.querySelectorAll('[data-testid^="applied"]'))) el.remove();
      return Array.from(clone.querySelectorAll("p, h1, h2, h3, h4"))
        .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join(" | ");
    });

async function checkpointsOf(window: Page, mindId: string): Promise<Checkpoint[]> {
  return window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listCheckpoints(id)).checkpoints;
  }, mindId);
}

async function waitTurnReply(window: Page, mindId: string) {
  await expect
    .poll(
      async () =>
        window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const turns = await bridge.noteTurnsForMind(id);
          return turns.length > 0 && turns[turns.length - 1]?.reply !== "";
        }, mindId),
      { timeout: 40_000 },
    )
    .toBe(true);
}

async function waitPill(window: Page, states: readonly string[], timeout = 40_000) {
  const pill = noteAskBox(window).getByTestId("note-ask-pill").first();
  await expect
    .poll(
      async () => {
        if ((await pill.count()) === 0) return states.includes("none");
        const state =
          (await pill.getAttribute("data-state", { timeout: 500 }).catch(() => null)) ?? "none";
        return states.includes(state);
      },
      { timeout },
    )
    .toBe(true);
}

async function prepareNote(
  window: Page,
  folderId: string,
  title: string,
  lines: readonly string[] = ["Typed before AI."],
): Promise<string> {
  const mindId = await writeNote(window, title, [{ text: SEED }], { folderId });
  await openKestrelNote(window, mindId);
  for (const line of lines) {
    await pointAndClick(window, frontMind(window).locator(".ProseMirror p").last());
    await window.keyboard.press("End");
    await window.keyboard.press("Enter");
    await window.keyboard.type(line);
    await expect(frontMind(window)).toContainText(line);
  }
  await window.waitForTimeout(300);
  return mindId;
}

async function undoToTarget(window: Page, target: string, maxPresses = 6): Promise<number> {
  await pointAndClick(window, frontMind(window).locator(".ProseMirror p").first());
  for (let press = 1; press <= maxPresses; press += 1) {
    await undoKey(window);
    await window.waitForTimeout(350);
    if ((await editorText(window)) === target) return press;
  }
  return -1;
}

async function bootSession() {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  const { folderId } = await connectClaudeCode(window, sources);
  return { app, window, folderId };
}

test("visible single-Note write orders: 1/2/3 writes, failures, Stop, pill Undo, explain, typing, and manual checkpoint", async () => {
  test.setTimeout(300_000);
  const { app, window, folderId } = await bootSession();
  try {
    // 1. One write, two writes, three writes, write+fail, two writes+fail -> 1 accept version & 1 Cmd+Z each.
    const standardRows: Array<{
      label: string;
      mode: string;
      steps: number[];
      expectEnd: string[];
    }> = [
      { label: "One write", mode: "order-one", steps: [], expectEnd: ["landed"] },
      { label: "Two writes", mode: "summary-two", steps: [1], expectEnd: ["landed"] },
      { label: "Three writes", mode: "order-three", steps: [1, 2], expectEnd: ["landed"] },
      {
        label: "One write then fail",
        mode: "order-one-fail",
        steps: [],
        expectEnd: ["landed", "failed"],
      },
      {
        label: "Two writes then fail",
        mode: "order-two-fail",
        steps: [1],
        expectEnd: ["landed", "failed"],
      },
    ];
    for (const row of standardRows) {
      const mindId = await prepareNote(window, folderId, `Order ${row.label}`);
      const pre = await editorText(window);
      await setStep(0);
      await nextRun(row.mode);
      await askInNote(window, "Add a summary");
      for (const step of row.steps) {
        await expect
          .poll(async () => AI_PATTERN.test(await editorText(window)), { timeout: 40_000 })
          .toBe(true);
        await setStep(step);
      }
      await waitPill(window, row.expectEnd);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);
      await window.waitForTimeout(400);
      expect(
        (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept"),
      ).toHaveLength(1);
      expect(await undoToTarget(window, pre)).toBe(1);
    }

    // 2. Stop before any write -> 0 versions, Note unchanged.
    {
      const mindId = await prepareNote(window, folderId, "Order Stop before write");
      const pre = await editorText(window);
      await setStep(0);
      await nextRun("order-gated-one");
      const { box } = await askInNote(window, "Add a summary");
      await waitPill(window, ["working"], 15_000);
      await window.waitForTimeout(500);
      await pointAndClick(window, box.getByTestId("note-ask-stop"));
      await expect(box.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });
      await window.waitForTimeout(400);
      expect(await checkpointsOf(window, mindId)).toHaveLength(0);
      expect(await editorText(window)).toBe(pre);
    }

    // 3. Write 1 then Stop -> 1 accept version & 1 Cmd+Z restores pre-AI text.
    {
      const mindId = await prepareNote(window, folderId, "Order Write then Stop");
      const pre = await editorText(window);
      await setStep(0);
      await nextRun("summary-two");
      const { box } = await askInNote(window, "Add a summary");
      await expect
        .poll(async () => AI_PATTERN.test(await editorText(window)), { timeout: 40_000 })
        .toBe(true);
      await pointAndClick(window, box.getByTestId("note-ask-stop"));
      await waitPill(window, ["stopped", "landed", "failed"], 15_000);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);
      expect(await undoToTarget(window, pre)).toBe(1);
    }

    // 4. Pill Undo after two writes -> 1 accept version and clicking Undo removes both writes.
    {
      const mindId = await prepareNote(window, folderId, "Order Pill Undo");
      const pre = await editorText(window);
      await setStep(0);
      await nextRun("summary-two");
      const { box } = await askInNote(window, "Add a summary");
      await expect
        .poll(async () => AI_PATTERN.test(await editorText(window)), { timeout: 40_000 })
        .toBe(true);
      await setStep(1);
      await waitPill(window, ["landed"]);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);
      await pointAndClick(window, box.getByTestId("note-ask-undo"));
      await expect.poll(() => editorText(window), { timeout: 10_000 }).toBe(pre);
    }

    // 5. Explain / no write -> 0 versions.
    {
      const mindId = await prepareNote(window, folderId, "Order Explain");
      await nextRun("explain");
      await askInNote(window, "Explain the harbour report");
      await waitPill(window, ["landed"]);
      await window.waitForTimeout(400);
      expect(await checkpointsOf(window, mindId)).toHaveLength(0);
    }

    // 6. User types between writes -> 1 accept version, user typing preserved, 1 Cmd+Z removes AI writes.
    {
      const mindId = await prepareNote(window, folderId, "Order Typing between writes");
      await setStep(0);
      await nextRun("order-three");
      await askInNote(window, "Add a summary");
      await expect.poll(() => editorText(window), { timeout: 40_000 }).toContain("Order write 1.");
      await pointAndClick(window, frontMind(window).locator(".ProseMirror p").first());
      await window.keyboard.press("End");
      await window.keyboard.type(" Mid-turn words.");
      await setStep(1);
      await expect.poll(() => editorText(window), { timeout: 40_000 }).toContain("Order write 2.");
      await setStep(2);
      await waitPill(window, ["landed"]);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);
      expect(await editorText(window)).toContain("Mid-turn words.");
      expect(await editorText(window)).toContain("Order write 3.");
    }

    // 7. Manual History version saved between writes -> 2 versions (1 manual + 1 accept) and 1 Cmd+Z removes AI writes.
    {
      const mindId = await prepareNote(window, folderId, "Order Manual version between writes");
      const pre = await editorText(window);
      await setStep(0);
      await nextRun("order-three");
      await askInNote(window, "Add a summary");
      await expect.poll(() => editorText(window), { timeout: 40_000 }).toContain("Order write 1.");
      await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.saveCheckpoint(id, "others");
      }, mindId);
      await setStep(1);
      await expect.poll(() => editorText(window), { timeout: 40_000 }).toContain("Order write 2.");
      await setStep(2);
      await waitPill(window, ["landed"]);
      await expect
        .poll(async () => (await checkpointsOf(window, mindId)).length, { timeout: 15_000 })
        .toBe(2);
      const saved = await checkpointsOf(window, mindId);
      expect(saved.filter((c) => c.reason === "accept")).toHaveLength(1);
      expect(await undoToTarget(window, pre)).toBe(1);
    }
  } finally {
    await app.close();
  }
});

test("hidden and closed tab orders including tab closed after write 1", async () => {
  test.setTimeout(300_000);
  const { app, window, folderId } = await bootSession();
  try {
    const otherNote = await writeNote(
      window,
      "Timetable notes",
      [{ text: "The 07:40 crossing leaves at 07:40." }],
      { folderId },
    );

    const tabRows: Array<{
      label: string;
      mode: string;
      steps: number[];
      how: "hide" | "close";
      waitFirstVisible?: boolean;
      verifyRedo?: boolean;
      /** The control on the line about the other Note that goes back to it; the list otherwise. */
      backBy?: "note-ask-other-note-name" | "note-ask-open";
    }> = [
      {
        label: "Hidden 1 write",
        mode: "order-gated-one",
        steps: [1],
        how: "hide",
        backBy: "note-ask-other-note-name",
      },
      { label: "Hidden 2 writes", mode: "order-gated-two", steps: [1, 2], how: "hide" },
      {
        label: "Closed 1 write",
        mode: "order-gated-one",
        steps: [1],
        how: "close",
        backBy: "note-ask-open",
      },
      { label: "Closed 2 writes", mode: "order-gated-two", steps: [1, 2], how: "close" },
      {
        label: "Closed after write 1",
        mode: "summary-two",
        steps: [1],
        how: "close",
        waitFirstVisible: true,
      },
      {
        label: "Hidden after write 1",
        mode: "summary-two",
        steps: [1],
        how: "hide",
        waitFirstVisible: true,
      },
      {
        label: "Hidden after write 1 of 3",
        mode: "order-three",
        steps: [1, 2],
        how: "hide",
        waitFirstVisible: true,
        verifyRedo: true,
      },
    ];

    for (const row of tabRows) {
      const title = `Tab ${row.label}`;
      const mindId = await prepareNote(window, folderId, title);
      const pre = await editorText(window);
      await setStep(0);
      await nextRun(row.mode);
      await askInNote(window, "Add a summary");
      await waitPill(window, ["working"], 15_000);
      if (row.waitFirstVisible) {
        await expect
          .poll(async () => AI_PATTERN.test(await editorText(window)), { timeout: 40_000 })
          .toBe(true);
      }
      await openKestrelNote(window, otherNote);
      if (row.how === "close") {
        const tab = window.getByRole("tab", { name: new RegExp(title) }).first();
        await pointAndClick(window, tab.locator("..").getByTestId("tab-close"));
        await expect(window.getByRole("tab", { name: new RegExp(title) })).toHaveCount(0);
      }
      for (const step of row.steps) {
        await setStep(step);
        await window.waitForTimeout(800);
      }
      await waitTurnReply(window, mindId);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);
      await window.waitForTimeout(400);
      const acceptVersions = (await checkpointsOf(window, mindId)).filter(
        (c) => c.reason === "accept",
      );
      expect(acceptVersions).toHaveLength(1);

      if (row.backBy) {
        const line = window.getByTestId("note-ask-other-note").filter({ hasText: title });
        await pointAndClick(window, line.getByTestId(row.backBy));
        await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
      } else {
        await openKestrelNote(window, mindId);
      }
      await expect
        .poll(async () => AI_PATTERN.test(await editorText(window)), { timeout: 15_000 })
        .toBe(true);
      const afterTurn = await editorText(window);
      expect(await undoToTarget(window, pre)).toBe(1);
      if (row.verifyRedo) {
        await redoKey(window);
        await expect.poll(() => editorText(window), { timeout: 10_000 }).toBe(afterTurn);
      }
    }
  } finally {
    await app.close();
  }
});

test("multi-turn Send again, two Notes, concurrent turns, and held-change review orders", async () => {
  test.setTimeout(300_000);
  const { app, window, folderId } = await bootSession();
  try {
    // 1. Same Note: Turn 1 -> Turn 2 -> Send again => 3 accept versions, 3 Cmd+Z presses back to pre-AI text.
    {
      const mindId = await prepareNote(window, folderId, "Order Multi-turn");
      const pre = await editorText(window);
      await setStep(0);
      await nextRun("order-one");
      await askInNote(window, "Add a summary");
      await waitPill(window, ["landed"]);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);

      await setStep(0);
      await nextRun("summary-two");
      await askInNote(window, "Add a second summary");
      await expect
        .poll(() => editorText(window), { timeout: 40_000 })
        .toContain("Ferry interviews");
      await setStep(1);
      await waitPill(window, ["landed"]);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(2);

      await toggleConversationFromPageMenu(window);
      await nextRun("order-one");
      const sendAgain = window.getByTestId("note-column-send-again").last();
      await expect(sendAgain).toBeVisible({ timeout: 15_000 });
      await sendAgain.dispatchEvent("click");
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          { timeout: 40_000 },
        )
        .toBe(3);
      await toggleConversationFromPageMenu(window);
      expect(await undoToTarget(window, pre, 6)).toBe(3);
    }

    // 2. Two Notes written in one turn: Note A gets 1 accept version & 1 Cmd+Z; Note B holds cards (0 accept versions).
    {
      const noteA = await prepareNote(window, folderId, "Order TwoNotes A");
      const preA = await editorText(window);
      const noteB = await writeNote(
        window,
        "Order TwoNotes B",
        [{ text: "The 07:40 crossing leaves at 07:40." }],
        { folderId },
      );
      await writeFile(join(bin, "mode.other"), noteB);
      await setStep(0);
      await nextRun("order-two-notes");
      await askInNote(window, "Add a summary");
      await expect
        .poll(() => editorText(window), { timeout: 40_000 })
        .toContain("Order A write 1.");
      await setStep(1);
      await waitPill(window, ["landed"]);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, noteA)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);
      expect(
        (await checkpointsOf(window, noteB)).filter((c) => c.reason === "accept"),
      ).toHaveLength(0);
      expect(await undoToTarget(window, preA)).toBe(1);
    }

    // 3. Two concurrent turns on two Notes: 1 accept version on Note A, none yet on Note B.
    {
      const noteA = await prepareNote(window, folderId, "Order Concurrent A");
      const preA = await editorText(window);
      const noteB = await writeNote(
        window,
        "Order Concurrent B",
        [{ text: "The 07:40 crossing leaves at 07:40." }],
        { folderId },
      );
      await setStep(0);
      await nextRun("summary-two");
      await askInNote(window, "Add a summary");
      await expect
        .poll(() => editorText(window), { timeout: 40_000 })
        .toContain("Ferry interviews");
      await openKestrelNote(window, noteB);
      const started = await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.askInNote({ mindId: id, words: "Add a summary" })).kind;
      }, noteB);
      expect(started).toBe("started");
      await expect
        .poll(() => editorText(window), { timeout: 40_000 })
        .toContain("Ferry interviews");
      await setStep(1);
      await waitTurnReply(window, noteA);
      await waitTurnReply(window, noteB);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, noteA)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);
      // Note B's request didn't come from its box, so its change waits as Proposals, and a change
      // that isn't applied yet saves no version (#4209).
      expect(
        (await checkpointsOf(window, noteB)).filter((c) => c.reason === "accept"),
      ).toHaveLength(0);
      await openKestrelNote(window, noteA);
      expect(await undoToTarget(window, preA)).toBe(1);
    }

    // 4. Held large rewrite -> 0 versions before Accept, then Accept all -> 1 accept version.
    {
      const mindId = await prepareNote(window, folderId, "Order Held rewrite", [
        "Typed line one.",
        "Typed line two.",
        "Typed line three.",
      ]);
      await setStep(0);
      await nextRun("rewrite-all");
      await askInNote(window, "Rewrite the whole note");
      await waitPill(window, ["landed", "waiting"]);
      await window.waitForTimeout(400);
      expect(await checkpointsOf(window, mindId)).toHaveLength(0);
      const acceptAll = frontMind(window).getByTestId("proposals-accept-all");
      await expect(acceptAll).toBeVisible({ timeout: 10_000 });
      await pointAndClick(window, acceptAll);
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBe(1);
    }

    // 5. Add then strike -> 0 versions before Accept (held for review), accepting -> 1 accept version.
    {
      const mindId = await prepareNote(window, folderId, "Order Add then strike");
      await setStep(0);
      await nextRun("order-add-strike");
      await askInNote(window, "Add and fix");
      await expect.poll(() => editorText(window), { timeout: 40_000 }).toContain("Order write 1.");
      await setStep(1);
      await waitPill(window, ["landed", "waiting"]);
      await window.waitForTimeout(400);
      expect(await checkpointsOf(window, mindId)).toHaveLength(0);
      const acceptButtons = frontMind(window).locator('[data-testid="change-accept"]');
      await expect(acceptButtons.first()).toBeVisible({ timeout: 10_000 });
      const count = await acceptButtons.count();
      for (let i = 0; i < count; i += 1) {
        await pointAndClick(window, acceptButtons.first());
        await window.waitForTimeout(250);
      }
      await expect
        .poll(
          async () =>
            (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
          {
            timeout: 15_000,
          },
        )
        .toBeGreaterThanOrEqual(1);
    }
  } finally {
    await app.close();
  }
});

test("reopen after normal quit keeps the turn's single History version and applied text", async () => {
  test.setTimeout(180_000);
  const { app, window, folderId } = await bootSession();
  const mindId = await prepareNote(window, folderId, "Order Reopen quit");
  await setStep(0);
  await nextRun("summary-two");
  await askInNote(window, "Add a summary");
  await expect.poll(() => editorText(window), { timeout: 40_000 }).toContain("Ferry interviews");
  await setStep(1);
  await waitPill(window, ["landed"]);
  await expect
    .poll(
      async () => (await checkpointsOf(window, mindId)).filter((c) => c.reason === "accept").length,
      {
        timeout: 15_000,
      },
    )
    .toBe(1);
  await window.waitForTimeout(800);
  await app.close();

  const reopened = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await acceptPlainTextKeys(reopened.window);
    await setWindowSize(reopened.app, reopened.window, 1440, 900);
    await openKestrelNote(reopened.window, mindId);
    await expect
      .poll(async () => norm(await editorText(reopened.window)), { timeout: 15_000 })
      .toContain("Ferry interviews");
    expect(await editorText(reopened.window)).toContain("Commuters miss");
    expect(
      (await checkpointsOf(reopened.window, mindId)).filter((c) => c.reason === "accept"),
    ).toHaveLength(1);
  } finally {
    await reopened.app.close();
  }
});
