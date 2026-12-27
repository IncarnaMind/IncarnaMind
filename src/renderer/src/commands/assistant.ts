import { KEYS_FROM_CANVASES } from "../../../shared/commands";
import { agentsToAsk, askOnPill } from "../askYourAi";
import { selectionForEdit } from "../editor/editSelection";
import { requestEditField } from "../editor/selectionCommands";
import { requestEdit } from "../editWithAi";
import {
  assistantTabOf,
  currentTabOf,
  documentsOnScreenOf,
  groupsMerged,
  sameTabItem,
} from "../layoutSlice";
import { focusNoteAsk, noteAskShownNow } from "../ownAiInNote";
import { askablePendingNow, noteConnectOf, ownAiPillNow, readAskedOnNow } from "../ownAiPanel";
import { useAppStore } from "../store";
import { noteHandle, viewerHandleInUse } from "./handles";
import type { Command } from "./registry";

const store = () => useAppStore.getState();

/** ⌘J asks the User's own AI (`ownAiAsk`), waits if its list is still loading, or leads to connecting one. */
function askOrConnect(): void {
  cancelWaitingAsk?.();
  (ownAiAsk() ?? pendingAsk() ?? noAiConnect())?.();
}

let cancelWaitingAsk: (() => void) | null = null;

function pendingAsk(): (() => void) | null {
  if (!askablePendingNow()) return null;
  return () => {
    const { layout, settingsOpen } = store();
    const tab = currentTabOf(layout);
    const askedTab = assistantTabOf(layout, groupsMerged());
    const documents = documentsOnScreenOf(layout, groupsMerged()).join("\0");
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      unsubscribe();
      if (cancelWaitingAsk === cancel) cancelWaitingAsk = null;
    };
    const stillHere = () => {
      const state = store();
      const current = currentTabOf(state.layout);
      const asked = assistantTabOf(state.layout, groupsMerged());
      return (
        state.settingsOpen === settingsOpen &&
        state.layout?.focusedGroupId === layout?.focusedGroupId &&
        current?.id === tab?.id &&
        sameTabItem(current?.item ?? null, tab?.item ?? null) &&
        asked?.id === askedTab?.id &&
        sameTabItem(asked?.item ?? null, askedTab?.item ?? null) &&
        documentsOnScreenOf(state.layout, groupsMerged()).join("\0") === documents
      );
    };
    const unsubscribe = useAppStore.subscribe(() => {
      if (!stillHere()) cancel();
    });
    cancelWaitingAsk = cancel;
    void readAskedOnNow()
      .then(() => {
        if (cancelled || !stillHere()) return;
        cancel();
        (ownAiAsk() ?? noAiConnect())?.();
      })
      .finally(cancel);
  };
}

const focusVisible = (selector: string, ring = false): (() => void) | null => {
  const el = typeof document !== "undefined" ? document.querySelector<HTMLElement>(selector) : null;
  if (!el || el.offsetParent === null) return null;
  return () => {
    el.scrollIntoView({ block: "nearest" });
    el.focus(ring ? RING : undefined);
  };
};

/**
 * ⌘J with no AI app connected (#3819): leads to the "Connect your AI" line shown at the example
 * Note's foot or on Home.
 */
function noAiConnect(): (() => void) | null {
  if (agentsToAsk(null).length > 0) return null;
  const note = noteHandle.current;
  const noteTarget = note && !note.editor.isDestroyed ? noteConnectOf(note.mindId) : null;
  if (noteTarget) {
    return () => {
      noteTarget.scrollIntoView({ block: "nearest" });
      noteTarget.focus(RING);
    };
  }
  return (
    focusVisible('[data-testid="home-ask-connect"], [data-testid="home-foot-connect"]', true) ??
    (() => store().openSettings("ai"))
  );
}

/**
 * ⌘J asks the User's own AI (#3373, #3612): words selected in a
 * Document are asked about, a Note's own input takes the caret with the words selected there as
 * its quote, words in a Note with no input go to their AI, and otherwise it asks as the pill
 * does. With no AI of theirs that reads the Note, it goes to the one thing at the Note's foot
 * that fixes that (#3764). Null when there is nothing to hand over.
 */
function ownAiAsk(): (() => void) | null {
  const viewer = viewerHandleInUse("selection", useAppStore.getState().layout);
  if (viewer?.ask) return viewer.ask;
  const note = noteHandle.current;
  // A Note with its own input asks there, the words selected as its context (#3627).
  if (note && !note.editor.isDestroyed && noteAskShownNow(note.mindId)) {
    return () => focusNoteAsk(note.mindId);
  }
  const homeInput = focusVisible('[data-testid="home-ask-input"]');
  if (homeInput) return homeInput;
  const connect = note && !note.editor.isDestroyed ? noteConnectOf(note.mindId) : null;
  // ⌘J comes through the app's menu, which the page doesn't count as a key press: without the
  // option, the button takes the focus with no ring.
  if (connect) return () => connect.focus(RING);
  if (note && !note.editor.isDestroyed && selectionForEdit(note.editor.state)) {
    return () => {
      if (!requestEditField(note.editor)) {
        void requestEdit(note.editor, note.mindId, note.doc, "instruction");
      }
    };
  }
  const pill = ownAiPillNow();
  const [agent] = pill?.agents ?? [];
  return pill && agent ? () => void askOnPill(agent, pill) : null;
}

/** Chromium's option, not yet in the DOM types. */
const RING: FocusOptions & { focusVisible: boolean } = { focusVisible: true };

export const assistantCommands: readonly Command[] = [
  {
    // ⌘J, as in Cursor: asking, wherever the User is.
    id: "composer.focus",
    label: "command.composer.focus",
    shortcut: { keys: KEYS_FROM_CANVASES["composer.focus"] },
    group: "main",
    top: 10,
    reversible: true,
    when: () => ownAiAsk() !== null || askablePendingNow() || noAiConnect() !== null,
    run: askOrConnect,
  },
];
