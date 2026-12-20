import { summarizeNoteRead } from "../../../shared/noteRead";
import type { CallStarting } from "../askedChecks";
import { readStartingRef } from "../readPassageIds";
import type { AccessStage4 } from "./base";
import type { AgentAccess } from "./interface";
import type { AdmittedPairing } from "./noteTypes";
import { reachedFolders } from "./reach";
import type { AgentReadInput, AgentReadNamed, AgentReadNamedRef } from "./readTypes";
import type { createAccessScope } from "./scope";

export function createAccessReadNamed(
  base: AccessStage4,
  scopeMod: ReturnType<typeof createAccessScope>,
) {
  const { deps, pairingId, planNamed, t } = base;
  const { findPassageInScope, scopeOf, unreadOf } = scopeMod;
  const resolveReadNamed = (
    pairing: AdmittedPairing,
    { documentId, documentIds, passageId, passageIds, folderId }: AgentReadNamedRef,
    readPassageFallback = true,
  ): AgentReadNamed | null => {
    const reach = new Set(scopeOf(pairing, undefined));
    if (passageId !== undefined) {
      const found = findPassageInScope(pairing, reach, passageId);
      return found ? { items: [{ id: found.documentId, name: found.documentName }] } : null;
    }
    if (passageIds !== undefined) {
      const found = passageIds.flatMap((id) => findPassageInScope(pairing, reach, id) ?? []);
      const named = new Map(found.map((each) => [each.documentId, each.documentName]));
      const items = [...named].map(([id, name]) => ({ id, name }));
      return items.length > 0 ? { items } : null;
    }
    if (documentId !== undefined) {
      if (!reach.has(documentId)) return null;
      const name =
        deps.documentsNamed([documentId])[0]?.name ??
        (readPassageFallback
          ? deps.passagesBetween(documentId, 0, 0)[0]?.documentName
          : undefined) ??
        "";
      return { items: [{ id: documentId, name }] };
    }
    if (documentIds !== undefined) {
      const seen = new Set<string>();
      const reached: string[] = [];
      for (const id of documentIds) {
        if (seen.has(id) || !reach.has(id)) continue;
        seen.add(id);
        reached.push(id);
      }
      if (reached.length === 0) return null;
      const firstTwo = reached.slice(0, 2);
      const byId = new Map(deps.documentsNamed(firstTwo).map((each) => [each.id, each.name]));
      const items = reached.map((id, at) => ({
        id,
        name:
          at < 2
            ? (byId.get(id) ??
              (readPassageFallback ? deps.passagesBetween(id, 0, 0)[0]?.documentName : undefined) ??
              "")
            : "",
      }));
      return { items };
    }
    if (folderId !== undefined) {
      if (!reachedFolders(deps, pairing).has(folderId)) return null;
      const folderName = (
        deps.folders().find((folder) => folder.id === folderId)?.name ?? ""
      ).trim();
      const held = new Set(deps.noteTranscripts().map((each) => each.documentId));
      const inFolder = deps.documentsIn([folderId]).filter((id) => reach.has(id) && !held.has(id));
      const unreadIds = new Set(unreadOf(inFolder).map((each) => each.id));
      const readable = inFolder.filter((id) => !unreadIds.has(id));
      if (readable.length === 0 && folderName === "") return null;
      if (folderName !== "" && readable.length > 2) {
        const firstTwo = readable.slice(0, 2);
        const byId = new Map(deps.documentsNamed(firstTwo).map((each) => [each.id, each.name]));
        return {
          items: readable.map((id, at) => ({ id, name: at < 2 ? (byId.get(id) ?? "") : "" })),
          folder: { id: folderId, name: folderName },
        };
      }
      const ordered = deps
        .documentsNamed(readable)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return {
        items: ordered.map((each) => ({ id: each.id, name: each.name })),
        folder: { id: folderId, name: folderName },
      };
    }
    return null;
  };
  const readStarting = (
    pairing: AdmittedPairing,
    input: AgentReadInput | undefined,
  ): CallStarting => {
    if (!input) return {};
    const ref = readStartingRef(input, (plan) => {
      const kept = planNamed(plan);
      if (!kept) return null;
      return "folderId" in kept.asked
        ? { folderId: kept.asked.folderId }
        : { documentIds: kept.asked.documentIds };
    });
    if (!ref) return {};
    const found = resolveReadNamed(pairing, ref, false);
    if (!found) return {};
    const named = summarizeNoteRead(found.items, found.folder, t);
    return {
      summary: named.summary,
      ...(named.readBatch && { readBatch: named.readBatch }),
      ...(named.documentIds.length > 0 && { documentIds: named.documentIds }),
    };
  };
  const methods: Pick<AgentAccess, "readNamed"> & ThisType<AgentAccess> = {
    readNamed(ref) {
      return resolveReadNamed(deps.reachOf(pairingId), ref);
    },
  };
  return { resolveReadNamed, readStarting, ...methods };
}
