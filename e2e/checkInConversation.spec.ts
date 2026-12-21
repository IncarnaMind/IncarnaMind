import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  askInNote,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  launchApp,
  motionSettled,
  noteAskBox,
  noteCheck,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { assertNoBuiltInChatModel, installAcpDryRunShim } from "./ownAiStandIn";

/*
 * The Note's Check on a program that runs no background Check (#4343): with only Antigravity ticked
 * as the User's own AI (the scripted ACP stand-in, no model, no keys), one press asks in the Note's
 * conversation, as a typed whole-Note Check does. The request shows there, the button reads as
 * checking while the turn runs, and the Note ends checked. When that request fails, the
 * conversation already says why, so the Check's card opens by itself only when it is not on screen.
 */

const FERRY = "The 07:40 crossing leaves from Pier 2.";
const OFFICE = "The harbour office opens at 08:00 on weekdays.";

let dataDir: string;
let sources: string;
let ownBin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, ownBin]) await removeDataFolder(folder);
});

const core = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

test("with only Antigravity ticked, the Note's Check asks in the Note's conversation and the Note ends checked (#4343)", async () => {
  test.setTimeout(180_000);
  const doc = join(sources, "Harbour.md");
  await writeFile(doc, `# Harbour\n\n${FERRY}\n\n${OFFICE}\n`);
  const agy = await installAcpDryRunShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    const bridge = await core(window);
    const folderId = await bridge.evaluate(async (incarnamind, file) => {
      const folder = await incarnamind.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await incarnamind.addDocuments([file], { groupId: folder.id });
      await incarnamind.setOwnAiProgram("antigravity", true);
      return folder.id;
    }, doc);
    await expectReadyDocuments(window, 1);
    const mindId = await writeNote(window, "Harbour notes", [{ text: FERRY }, { text: OFFICE }], {
      folderId,
    });
    await openKestrelNote(window, mindId);

    await window.evaluate(() => {
      const seen: string[] = [];
      (globalThis as unknown as { checkStatesSeen: string[] }).checkStatesSeen = seen;
      const note = () =>
        document.querySelector('[data-testid="note-check-place"] [data-testid="note-check"]');
      new MutationObserver(() => {
        const state = note()?.getAttribute("data-state") ?? "none";
        if (seen.at(-1) !== state) seen.push(state);
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await checkNote(window);

    const shown = async (name: string) => {
      await motionSettled(window);
      await test.info().attach(name, { body: await window.screenshot(), contentType: "image/png" });
      const card = window.getByTestId("check-card");
      const words = (await card.isVisible()) ? await card.innerText() : "(no check card)";
      await test.info().attach(`${name} card`, { body: words, contentType: "text/plain" });
    };
    await expect
      .poll(
        async () =>
          (await window.getByTestId("check-card").isVisible()) ||
          (await noteCheck(window).getAttribute("data-state")) !== "check",
      )
      .toBe(true);
    await shown("after the press");

    await expect(window.getByTestId("checks-asked")).toHaveCount(0);
    await expect(
      window.getByText("Check this note against my Documents.", { exact: true }).first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => (await bridge.evaluate((c, id) => c.noteTurnsForMind(id), mindId)).length, {
        timeout: 15_000,
      })
      .toBe(1);
    await expect
      .poll(
        async () => {
          const [state] = await bridge.evaluate(
            (c, id) => c.checkStates([{ kind: "note", mindId: id }]),
            mindId,
          );
          return state ? `${state.kind} ${state.done}/${state.total}` : "none";
        },
        { timeout: 60_000 },
      )
      .toBe("checked 2/2");
    await expect(noteCheck(window)).toHaveAttribute("data-state", "checked");
    const seen = await window.evaluate(
      () => (globalThis as unknown as { checkStatesSeen: string[] }).checkStatesSeen,
    );
    expect(seen).toContain("checking");
    await shown("at the end");
  } finally {
    await app.close();
  }
});

// protects=#4343: a Check asked in the Note's conversation that fails leaves its card shut while that conversation, which says why on the request, is on screen; pressing Check failed opens the card with the problem and Check again; with the conversation folded while it runs, the card opens by itself as for a background Check, and Try again on the folded line checks the Note; fails_when=the problem shows twice on one screen, a folded conversation's failure is never shown, or Try again on the folded line does nothing
test("a failed Check opens its card by itself only when the conversation is not on screen (#4343)", async () => {
  test.setTimeout(240_000);
  const doc = join(sources, "Harbour.md");
  await writeFile(doc, `# Harbour\n\n${FERRY}\n\n${OFFICE}\n`);
  const fault = join(ownBin, "fault");
  const hold = join(ownBin, "hold");
  const agy = await installAcpDryRunShim(ownBin, {
    INCARNAMIND_DRY_PROMPT_FAULT_FILE: fault,
    INCARNAMIND_DRY_PROMPT_HOLD_FILE: hold,
  });
  const { app, window } = await launchApp(dataDir, {
    extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    const bridge = await core(window);
    const folderId = await bridge.evaluate(async (incarnamind, file) => {
      const folder = await incarnamind.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await incarnamind.addDocuments([file], { groupId: folder.id });
      await incarnamind.setOwnAiProgram("antigravity", true);
      return folder.id;
    }, doc);
    await expectReadyDocuments(window, 1);
    const card = window.getByTestId("check-card");
    const limit = "your Antigravity plan or API key has reached its limit";

    const shown = await writeNote(window, "Harbour notes", [{ text: FERRY }, { text: OFFICE }], {
      folderId,
    });
    await openKestrelNote(window, shown);
    await writeFile(fault, "");
    await checkNote(window);
    await expect(noteCheck(window)).toHaveAttribute("data-state", "failed", { timeout: 60_000 });
    const panel = noteAskBox(window).getByTestId("note-ask-panel");
    await expect(panel.getByText("Check this note against my Documents.").first()).toBeVisible();
    await expect(panel.getByText(limit).first()).toBeVisible();
    await motionSettled(window);
    await expect(card).toBeHidden();
    await pointAndClick(window, noteCheck(window));
    await expect(card).toContainText(limit);
    await expect(card.getByRole("button", { name: "Check again" })).toBeVisible();

    const folded = await writeNote(window, "Tide notes", [{ text: FERRY }, { text: OFFICE }], {
      folderId,
    });
    await openKestrelNote(window, folded);
    await writeFile(hold, "");
    await checkNote(window);
    await expect(panel.getByText("Check this note against my Documents.").first()).toBeVisible({
      timeout: 15_000,
    });
    await fromConversationMenu(window, panel, "note-ask-fold");
    await expect(panel).toBeHidden();
    await rm(hold, { force: true });
    await expect(noteCheck(window)).toHaveAttribute("data-state", "failed", { timeout: 60_000 });
    await expect(card).toContainText(limit);
    await expect(panel).toBeHidden();

    await rm(fault, { force: true });
    await window.keyboard.press("Escape");
    await expect(card).toBeHidden();
    const pill = noteAskBox(window).getByTestId("note-ask-pill");
    await expect(pill).toHaveAttribute("data-state", "failed");
    await pointAndClick(window, pill.getByTestId("note-ask-try-again"));
    await expect
      .poll(
        async () => {
          const [state] = await bridge.evaluate(
            (c, id) => c.checkStates([{ kind: "note", mindId: id }]),
            folded,
          );
          return state ? `${state.kind} ${state.done}/${state.total}` : "none";
        },
        { timeout: 60_000 },
      )
      .toBe("checked 2/2");
    await expect(noteCheck(window)).toHaveAttribute("data-state", "checked");
  } finally {
    await rm(hold, { force: true });
    await app.close();
  }
});

// protects=#4343: a Check pressed while a typed request runs in the Note's conversation says Queued… with Stop until that request ends; Stop takes it out of the queue and the button says Check again; pressed again, it says Checking… once the typed request ends and the Note ends checked; fails_when=the button says Checking… while nothing checks yet, Stop leaves it waiting, or the waiting Check never runs
test("a Check waiting behind a typed request says Queued… until it starts (#4343)", async () => {
  test.setTimeout(240_000);
  const doc = join(sources, "Harbour.md");
  await writeFile(doc, `# Harbour\n\n${FERRY}\n\n${OFFICE}\n`);
  const hold = join(ownBin, "hold");
  const agy = await installAcpDryRunShim(ownBin, { INCARNAMIND_DRY_PROMPT_HOLD_FILE: hold });
  const { app, window } = await launchApp(dataDir, {
    extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    const bridge = await core(window);
    const folderId = await bridge.evaluate(async (incarnamind, file) => {
      const folder = await incarnamind.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await incarnamind.addDocuments([file], { groupId: folder.id });
      await incarnamind.setOwnAiProgram("antigravity", true);
      return folder.id;
    }, doc);
    await expectReadyDocuments(window, 1);
    const mindId = await writeNote(window, "Harbour notes", [{ text: FERRY }, { text: OFFICE }], {
      folderId,
    });
    await openKestrelNote(window, mindId);
    await window.evaluate(() => {
      const seen: string[] = [];
      (globalThis as unknown as { checkWordsSeen: string[] }).checkWordsSeen = seen;
      new MutationObserver(() => {
        const button = document.querySelector(
          '[data-testid="note-check-place"] [data-testid="note-check"]',
        );
        const words = button?.textContent?.trim() ?? "";
        if (words && seen.at(-1) !== words) seen.push(words);
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    });

    await writeFile(hold, "");
    const { box } = await askInNote(window, "Is there a hydrogen fuel berth at the north quay?");
    await expect(box.getByTestId("note-ask-stop")).toBeVisible({ timeout: 15_000 });
    await checkNote(window);
    await expect(noteCheck(window)).toHaveText("Queued…");
    await pointAndClick(window, window.getByTestId("note-check-stop"));
    await expect(noteCheck(window)).toHaveAttribute("data-state", "check");

    await checkNote(window);
    await expect(noteCheck(window)).toHaveText("Queued…");
    await rm(hold, { force: true });
    await expect
      .poll(
        async () => {
          const [state] = await bridge.evaluate(
            (c, id) => c.checkStates([{ kind: "note", mindId: id }]),
            mindId,
          );
          return state ? `${state.kind} ${state.done}/${state.total}` : "none";
        },
        { timeout: 60_000 },
      )
      .toBe("checked 2/2");
    const seen = await window.evaluate(
      () => (globalThis as unknown as { checkWordsSeen: string[] }).checkWordsSeen,
    );
    const lastQueued = seen.lastIndexOf("Queued…");
    expect(seen.slice(lastQueued).some((words) => words.startsWith("Checking"))).toBe(true);
  } finally {
    await rm(hold, { force: true });
    await app.close();
  }
});

// protects=#4343: the Note's conversation follows the User across Notes (ADR-0034), so a Check asked in it from one Note shows that Note's name above its request in another Note's conversation, as a typed request does, in English and Chinese; fails_when=the Check's request has no Note label, or the label names the Note on screen
for (const language of ["en", "zh-CN"] as const) {
  test(`a Check asked from one Note shows that Note above its request in another Note (#4343, ${language})`, async () => {
    test.setTimeout(240_000);
    const doc = join(sources, "Harbour.md");
    await writeFile(doc, `# Harbour\n\n${FERRY}\n\n${OFFICE}\n`);
    const agy = await installAcpDryRunShim(ownBin);
    const { app, window } = await launchApp(dataDir, {
      extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
    });
    const zh = language === "zh-CN";
    const harbour = zh ? "港口笔记" : "Harbour notes";
    const tide = zh ? "潮汐笔记" : "Tide notes";
    const checkWords = zh ? "对照我的文档核对这篇笔记。" : "Check this note against my Documents.";
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1440, 900);
      const bridge = await core(window);
      const folderId = await bridge.evaluate(async (incarnamind, file) => {
        const folder = await incarnamind.createLibraryGroup({
          name: "Kestrel Bay",
          description: "",
        });
        await incarnamind.addDocuments([file], { groupId: folder.id });
        await incarnamind.setOwnAiProgram("antigravity", true);
        return folder.id;
      }, doc);
      await expectReadyDocuments(window, 1);
      const first = await writeNote(window, harbour, [{ text: FERRY }, { text: OFFICE }], {
        folderId,
      });
      await openKestrelNote(window, first);
      await checkNote(window);
      await expect
        .poll(
          async () => {
            const [state] = await bridge.evaluate(
              (c, id) => c.checkStates([{ kind: "note", mindId: id }]),
              first,
            );
            return state ? `${state.kind} ${state.done}/${state.total}` : "none";
          },
          { timeout: 60_000 },
        )
        .toBe("checked 2/2");

      const second = await writeNote(window, tide, [{ text: FERRY }, { text: OFFICE }], {
        folderId,
      });
      await openKestrelNote(window, second);
      const question = zh
        ? "北码头有氢能加注泊位吗？"
        : "Is there a hydrogen fuel berth at the north quay?";
      const { box } = await askInNote(window, question);
      await expect
        .poll(
          async () =>
            (await bridge.evaluate((c, id) => c.noteTurnsForMind(id), second)).at(-1)?.outcome ??
            null,
          { timeout: 60_000 },
        )
        .toBe("landed");
      const panel = box.getByTestId("note-ask-panel");
      const unfold = box.getByTestId("note-ask-handle-toggle");
      await expect(panel.or(unfold).first()).toBeVisible({ timeout: 15_000 });
      if (await unfold.isVisible()) await pointAndClick(window, unfold);
      const questionTurn = panel
        .getByTestId("note-column-turn")
        .filter({ has: window.getByText(question, { exact: true }) });
      await expect(questionTurn.getByTestId("note-column-copy")).toBeVisible({ timeout: 15_000 });
      await expect(panel.getByTestId("note-column-turn-note")).toHaveText([harbour, tide]);
      const checkTurn = panel
        .getByTestId("note-column-turn")
        .filter({ has: window.getByText(checkWords, { exact: true }) });
      const label = checkTurn.getByTestId("note-column-turn-note");
      await expect(label).toHaveText(harbour);
      await label.scrollIntoViewIfNeeded();
      await expect(label).toBeInViewport();
      await motionSettled(window);
      await test.info().attach(`check from another Note (${language})`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
    } finally {
      await app.close();
    }
  });
}

// protects=#4343: with one conversation shared by two Notes (ADR-0034), a Check pressed in one Note while the other Note's request runs there waits behind it, says Queued…, and then checks the Note it was pressed in, the other Note keeping its own marks, in English and Chinese; fails_when=the press fails at once as busy, or the Check runs against the other Note
for (const language of ["en", "zh-CN"] as const) {
  test(`a Check pressed while another Note's request runs in their conversation waits, then checks its own Note (#4343, ${language})`, async () => {
    test.setTimeout(300_000);
    const doc = join(sources, "Harbour.md");
    await writeFile(doc, `# Harbour\n\n${FERRY}\n\n${OFFICE}\n`);
    const hold = join(ownBin, "hold");
    const agy = await installAcpDryRunShim(ownBin, { INCARNAMIND_DRY_PROMPT_HOLD_FILE: hold });
    const { app, window } = await launchApp(dataDir, {
      extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
    });
    const zh = language === "zh-CN";
    const harbour = zh ? "港口笔记" : "Harbour notes";
    const tide = zh ? "潮汐笔记" : "Tide notes";
    const queued = zh ? "排队中…" : "Queued…";
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1440, 900);
      const bridge = await core(window);
      const folderId = await bridge.evaluate(async (incarnamind, file) => {
        const folder = await incarnamind.createLibraryGroup({
          name: "Kestrel Bay",
          description: "",
        });
        await incarnamind.addDocuments([file], { groupId: folder.id });
        await incarnamind.setOwnAiProgram("antigravity", true);
        return folder.id;
      }, doc);
      await expectReadyDocuments(window, 1);
      const stateOf = async (mindId: string) => {
        const [state] = await bridge.evaluate(
          (c, id) => c.checkStates([{ kind: "note", mindId: id }]),
          mindId,
        );
        return state ? `${state.kind} ${state.done}/${state.total}` : "none";
      };
      const turnsOf = (mindId: string) =>
        bridge.evaluate((c, id) => c.noteTurnsForMind(id), mindId);
      const landed = (mindId: string, count: number) =>
        expect
          .poll(
            async () => (await turnsOf(mindId)).filter((each) => each.outcome === "landed").length,
            { timeout: 60_000 },
          )
          .toBe(count);
      const shown = async (name: string) => {
        await motionSettled(window);
        await test.info().attach(`${name} (${language})`, {
          body: await window.screenshot(),
          contentType: "image/png",
        });
      };
      const first = await writeNote(window, harbour, [{ text: FERRY }, { text: OFFICE }], {
        folderId,
      });
      const second = await writeNote(window, tide, [{ text: FERRY }, { text: OFFICE }], {
        folderId,
      });

      // The stand-in asks to run a command on a question; in auto the program goes on by itself.
      await bridge.evaluate((c, id) => c.chooseNoteMode(id, null, "auto"), first);
      await openKestrelNote(window, first);
      await askInNote(window, zh ? "第一班渡轮几点开？" : "When does the first crossing leave?");
      await landed(first, 1);
      await openKestrelNote(window, second);
      await askInNote(window, zh ? "办公室几点开门？" : "When does the office open?");
      await landed(second, 1);
      await checkNote(window);
      await expect.poll(() => stateOf(second), { timeout: 60_000 }).toBe("checked 2/2");

      await writeFile(hold, "");
      const { box } = await askInNote(
        window,
        zh ? "北码头有氢能加注泊位吗？" : "Is there a hydrogen fuel berth at the north quay?",
      );
      await expect(box.getByTestId("note-ask-stop")).toBeVisible({ timeout: 15_000 });
      await openKestrelNote(window, first);
      await checkNote(window);
      await expect(noteCheck(window)).toHaveText(queued);
      await shown("waiting behind the other Note's request");

      await rm(hold, { force: true });
      await expect.poll(() => stateOf(first), { timeout: 60_000 }).toBe("checked 2/2");
      await expect(noteCheck(window)).toHaveAttribute("data-state", "checked");
      expect(await stateOf(second)).toBe("checked 2/2");
      const checksOf = async (mindId: string) =>
        (await turnsOf(mindId)).filter((each) => each.purpose?.kind === "check");
      expect(await checksOf(first)).toEqual([
        expect.objectContaining({ mindTitle: harbour, outcome: "landed" }),
      ]);
      expect(await checksOf(second)).toEqual([
        expect.objectContaining({ mindTitle: tide, outcome: "landed" }),
      ]);
      await shown("checked in its own Note");
    } finally {
      await rm(hold, { force: true });
      await app.close();
    }
  });
}
