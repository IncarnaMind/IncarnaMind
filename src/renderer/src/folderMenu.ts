/**
 * Opens a Folder's ⋯ menu, where its wall's switch is (#1934): All comes to the front showing
 * that Folder, and the menu on its line opens, as a click on ⋯ opens it (#4169).
 */
import { useAppStore } from "./store";

/** How many frames (and ms) All has to draw the Folder's line after opening asynchronously over IPC. */
const MAX_FRAMES = 120;
const DEADLINE_MS = 2_000;

export function openFolderMenu(folderId: string): void {
  useAppStore.getState().openLibrary(folderId);
  const key = CSS.escape(`folder:${folderId}`);
  const deadline = performance.now() + DEADLINE_MS;
  const tryOpen = (left: number) => {
    const button = document.querySelector<HTMLButtonElement>(
      `[data-testid="all-folder-line"] [data-object-menu="${key}"]`,
    );
    if (button) {
      button.scrollIntoView({ block: "nearest" });
      button.click();
      return;
    }
    if (left > 0 && performance.now() < deadline) {
      requestAnimationFrame(() => tryOpen(left - 1));
    } else {
      console.warn(`The Folder ${folderId} isn't in All, so its menu couldn't open.`);
    }
  };
  tryOpen(MAX_FRAMES);
}
