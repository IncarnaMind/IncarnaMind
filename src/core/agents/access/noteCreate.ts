import * as Y from "yjs";
import { mindName } from "../../../shared/naming";
import { recordNoteWriter } from "../../../shared/noteWriter";
import { setTextOrigin } from "../../../shared/textOrigins";
import { uncheckedCount } from "../../answers/checks/checkTask";
import { BLOCK_ID_ATTRIBUTE, type Effect } from "../../api";
import { shownWithUserName, type UserNameOptions } from "../../meetings/userName";
import { insertBlocks } from "../../noteAdding";
import { recordLandedCitations } from "../citedPlaces";
import { AgentRefusedError } from "../refusals";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCheckTargets } from "./checkTargets";
import type { createCitationCore } from "./citationCore";
import type { createCitationInline, ResolvedInlineFiles } from "./citationInline";
import type { createCitationTell } from "./citationTell";
import type { createCitationTokens, PendingAdvice } from "./citationTokens";
import { HOUR_MS, MAX_NOTES_AN_HOUR, READ_DOCUMENTS } from "./constants";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import type { AdmittedPairing } from "./noteTypes";
import type { AgentCheckedCitation } from "./readTypes";
import type { createAccessScope } from "./scope";
import { needsLook, proseOf, uncitedIn, underItsTitle } from "./text";

