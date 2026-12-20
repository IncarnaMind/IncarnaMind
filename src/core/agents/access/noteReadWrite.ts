import { liveDocumentOf, withShownName } from "../../../shared/citations";
import { mindName } from "../../../shared/naming";
import type { Effect } from "../../api";
import { isKnownKind } from "../../mindAccess";
import { citationOf } from "../citationAttributes";
import { citeTag } from "../citations";
import { fittedNamedPage, namedNumbersIn, resolveReadBoundary } from "../namedNotePlaces";
import {
  advanceReplyWritingTarget,
  assertNotFirstWaiting,
  isFirstWriteAddOnly,
  parseInsertionPlace,
  placeChanges,
} from "../noteWritePlace";
import { invalidNoteWrite } from "../noteWriteRefusal";
import { resolveBuiltOnTold } from "../noteWriteVersion";
import { namedNote, settledOf } from "../proposals";
import { AgentRefusedError, text, whole } from "../refusals";
import { assertUpdateCitationScope } from "../updateCitationGuard";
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
): Pick<AgentAccess, "readMind" | "startWriting"> & ThisType<AgentAccess> {
  const { call, conversationFiles, deps, grant, internalProposeInputs, ownPending, t } = base;
  const { assertEditableMind, clipLabel, label } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { mint } = citationCoreMod;
  const { fittedPage, keptLine, mindInScope, namedPagingHost, namingOf, versionKey, wrote } =
    notePagingMod;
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
    startWriting(input) {
      const mindId = typeof input?.mindId === "string" ? input.mindId : "";
      const effects: Effect[] = [{ action: "read", scope: { kind: "mind", mindId } }];
      const known = deps.minds().find((mind) => mind.id === mindId);
      const named = known ? mindName(known) : "";
      return call("start_writing", named, effects, async (admitted) => {
        if (!conversationFiles || grant?.kind !== "conversation") {
          throw new AgentRefusedError("invalid", t("agents.problem.runNoPath"));
        }
        if (!admitted.propose) {
          throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
        }
        const mind = mindInScope(admitted, text(input?.mindId, "mindId", 200));
        assertEditableMind(mind.id);
        const rawVersion = input?.version;
        if (rawVersion !== undefined && typeof rawVersion !== "string") {
          throw invalidNoteWrite(t, "reread", "agents.propose.version");
        }
        const version = typeof rawVersion === "string" ? rawVersion.trim() : "";
        if (version.length > 100) {
          throw invalidNoteWrite(t, "reread", "agents.propose.version");
        }
        const inScope = new Set(scopeOf(admitted, undefined));
        const own = wrote(admitted, mind.id);
        const madeFor = grant.front.mindId === mind.id ? { ...grant.front } : null;
        const reviseTarget = madeFor?.reviseProposal ?? null;
        const naming = namingOf(own, mind.id, reviseTarget);
        const asked = parseInsertionPlace(input?.paragraph, t, () =>
          deps.mindBlocks(
            mind.id,
            (blocks) =>
              namedNote(blocks, namedWords(admitted, inScope, []), naming).paragraphs.at(-1)
                ?.name ?? null,
          ),
        );
        assertUpdateCitationScope(grant, mind.id, t);
        const lastLanded = grant.replyWritingLanded?.(mind.id);
        if (
          version === "" &&
          !isFirstWriteAddOnly([asked]) &&
          !lastLanded?.acceptedFromVersions.has("")
        ) {
          throw invalidNoteWrite(t, "reread", "agents.propose.version");
        }
        const key = versionKey(admitted, mind.id);
        const reaches = reachesIn(inScope, deps.liveDocuments());
        const forUser = (ref: { request: string }) => !ownPending.has(ref.request);
        const validated = deps.mindBlocks(mind.id, (blocks) => {
          const note = namedNote(blocks, namedWords(admitted, inScope, []), naming);
          const target = advanceReplyWritingTarget({
            blocks,
            note,
            asked,
            version,
            lastLanded,
            versions: deps.versions,
            key,
            pairingId: admitted.id,
            reaches,
            t,
          });
          const built = resolveBuiltOnTold({
            blocks,
            note,
            version: target.version,
            resolvedAsked: [target.asked],
            versions: deps.versions,
            key,
            pairingId: admitted.id,
            mindId: mind.id,
            reaches,
            t,
          });
          assertNotFirstWaiting(blocks, note, forUser, t);
          placeChanges(built.changes, note, t);
          return { paragraph: target.paragraph, version: target.version };
        });
        const callId = `reply-write-${deps.newId()}`;
        grant.beginReplyWriting?.({
          callId,
          mindId: mind.id,
          paragraph: validated.paragraph,
          version: validated.version,
          inputVersion: version,
          land: async (writtenText, control) => {
            const nextInput: AgentProposeInput = {
              mindId: mind.id,
              ...(validated.version !== "" ? { version: validated.version } : {}),
              changes: [{ paragraph: validated.paragraph, text: writtenText }],
            };
            internalProposeInputs.set(nextInput, control ?? null);
            const proposed = await this.proposeChanges(nextInput, callId);
            const settled = deps.versions.get(key)?.told.at(-1)?.settled ?? "";
            return { version: proposed.version, settled };
          },
        });
        return {
          result: {
            message: `Write the text now as your reply in Markdown; everything you reply from here goes into the Note at ${validated.paragraph}; no opening line and no closing line.`,
          },
          count: null,
          documentIds: [],
          effects,
        };
      });
    },
  };
}
