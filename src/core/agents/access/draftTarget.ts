import { waitingChanges } from "../../../shared/proposals";
import { CONTENT_SCHEMA_VERSION, type Mind } from "../../api";
import { contentVersionOf } from "../../mindContent";
import { createDraftAnchorResolver } from "../draftAnchor";
import { inspectNoteVersion } from "../noteWriteVersion";
import { isEmptyNoteForFirstWrite, type NamedChange, namedNote } from "../proposals";
import { AgentRefusedError } from "../refusals";
import type { AccessStage4 } from "./base";
import { askedChangeApplies } from "./changeParse";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { createNoteTold } from "./noteTold";
import type { AdmittedPairing } from "./noteTypes";
import type { createAccessScope } from "./scope";

export function createDraftTarget(
  base: AccessStage4,
  scopeMod: ReturnType<typeof createAccessScope>,
  notePagingMod: ReturnType<typeof createNotePaging>,
  noteToldMod: ReturnType<typeof createNoteTold>,
): Pick<AgentAccess, "draftTarget"> & ThisType<AgentAccess> {
  const { deps, ownPending, pairingId } = base;
  const { scopeOf } = scopeMod;
  const { mindInScope, namingOf, versionKey, wrote } = notePagingMod;
  const { namedWords, reachesIn } = noteToldMod;
  return {
    draftTarget(mindId, front, version, versionlessInsert = false) {
      let pairing: AdmittedPairing;
      let mind: Mind;
      try {
        pairing = deps.admit(pairingId);
        if (!pairing.propose) return null;
        mind = mindInScope(pairing, mindId);
      } catch (error) {
        if (error instanceof AgentRefusedError) return null;
        throw error;
      }
      const own = wrote(pairing, mind.id);
      const reviseTarget = front.mindId === mind.id ? (front.reviseProposal ?? null) : null;
      const frontForNote = !own && front.mindId === mind.id ? front : null;
      const inScope = new Set(scopeOf(pairing, undefined));
      const reaches = reachesIn(inScope, deps.liveDocuments());
      const key = versionKey(pairing, mind.id);
      const cleanVersion = typeof version === "string" ? version.trim() : "";
      const inspected = deps.mindBlocks(mind.id, (blocks) => {
        if (blocks.doc && contentVersionOf(blocks.doc) > CONTENT_SCHEMA_VERSION) return null;
        const forUser = (ref: { request: string }) => !ownPending.has(ref.request);
        const note = namedNote(
          blocks,
          namedWords(pairing, inScope, [], deps.liveDocuments(), mind.id),
          namingOf(own, mind.id, reviseTarget, front),
        );
        if (note.paragraphs.length === 0 && waitingChanges(blocks, forUser) > 0) return null;
        const versionState = inspectNoteVersion({
          blocks,
          note,
          version: cleanVersion,
          versions: deps.versions,
          key,
          pairingId: pairing.id,
          mindId: mind.id,
          ...(front.conversationId !== undefined && { conversationId: front.conversationId }),
          reaches,
        });
        if (!versionState.ok) return null;
        return { note, emptyNote: isEmptyNoteForFirstWrite(blocks), versionState };
      });
      if (!inspected) return null;
      const { note, emptyNote, versionState } = inspected;
      const indexByBlockId = new Map<string, number>();
      for (let i = 0; i < note.paragraphs.length; i += 1) {
        const p = note.paragraphs[i];
        if (p) indexByBlockId.set(p.blockId, i);
      }
      return {
        emptyNote,
        hasSelection: front.selection !== null,
        modeFor(parts) {
          if (reviseTarget !== null) return "waiting";
          if (
            parts.some(
              (part) =>
                part.anchor.kind === "replace" &&
                note.paragraphs[indexByBlockId.get(part.anchor.blockId) ?? -1]?.held === "waiting",
            )
          ) {
            return "waiting";
          }
          if (own) return "apply";
          if (frontForNote === null) return "waiting";
          if (frontForNote.selection === null) return "apply";
          const placed: NamedChange[] = [];
          for (const part of parts) {
            if (part.anchor.kind === "replace") {
              const at = indexByBlockId.get(part.anchor.blockId);
              if (at === undefined) return "waiting";
              placed.push(
                part.remove ? { kind: "remove", at } : { kind: "rewrite", at, text: part.text },
              );
            } else {
              const after =
                part.anchor.kind === "top"
                  ? null
                  : part.anchor.kind === "after"
                    ? (indexByBlockId.get(part.anchor.blockId) ?? null)
                    : note.paragraphs.length > 0
                      ? note.paragraphs.length - 1
                      : null;
              placed.push({ kind: "add", after, text: part.text });
            }
          }
          return askedChangeApplies(frontForNote, placed, note) ? "apply" : "waiting";
        },
        resolveAnchor: createDraftAnchorResolver(versionState, emptyNote, versionlessInsert),
      };
    },
  };
}
