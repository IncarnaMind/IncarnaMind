import type { CheckItem } from "../../core/api";
import { decideNoneNotice } from "./askNoneNotice";
import { folderByDocumentMap, isTargetWalled } from "./askScopeReach";
import { useCanvases } from "./canvases";
import { core } from "./core";
import { folderWallOf } from "./folders";
import type { FileCheckOutcome } from "./itemOutcomes";
import { useAppStore } from "./store";

/**
 * Decides why no AI checked a file or a Canvas when asking found none: uses `decideNoneNotice`, as
 * asking does, so a connected AI that can't read the item (walled Folder, not given it, or paused)
 * says why and leads to Settings, and only no AI at all says Connect.
 */
export async function fileNoneOutcome(
  item: Extract<CheckItem, { kind: "file" | "canvas" }>,
): Promise<FileCheckOutcome> {
  const [askable, hosted, agents] = await Promise.all([
    typeof core.listAgentsToAsk === "function" ? core.listAgentsToAsk(null) : Promise.resolve([]),
    typeof core.listNoteAgents === "function" ? core.listNoteAgents(null) : Promise.resolve([]),
    typeof core.getAgents === "function" ? core.getAgents() : Promise.resolve(null),
  ]);
  if (!agents) return { kind: "not-asked", reason: "not-ready" };
  const library = useAppStore.getState().library;
  const groups = library?.groups ?? [];
  const target =
    item.kind === "file"
      ? (() => {
          const folderByDoc = folderByDocumentMap(library?.assignments);
          const walled = isTargetWalled({ documentId: item.documentId }, groups, folderByDoc);
          return walled
            ? { documentId: item.documentId, walled: true }
            : { documentId: item.documentId };
        })()
      : (() => {
          const folderId =
            useCanvases.getState().canvases.find((each) => each.id === item.canvasId)?.folderId ??
            null;
          if (folderId === null) return {};
          const scope = { folderIds: [folderId], tagIds: [], documentIds: [] };
          const walled = folderWallOf(groups, folderId) !== null;
          return walled ? { scope, walled: true } : { scope };
        })();
  const decision = decideNoneNotice(
    {
      pairings: Array.isArray(agents.pairings) ? agents.pairings : [],
      askable: Array.isArray(askable) ? askable : [],
      hosted: Array.isArray(hosted) ? hosted : [],
      enabled: agents.enabled ?? true,
      paused: agents.paused ?? null,
      tickedOnly: Array.isArray(agents.tickedOnly) ? agents.tickedOnly : [],
      consentTakenBack: Array.isArray(agents.consentTakenBack) ? agents.consentTakenBack : [],
      listenerUnavailable: agents.listenerUnavailable === true,
    },
    target,
  );
  return decision.kind === "connect"
    ? { kind: "not-asked", reason: "not-ready" }
    : { kind: "none-notice", decision };
}
