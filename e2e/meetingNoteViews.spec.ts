import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  noteCheck,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommand,
  setWindowSize,
  slideSelect,
  stopMeeting,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("a meeting's ⌘K views retain its editor under the Transcript sheet, also after an AI edit; note-ask Escape folds the sheet before focusing the notes", async () => {
  const { app, window } = await launchWithOwnAi(dataDir);
  await setWindowSize(app, window, 900, 660);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await recordMeeting(window);
  const editor = window.getByTestId("mind-editor");
  const paragraph = editor.locator(":scope > p");
  const original = "The tides here are very strong and really regular.";
  await pointAndClick(window, editor);
  await focusSettled(window, editor);
  await window.keyboard.type(original);
  await expect(paragraph).toHaveText([original]);

  const core = await coreOf(window);
  await expect
    .poll(
      async () => (await core.evaluate((bridge) => bridge.listMeetings()))[0]?.transcript?.lines,
      { timeout: 30_000 },
    )
    .toBeGreaterThanOrEqual(2);
  await stopMeeting(window);
  await expect
    .poll(
      async () => {
        const [meeting] = await core.evaluate((bridge) => bridge.listMeetings());
        return { transcript: meeting?.transcript?.state, fill: meeting?.fill?.state };
      },
      { timeout: 30_000 },
    )
    .toEqual({ transcript: "saved", fill: "own-ai" });

  const tab = window.getByTestId("mind-tab");
  await expect(tab).toHaveCount(1);
  const tabId = await tab.getAttribute("data-tab-id");
  const panelId = await tab.getAttribute("aria-controls");
  const mindId = await tab.getAttribute("data-mind-id");
  if (!tabId || !panelId || !mindId) throw new Error("Expected the Meeting's Note tab and panel.");
  const panel = window.locator(`[id="${panelId}"]`);
  const transcript = panel.getByTestId("meeting-sheet");
  const raise = panel.getByTestId("meeting-foot-transcript");
  const caretPrefix = "The tides here are very strong";
  await slideSelect(window, paragraph, "strong");
  await window.keyboard.press("ArrowRight");
  await expect
    .poll(() =>
      editor.evaluate((element) => {
        const { doc, selection } = (element as unknown as { editor: Editor }).editor.state;
        return {
          before: doc.textBetween(0, selection.from),
          collapsed: selection.empty,
          after: doc.textBetween(selection.to, doc.content.size),
        };
      }),
    )
    .toEqual({ before: caretPrefix, collapsed: true, after: " and really regular." });

  const retained = await editor.evaluateHandle((element, id) => {
    const heldEditor = (element as unknown as { editor: Editor }).editor;
    type Observation = {
      phase: string;
      kind: "focus" | "input";
      data: string | null;
      visible: boolean;
      transcriptVisible: boolean;
      focused: boolean;
      selection: { from: number; to: number };
    };
    const state = { phase: "", events: [] as Observation[] };
    const observe = (kind: Observation["kind"], data: string | null) => {
      if (!state.phase) return;
      const shownTranscript = document
        .getElementById(id)
        ?.querySelector('[data-testid="meeting-sheet"]');
      state.events.push({
        phase: state.phase,
        kind,
        data,
        visible: element.checkVisibility(),
        transcriptVisible: shownTranscript?.checkVisibility() ?? false,
        focused: document.activeElement === element,
        selection: { from: heldEditor.state.selection.from, to: heldEditor.state.selection.to },
      });
    };
    const onFocus = () => observe("focus", null);
    const onInput = (event: Event) => {
      if (event instanceof InputEvent) observe("input", event.data);
    };
    element.addEventListener("focus", onFocus, true);
    element.addEventListener("beforeinput", onInput, true);
    return {
      element,
      editor: heldEditor,
      state,
      dispose() {
        element.removeEventListener("focus", onFocus, true);
        element.removeEventListener("beforeinput", onInput, true);
      },
    };
  }, panelId);
  const noteState = () =>
    retained.evaluate(({ element, editor: held }) => ({
      connected: element.isConnected,
      sameEditor: (element as unknown as { editor: Editor }).editor === held,
      document: held.state.doc.toJSON(),
      selection: { from: held.state.selection.from, to: held.state.selection.to },
    }));
  const expectSameTab = async () => {
    await expect(tab).toHaveAttribute("data-tab-id", tabId);
    await expect(tab).toHaveAttribute("data-mind-id", mindId);
    await expect(tab).toHaveAttribute("aria-controls", panelId);
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(window.getByTestId("document-tab")).toHaveCount(0);
  };

  try {
    const before = await noteState();
    expect(before.connected && before.sameEditor).toBe(true);
    expect(before.selection.from).toBe(before.selection.to);
    await test.info().attach("retained-note-before", {
      body: JSON.stringify(before, null, 2),
      contentType: "application/json",
    });
    // The Transcript rises as a sheet over the Note, which stays as it was under it.
    await runCommand(window, "meeting.showTranscript", "Show the Transcript");
    await expect(transcript.getByTestId("transcript-line").first()).toBeVisible();
    await expect(editor).toBeVisible();
    await expect(raise).toHaveAttribute("aria-expanded", "true");
    expect(await noteState()).toEqual(before);
    await expectSameTab();

    await runCommand(window, "meeting.showNotes", "Show notes");
    await expect(editor).toBeVisible();
    await expect(transcript).toHaveCount(0);
    await expect(raise).toHaveAttribute("aria-expanded", "false");
    expect(await noteState()).toEqual(before);
    await expectSameTab();

    await runCommand(window, "meeting.showTranscript", "Show the Transcript");
    await expect(transcript).toBeVisible();
    await window.keyboard.press("ControlOrMeta+j");
    const noteAsk = window.getByTestId("note-ask-input");
    await expect(noteAsk).toBeFocused();
    const draft = "Keep this question for later";
    await window.keyboard.type(draft);
    expect(await noteState()).toEqual(before);
    await retained.evaluate(({ state }) => {
      state.phase = "noteAsk";
    });
    await window.keyboard.press("Escape");
    await expect(transcript).toHaveCount(0);
    await expect(raise).toBeFocused();
    await editor.focus();
    await window.keyboard.type("x");

    await expect(paragraph).toHaveText([original.replace("strong", "strongx")]);
    await expect(editor).toBeFocused();
    await expect(transcript).toHaveCount(0);
    await expect(noteAsk).toHaveValue(draft);
    const noteAskEvents = await retained.evaluate(({ state }) => state.events);
    expect(noteAskEvents).toEqual([
      {
        phase: "noteAsk",
        kind: "focus",
        data: null,
        visible: true,
        transcriptVisible: false,
        focused: true,
        selection: before.selection,
      },
      {
        phase: "noteAsk",
        kind: "input",
        data: "x",
        visible: true,
        transcriptVisible: false,
        focused: true,
        selection: before.selection,
      },
    ]);
    const afterTyping = await noteState();
    expect(afterTyping.selection).toEqual({
      from: before.selection.from + 1,
      to: before.selection.to + 1,
    });
    await expectSameTab();
    await retained.evaluate(({ state }) => {
      state.phase = "";
    });
    await window.keyboard.press("ControlOrMeta+z");
    await expect(paragraph).toHaveText([original]);
    const undone = await noteState();
    expect(undone.document).toEqual(before.document);
    expect(undone.connected && undone.sameEditor).toBe(true);
    await expectSameTab();

    // Own-AI Write notes edits the Note and runs its automatic Check (the typed tides line needs a look);
    // once settled, the same editor instance and its doc stay unchanged under the Transcript sheet.
    await pointAndClick(window, window.getByTestId("meeting-write-notes"));
    await expect(window.getByTestId("note-ask-undo")).toBeVisible({ timeout: 45_000 });
    await expect(noteCheck(window)).toHaveAttribute("data-state", "look", { timeout: 45_000 });
    const afterEdit = await noteState();
    expect(afterEdit.connected && afterEdit.sameEditor).toBe(true);
    await runCommand(window, "meeting.showTranscript", "Show the Transcript");
    await expect(transcript).toBeVisible();
    await expect(editor).toBeVisible();
    expect(await noteState()).toEqual(afterEdit);
    await expectSameTab();
  } finally {
    await test.info().attach("native-focus-events", {
      body: JSON.stringify(await retained.evaluate(({ state }) => state.events), null, 2),
      contentType: "application/json",
    });
    await retained.evaluate((held) => held.dispose());
    await retained.dispose();
  }
});