export function createNoteCreate(
  base: AccessStage4,
  citationTellMod: ReturnType<typeof createCitationTell>,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  citationTokensMod: ReturnType<typeof createCitationTokens>,
  citationInlineMod: ReturnType<typeof createCitationInline>,
  notePagingMod: ReturnType<typeof createNotePaging>,
  checkTargetsMod: ReturnType<typeof createCheckTargets>,
  resolveInlineCitations: (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    texts: readonly string[],
    files: ResolvedInlineFiles,
    deferAdvice?: boolean,
  ) => {
    texts: string[];
    extraReports: AgentCheckedCitation[];
    extraReportSources: ReadonlyMap<
      AgentCheckedCitation,
      { documentId?: string; pendingAdvice?: PendingAdvice }
    >;
    read: string[];
    disclosed: string[];
  },
): Pick<AgentAccess, "createMind"> & ThisType<AgentAccess> {
  const { call, cleanWritten, conversationFiles, deps, grant, opened, pairingId, t } = base;
  const { leftOut, tellCitations, visualsFor } = citationTellMod;
  const { notStopped, unreadNoteWarning } = callFormatMod;
  const { scopeOf, stillReaching } = scopeMod;
  const { leftToCheck } = citationCoreMod;
  const { tokensIn } = citationTokensMod;
  const { resolveInlineFileCitations } = citationInlineMod;
  const { draftBlocks, draftText, draftTitle, placeToWriteIn, reportHookError } = notePagingMod;
  const { libraryVersionOf } = checkTargetsMod;
  return {
    createMind(input) {
      const userNameForCall = () =>
        grant?.kind === "conversation" ? (grant.front.userName?.() ?? null) : null;
      const userNameOptionsForCall = (): UserNameOptions | undefined =>
        grant?.kind === "conversation" && !grant.front.meetingNotes
          ? { exactOnly: true }
          : undefined;
      const named = shownWithUserName(
        typeof input?.title === "string" ? input.title.trim() : "",
        userNameForCall(),
        false,
        { ...userNameOptionsForCall(), format: "plain" },
      );
      const unmade: Effect = { action: "write", scope: { kind: "mind", mindId: "" } };
      return call("create_mind", named, [READ_DOCUMENTS, unmade], async (admitted, hears) => {
        if (!admitted.propose) {
          throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
        }
        const rawTitle = cleanWritten(draftTitle(input?.title));
        const writtenInput = draftText(input?.markdown);
        placeToWriteIn(admitted, input?.folderId);
        const visuals = await visualsFor([writtenInput]);
        const inlineFiles = await resolveInlineFileCitations([writtenInput]);
        notStopped(hears);
        // What the User grants may have changed while the pictures and cited files were read.
        const pairing =
          inlineFiles.read.length > 0
            ? stillReaching(inlineFiles.read.filter((documentId) => !deps.citedOutside(documentId)))
            : deps.admit(pairingId);
        if (!pairing.propose) {
          throw new AgentRefusedError("read-only", t("agents.problem.read-only"));
        }
        const folder = placeToWriteIn(pairing, input?.folderId);
        // Counted once the pictures and cited files are read: from here the Note is written without a wait.
        const since = new Date(Date.parse(deps.now()) - HOUR_MS).toISOString();
        if (deps.notesWrittenSince(pairing.id, since) >= MAX_NOTES_AN_HOUR) {
          throw new AgentRefusedError(
            "too-many",
            t("agents.problem.too-many", { max: MAX_NOTES_AN_HOUR }),
          );
        }
        const inScope = new Set(scopeOf(pairing, undefined));
        const inline = resolveInlineCitations(pairing, inScope, [writtenInput], inlineFiles);
        const written = cleanWritten(inline.texts[0] ?? "").trim();
        if (written === "") {
          throw new AgentRefusedError("invalid", t("agents.create.emptyText"));
        }
        const tokens = tokensIn(pairing, inScope, [written]);
        const userName = userNameForCall();
        const nameOptions = userNameOptionsForCall();
        const title = shownWithUserName(rawTitle, userName, false, {
          ...nameOptions,
          format: "plain",
        });
        const made = draftBlocks(written, tokens, visuals, userName, nameOptions);
        const placed = underItsTitle(title, made.nodes);
        const mind = deps.createMind(placed.named ? title : "", folder.id);
        deps.editMind(mind.id, (blocks) => {
          insertBlocks(blocks, placed.nodes);
          if (!blocks.doc) return;
          const ids = blocks.toArray().flatMap((each) => {
            const id = each instanceof Y.XmlElement ? each.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
            return typeof id === "string" ? [id] : [];
          });
          setTextOrigin(blocks.doc, ids, "outside-agent");
          recordNoteWriter(blocks.doc, {
            source: "outside-agent",
            agent: pairing.name,
            pairingId: pairing.id,
            mindId: mind.id,
            createdAt: deps.now(),
          });
        });
        recordLandedCitations(tokens, deps.citationsMade, (error) =>
          reportHookError("citationsMade", mind.id, pairing, error),
        );
        try {
          deps.noteChanged({
            mindId: mind.id,
            agent: pairing.name,
            kind: "wrote",
            changed: 0,
            added: 0,
            tables: 0,
            step: null,
          });
        } catch (error) {
          reportHookError("noteChanged", mind.id, pairing, error);
        }
        try {
          opened({ kind: "mind", mindId: mind.id });
        } catch (error) {
          reportHookError("opened", mind.id, pairing, error);
        }
        const listed = deps.minds().find((each) => each.id === mind.id);
        let left: ReturnType<typeof deps.checkTask> | null = null;
        try {
          left = deps.checkTask(mind.id, inScope, false, libraryVersionOf(pairing, mind.id));
        } catch (error) {
          reportHookError("checkTask", mind.id, pairing, error);
        }
        const { listed: uncited, more: uncitedMore } = conversationFiles
          ? { listed: [] as string[], more: 0 }
          : uncitedIn([proseOf(written)], (token) => tokens.get(token)?.cited?.citable === true);
        const uncitedLeft =
          uncitedMore > 0
            ? t(
                uncitedMore === 1
                  ? "agents.write.uncitedLeft.one"
                  : "agents.write.uncitedLeft.other",
                { count: uncitedMore, mindId: mind.id },
              )
            : undefined;
        const disclosedDocumentIds = [
          ...[...tokens.values()].flatMap((each) =>
            each.disclosedDocumentId ? [each.disclosedDocumentId] : [],
          ),
          ...inline.disclosed,
        ];
        const unreadDocuments = unreadNoteWarning(hears);
        const createdReports = [
          ...[...tokens.values()].map((each) => each.report),
          ...inline.extraReports,
        ];
        const nextToCheck = leftToCheck(left?.ok ? uncheckedCount(left.value) : 0, true);
        const done =
          conversationFiles &&
          grant?.kind === "conversation" &&
          !(deps.checksWritten() && nextToCheck !== null) &&
          made.refused.length === 0 &&
          uncited.length === 0 &&
          !createdReports.some(needsLook) &&
          unreadDocuments === undefined
            ? t("agents.create.done")
            : undefined;
        return {
          result: tellCitations(
            { kind: "note", id: mind.id },
            createdReports,
            leftOut(made.refused),
            (told, refused) => ({
              mindId: mind.id,
              title: userName !== null ? rawTitle : (listed && mindName(listed)) || title,
              folder: folder.name,
              ...told,
              uncited,
              refused,
              next: nextToCheck,
              ...(unreadDocuments !== undefined && { unreadDocuments }),
              ...(done !== undefined && { done }),
            }),
            uncitedLeft,
          ),
          count: 1,
          documentIds: [
            ...[...tokens.values()].flatMap((each) =>
              each.cited ? [each.cited.minted.documentId] : [],
            ),
            ...inline.read,
          ],
          ...(disclosedDocumentIds.length > 0 && { disclosedDocumentIds }),
          effects: [READ_DOCUMENTS, { action: "write", scope: { kind: "mind", mindId: mind.id } }],
        };
      });
    },
  };
}
