import { liveDocumentOf, withShownName } from "../../../shared/citations";
import { mindName } from "../../../shared/naming";
import type { Effect } from "../../api";
import { isKnownKind } from "../../mindAccess";
import { citationOf } from "../citationAttributes";
import { citeTag } from "../citations";
import { fittedNamedPage, namedNumbersIn, resolveReadBoundary } from "../namedNotePlaces";
import { namedNote, settledOf } from "../proposals";
import { AgentRefusedError, text, whole } from "../refusals";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCheckTargets } from "./checkTargets";
import type { createCitationCore } from "./citationCore";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { createNoteTold } from "./noteTold";
import type { AgentProposeInput } from "./noteTypes";
import type { createAccessScope } from "./scope";

export function createNoteReadWrite(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  notePagingMod: ReturnType<typeof createNotePaging>,
  noteToldMod: ReturnType<typeof createNoteTold>,
  checkTargetsMod: ReturnType<typeof createCheckTargets>,
): Pick<AgentAccess, "readMind" | "landReplyWriting"> & ThisType<AgentAccess> {
  const { call, conversationFiles, deps, internalProposeInputs, t } = base;
  const { clipLabel, label } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { mint } = citationCoreMod;
  const { fittedPage, keptLine, namedPagingHost, namingOf, versionKey, wrote } = notePagingMod;
  const { namedWords, reachesIn, told } = noteToldMod;
  const { checkTargetInScope, libraryVersionOf } = checkTargetsMod;
  return {
    readMind(input) {
      const mindId = typeof input?.mindId === "string" ? input.mindId : "";
      const effects: Effect[] = [{ action: "read", scope: { kind: "mind", mindId } }];
      const known = deps.minds().find((mind) => mind.id === mindId);
      return call("read_mind", known ? mindName(known) : "", effects, (pairing) => {
        const id = text(input?.mindId, "mindId", 200);
        const offset = whole(input?.offset, "offset", 0, Number.MAX_SAFE_INTEGER, 0);
        if (input?.named !== undefined && typeof input.named !== "boolean") {
          throw new AgentRefusedError("invalid", t("agents.mind.namedChoice"));
        }
        const hasRange = input?.from !== undefined || input?.to !== undefined;
        if (hasRange && input?.named !== true) {
          throw new AgentRefusedError("invalid", t("agents.mind.rangeNeedsNamed"));
        }
        if (input?.from !== undefined && input?.offset !== undefined && offset > 0) {
          throw new AgentRefusedError("invalid", t("agents.mind.fromOrOffset"));
        }
        const mind = checkTargetInScope(pairing, id);
        const inScope = new Set(scopeOf(pairing, undefined));
        const live = deps.liveDocuments();
        const cited: string[] = [];
        const own = wrote(pairing, mind.id);
        // Read in a later chat, its words alone don't say that none of them is checked (#3432).
        const left =
          offset === 0 && input?.from === undefined && own && isKnownKind(mind.kind)
            ? deps.checkTask(mind.id, inScope, false, libraryVersionOf(pairing, mind.id))
            : null;
        const unchecked = left?.ok ? left.value.sentences.length : 0;
        const next =
          unchecked === 0
            ? null
            : t(unchecked === 1 ? "agents.read.unchecked.one" : "agents.read.unchecked", {
                count: unchecked,
              });
        if (input?.named === true) {
          const naming = namingOf(own, mind.id);
          const { note, settled } = deps.mindBlocks(mind.id, (blocks) => ({
            note: namedNote(blocks, namedWords(pairing, inScope, cited, live), naming),
            settled: settledOf(blocks, pairing.id, reachesIn(inScope, live)),
          }));
          const from = resolveReadBoundary(note, input.from, "from", t);
          const to = resolveReadBoundary(note, input.to, "to", t);
          const folder = deps.folders().find((each) => each.id === mind.folderId);
          const result = {
            ...fittedNamedPage(
              namedPagingHost,
              {
                mindId: mind.id,
                title: clipLabel(mind.title || mind.autoTitle || t("mind.untitled")),
                folder: clipLabel(folder?.name ?? ""),
                version: note.version,
                next,
              },
              note,
              {
                offset,
                hasOffset: input?.offset !== undefined,
                from,
                to,
              },
            ),
            ...keptLine(mind.id),
          };
          const wholeRead =
            from === undefined && to === undefined && offset === 0 && result.nextOffset === null;
          told(versionKey(pairing, mind.id), note, settled, {
            act: "read",
            readNumbers: wholeRead ? null : namedNumbersIn(result.markdown),
          });
          return {
            result,
            count: 1,
            documentIds: cited,
          };
        }
        const markdown = deps.mindMarkdown(mind.id, (attributes) => {
          const citation = withShownName(citationOf(attributes), live);
          // A Document deleted and added again is its Citations' source, as Export › Word names it.
          const documentId = liveDocumentOf(citation, live)?.id ?? citation.documentId;
          if (!inScope.has(documentId)) {
            return { source: t("agents.mind.outsideCitation"), unverified: false };
          }
          const where = label(
            citation.location,
            citation.pageFrom,
            citation.pageTo,
            documentId,
            citation.quote,
          );
          const source = where ? `${citation.documentName}, ${where}` : citation.documentName;
          cited.push(documentId);
          if (citation.check !== "found") return { source, unverified: true };
          // Made before Citations kept their Passage, or of a Document deleted since, whose Passage
          // went with it: checked, but nothing to mint from.
          if (citation.passageId === "" || documentId !== citation.documentId)
            return { source, unverified: false };
          return {
            ...(!conversationFiles && {
              agentCite: citeTag(mint(pairing, citation).token),
            }),
            source,
            unverified: false,
          };
        });
        const kept = keptLine(mind.id);
        return {
          result: fittedPage(mind, markdown, offset, (part) => ({ ...part, next, ...kept })),
          count: 1,
          documentIds: cited,
        };
      });
    },
    async landReplyWriting(mindId, paragraph, writtenText, callId, control) {
      const nextInput: AgentProposeInput = {
        mindId,
        changes: [{ paragraph, text: writtenText }],
      };
      internalProposeInputs.set(nextInput, control ?? null);
      const proposed = await this.proposeChanges(nextInput, callId);
      return { version: proposed.version };
    },
  };
}
