import type * as Y from "yjs";
import { liveDocumentOf, withShownName } from "../../../shared/citations";
import { mindName } from "../../../shared/naming";
import type { Effect } from "../../api";
import { isKnownKind } from "../../mindAccess";
import { citationOf } from "../citationAttributes";
import { citeTag } from "../citations";
import { fittedNamedPage, namedNumbersIn, resolveReadBoundary } from "../namedNotePlaces";
import { createPreloadNoteState } from "../preloadNoteState";
import { namedNote, settledOf } from "../proposals";
import { AgentRefusedError, text, whole } from "../refusals";
import { recordToolDisclosure } from "../toolDisclosure";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCheckTargets } from "./checkTargets";
import type { createCitationCore } from "./citationCore";
import { SUMMARY_CHARS } from "./constants";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { createNoteTold } from "./noteTold";
import type { AdmittedPairing, AgentProposeInput } from "./noteTypes";
import type { createAccessScope } from "./scope";
import { clip } from "./text";

export function createNoteReadWrite(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  notePagingMod: ReturnType<typeof createNotePaging>,
  noteToldMod: ReturnType<typeof createNoteTold>,
  checkTargetsMod: ReturnType<typeof createCheckTargets>,
): Pick<AgentAccess, "readMind" | "landReplyWriting" | "preloadNoteText" | "deliverPreloadedNote"> &
  ThisType<AgentAccess> {
  const {
    call,
    conversationFiles,
    deps,
    grant,
    internalProposeInputs,
    markSessionUnknown,
    noteSessionRead,
    pairingId,
    t,
  } = base;
  const { clipLabel, label } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { mint } = citationCoreMod;
  const { fittedPage, keptLine, namedPagingHost, namingOf, versionKey, wrote } = notePagingMod;
  const { namedWords, reachesIn, told } = noteToldMod;
  const { checkTargetInScope, libraryVersionOf } = checkTargetsMod;

  const renderNamedNote = (pairing: AdmittedPairing, mindId: string) => {
    const mind = checkTargetInScope(pairing, mindId);
    const inScope = new Set(scopeOf(pairing, undefined));
    const live = deps.liveDocuments();
    const cited: string[] = [];
    const own = wrote(pairing, mind.id);
    const naming = namingOf(own, mind.id);
    const { note, settled, doc } = deps.mindBlocks(mind.id, (blocks) => ({
      note: namedNote(blocks, namedWords(pairing, inScope, cited, live), naming),
      settled: settledOf(blocks, pairing.id, reachesIn(inScope, live)),
      doc: blocks.doc,
    }));
    const kept = keptLine(mind.id);
    return {
      mind,
      inScope,
      live,
      own,
      cited,
      note,
      settled,
      doc,
      kept,
      title: mind.title || mind.autoTitle || t("mind.untitled"),
    };
  };

  let watch: {
    mindId: string;
    doc: Y.Doc;
    meta: string;
    dirty: boolean;
    dispose: () => void;
  } | null = null;

  const metaOf = (
    mindId: string,
    title: string,
    own: boolean,
    kept: string | undefined,
    inScope: Iterable<string>,
    live: readonly { readonly id: string }[],
  ) =>
    `${mindId}\u0000${title}\u0000${own ? 1 : 0}\u0000${kept ?? ""}\u0000${[...inScope].join("\u0000")}\u0001${live.map((d) => d.id).join("\u0000")}`;

  const preloadedNote = createPreloadNoteState({
    pairingId,
    clipSummary: (title) => clip(title, SUMMARY_CHARS),
    canReadMind: () => !grant || grant.tools.includes("read_mind"),
    pipeTableAt: namedPagingHost.pipeTableAt,
    renderNamed: (mindId) => {
      const pairing = deps.admit(pairingId);
      const rendered = renderNamedNote(pairing, mindId);
      watch?.dispose();
      watch = null;
      if (rendered.doc) {
        const doc = rendered.doc;
        const state = {
          mindId: rendered.mind.id,
          doc,
          meta: metaOf(
            rendered.mind.id,
            rendered.title,
            rendered.own,
            rendered.kept.kept,
            rendered.inScope,
            rendered.live,
          ),
          dirty: false,
          dispose: () => {},
        };
        const onUpdate = () => {
          state.dirty = true;
          doc.off("update", onUpdate);
        };
        doc.on("update", onUpdate);
        state.dispose = () => doc.off("update", onUpdate);
        watch = state;
      }
      return {
        mindId: rendered.mind.id,
        title: rendered.title,
        note: rendered.note,
        settled: rendered.settled,
        cited: rendered.cited,
        ...rendered.kept,
      };
    },
    isFresh: (mindId) => {
      if (!watch || watch.mindId !== mindId || watch.dirty) return false;
      const pairing = deps.admit(pairingId);
      const mind = checkTargetInScope(pairing, mindId);
      const inScope = new Set(scopeOf(pairing, undefined));
      const live = deps.liveDocuments();
      const title = mind.title || mind.autoTitle || t("mind.untitled");
      const meta = metaOf(
        mind.id,
        title,
        wrote(pairing, mind.id),
        keptLine(mind.id).kept,
        inScope,
        live,
      );
      if (meta !== watch.meta) return false;
      const currentDoc = deps.mindBlocks(mind.id, (blocks) => blocks.doc);
      return currentDoc === watch.doc && !watch.dirty;
    },
    recordTold: (mindId, note, settled, readNumbers) => {
      const pairing = deps.admit(pairingId);
      told(versionKey(pairing, mindId), note, settled, { act: "given", readNumbers });
    },
    recordDisclosure: (documentIds) =>
      recordToolDisclosure(
        "read_mind",
        { documentIds },
        { noteRead: noteSessionRead, markUnknown: markSessionUnknown },
      ),
    recordActivity: deps.record,
    reportError: deps.reportError,
  });

  return {
    preloadNoteText: (mindId, focus) => preloadedNote.prepare(mindId, focus),
    deliverPreloadedNote: (record) => preloadedNote.deliver(record),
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
        if (input?.named === true) {
          const rendered = renderNamedNote(pairing, id);
          const { mind, inScope, own, cited, note, settled, kept } = rendered;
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
          const from = resolveReadBoundary(note, input.from, "from", t);
          const to = resolveReadBoundary(note, input.to, "to", t);
          const folder = deps.folders().find((each) => each.id === mind.folderId);
          const result = {
            ...fittedNamedPage(
              namedPagingHost,
              {
                mindId: mind.id,
                title: clipLabel(rendered.title),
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
            ...kept,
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
        const mind = checkTargetInScope(pairing, id);
        const inScope = new Set(scopeOf(pairing, undefined));
        const live = deps.liveDocuments();
        const cited: string[] = [];
        const own = wrote(pairing, mind.id);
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
