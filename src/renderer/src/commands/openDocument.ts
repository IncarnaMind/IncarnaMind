import { files } from "../core";
import { useAppStore } from "../store";
import type { CommandContext } from "./registry";

export function openDocument(
  ctx: CommandContext,
  command: "document.openExternally" | "document.openLivePage",
  ids: readonly string[],
): void {
  const here = ctx.here?.[command];
  if (here) {
    here();
    return;
  }
  for (const id of ids) {
    files
      .openDocumentExternally(id)
      .catch((error: unknown) => useAppStore.getState().reportError(error));
  }
}
