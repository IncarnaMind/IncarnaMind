/** Keeps the version of a file that is being checked decoded while the User edits the file (#4972). */
import type { CoreEventListener } from "../../api";
import type { CheckItemsOptions } from "./checkItemsOptions";
import type { FileChecks } from "./fileChecks";

type OwnCheckEvent = "agents.ownCheckStarted" | "agents.ownCheck";

/** `checkTarget`, holding its check while it runs, as each check the User's own AI makes is held. */
export function holdWhileChecked(
  fileChecks: Pick<FileChecks, "hold">,
  on: <E extends OwnCheckEvent>(event: E, listener: CoreEventListener<E>) => unknown,
  checkTarget: CheckItemsOptions["checkTarget"],
): CheckItemsOptions["checkTarget"] {
  const checking = new Map<string, () => void>();
  on("agents.ownCheckStarted", ({ mindId }) => {
    if (!checking.has(mindId)) checking.set(mindId, fileChecks.hold(mindId));
  });
  on("agents.ownCheck", ({ mindId }) => {
    checking.get(mindId)?.();
    checking.delete(mindId);
  });
  return async (request, signal, keep) => {
    const release = fileChecks.hold(request.mindId);
    try {
      return await checkTarget(request, signal, keep);
    } finally {
      release();
    }
  };
}
