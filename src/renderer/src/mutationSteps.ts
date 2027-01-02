import {
  type MutationControl,
  type OverlayScope,
  reapplyPendingOverlays,
  withOverlay,
} from "./mutate";
import { type Undoable, useUndo } from "./undo";

/** A change sent with `mutate`, both ways: what the window shows and what the core is told. */
interface ChangeWays {
  said: Undoable["said"];
  name: Undoable["name"];
  showBefore(): void;
  showAfter(): void;
  sendBefore(): Promise<unknown>;
  sendAfter(): Promise<unknown>;
  /** Throws `UndoRefused` before anything shows, when a fix would let it. */
  beforeUndo?(): void;
  beforeRedo?(): void;
  overlayScopes?: readonly OverlayScope[];
}

/**
 * The step that takes a change back and makes it again. Each shows at once and is put back when the
 * core refuses it; an Undo pressed while the change waits is sent once the core has the change, and
 * the step leaves the stack when the core refused that.
 */
export function changeStep(control: MutationControl, ways: ChangeWays): Undoable {
  const { said, name, showBefore, showAfter, sendBefore, sendAfter, overlayScopes } = ways;
  const step: Undoable = {
    said,
    name,
    undo: async () => {
      ways.beforeUndo?.();
      control.undone = true;
      control.stopOverlay();
      showBefore();
      await withOverlay(
        showBefore,
        async () => {
          if (!(await control.settled)) {
            useUndo.getState().withdraw(step);
            return;
          }
          try {
            await sendBefore();
          } catch (error) {
            showAfter();
            throw error;
          }
        },
        overlayScopes,
      );
      reapplyPendingOverlays(overlayScopes);
    },
    redo: async () => {
      ways.beforeRedo?.();
      showAfter();
      try {
        await withOverlay(showAfter, sendAfter, overlayScopes);
      } catch (error) {
        showBefore();
        reapplyPendingOverlays(overlayScopes);
        throw error;
      }
    },
  };
  control.onRefused = () => useUndo.getState().withdraw(step);
  return step;
}
