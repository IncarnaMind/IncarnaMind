import * as Y from "yjs";
import { foundElsewhere } from "../../shared/claimChecks";
import { type MessageKey, type MessageParams, translate } from "../../shared/i18n";
import { mindScopeOf } from "../../shared/mindScope";
import { withPageConfirmed } from "../../shared/scanConfirmed";
import { verificationOf } from "../../shared/verification";
import type { HandedMarks } from "../agentFiles/handOver";
import { createFileCiting } from "../agents/citedFiles";
import { readCustomAcpCommand } from "../agents/customAcpCore";
import type { FoundClaim } from "../agents/handedFiles";
import { createSkillFiles, NO_SKILL_FILES } from "../agents/skillFiles";
import { checkedSentences } from "../answers/checks/sentences";
import { readingOf } from "../answers/checks/standing";
import { inTextBox } from "../answers/checks/textBox";
import { fragmentHasUncheckedText } from "../answers/checks/uncheckedText";
import { BLOCK_ID_ATTRIBUTE } from "../api";
import { markReadSet } from "../checkRecord/markReadSet";
import { NO_READING_REASONS } from "../checkRecord/wallGate";
import { kindOf } from "../documents/files";
import type { Stage29 } from "./setupDeckProposals";

export function setupAgentPrep(ctx: Stage29) {
  const {
    adapters,
    bind,
    checkTargets,
    citing,
    documentVersions,
    documents,
    folderOfNote,
    handedFiles,
    home,
    lifetime,
    now,
    settings,
    versionsFor,
  } = ctx;
  /** The words of a Block, as its text reads without marks. */
  const textOfBlock = (element: Y.XmlElement): string =>
    element
      .toArray()
      .map((child) =>
        child instanceof Y.XmlText
          ? child
              .toDelta()
              .map((part: { insert: unknown }) =>
                typeof part.insert === "string" ? part.insert : "",
              )
              .join("")
          : child instanceof Y.XmlElement
            ? textOfBlock(child)
            : "",
      )
      .join("");
  bind({
    fileHasUncheckedText: (mindId: string): boolean => {
      if (lifetime.signal.aborted) return false;
      try {
        return checkTargets.peek(mindId, fragmentHasUncheckedText);
      } catch {
        return false;
      }
    },
  });
  /**
   * What a handed-over file's check Note shows whoever reaches `reach` (null: the User): its
   * claims that need a look, where each is, its formulas, and the results that no longer stand
   * for it, read as every stored result is (`readingOf`).
   */
  function handedMarks(
    mindId: string,
    reach: ReadonlySet<string> | null,
  ): Omit<HandedMarks, "needLook" | "left"> & {
    needLook: (FoundClaim & { checkId: string })[];
    supportedIds: string[];
  } {
    const say = (key: MessageKey, params?: MessageParams) =>
      translate(settings.get().language, key, params);
    const handed = handedFiles.ofMind(mindId)?.file.kind;
    return checkTargets.peek(mindId, (fragment) => {
      const verification = fragment.doc ? verificationOf(fragment.doc) : null;
      // The User's own file, by what its check keeps of it.
      const kind =
        handed ?? (verification?.workbook ? "xlsx" : verification?.slides ? "pptx" : undefined);
      const pages = verification?.pages ?? {};
      // A workbook's tables each come under their sheet's name.
      const sheets = new Map<string, string>();
      let heading = "";
      for (const block of fragment.toArray()) {
        if (!(block instanceof Y.XmlElement)) continue;
        if (block.nodeName === "heading") heading = textOfBlock(block);
        else if (block.nodeName === "table") {
          for (const each of block.createTreeWalker(() => true)) {
            const id = each instanceof Y.XmlElement ? each.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
            if (typeof id === "string") sheets.set(id, heading);
          }
        }
      }
      const reading = readingOf(fragment, {
        versions: reach === null ? versionsFor(mindId) : documentVersions(),
        folderId: folderOfNote(mindId),
        scope: fragment.doc ? mindScopeOf(fragment.doc) : null,
        reach,
        title: checkTargets.title(mindId),
      });
      const liveDocs = documents.names();
      // A wide sheet's row holds many results, and is read once for them all (#4972).
      const rowTexts = new Map<Y.XmlElement, string>();
      const textOfRow = (row: Y.XmlElement): string => {
        const known = rowTexts.get(row);
        if (known !== undefined) return known;
        const text = row
          .toArray()
          .map((cell) => (cell instanceof Y.XmlElement ? textOfBlock(cell) : ""))
          .join(" | ");
        rowTexts.set(row, text);
        return text;
      };
      const supportedIds: string[] = [];
      let checking = 0;
      let judged = 0;
      const stale: string[] = [];
      const needLook: (FoundClaim & { checkId: string })[] = [];
      for (const marked of checkedSentences(fragment)) {
        const { element, sentence } = marked;
        const check = withPageConfirmed(marked.check);
        const shown = reading.ofMarked(marked, check);
        if (shown.state === "checking") {
          checking++;
          continue;
        }
        judged++;
        // Not counted: a check makes it again, and told as not checked if none can.
        if (shown.state === "needs-recheck") stale.push(check.id);
        // The writer's own view, and what the User keeps as theirs: the check doesn't rule on it.
        if (shown.state === "own-view" || shown.state === "kept") continue;
        if (shown.state === "supported" || foundElsewhere({ shown, check })) {
          supportedIds.push(check.id);
          continue;
        }
        if (shown.state === "not-checked" && shown.reason === "assistant-conclusion") continue;
        const result =
          shown.state === "unsupported"
            ? (check.unsupported?.word ?? "unsupported")
            : shown.state === "needs-recheck"
              ? "not-checked"
              : shown.state;
        const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
        const page = typeof id === "string" ? pages[id] : undefined;
        const cell = typeof id === "string" ? verification?.workbook?.cells?.[id] : undefined;
        const sheet = typeof id === "string" ? sheets.get(id) : undefined;
        const row =
          element.parent instanceof Y.XmlElement && !inTextBox(element)
            ? element.parent.parent
            : null;
        const fixedNoReading =
          shown.state === "not-checked" &&
          shown.reason !== null &&
          NO_READING_REASONS.has(shown.reason);
        const readSet = markReadSet(fragment.doc, check, liveDocs, fixedNoReading);
        const rawSays =
          shown.state === "needs-recheck"
            ? null
            : (check.says ?? check.unsupported?.reason ?? null);
        needLook.push({
          where:
            kind === "xlsx" && sheet
              ? cell === undefined
                ? say("agents.handOver.where.sheet", { sheet })
                : say("agents.handOver.where.cell", {
                    sheet,
                    cell: cell.slice(cell.lastIndexOf("!") + 1),
                  })
              : kind === "pptx" && page !== undefined
                ? say("agents.handOver.where.slide", { n: page })
                : kind === "pdf" && page !== undefined
                  ? say("agents.handOver.where.page", { n: page })
                  : null,
          text:
            row instanceof Y.XmlElement && row.nodeName === "tableRow" ? textOfRow(row) : sentence,
          result,
          // Unknown reads may include a Document since deleted that was out of reach (#4080).
          says: readSet.unknown && reach !== null ? null : rawSays,
          // Every Document the mark's reason rests on: what it says is told only to an agent that reaches them.
          documents: readSet.documentIds,
          ...(readSet.unknown && { readSetUnknown: true as const }),
          checkId: check.id,
        });
      }
      const workbook = verification?.workbook;
      return {
        supported: supportedIds.length,
        supportedIds,
        checking,
        stale,
        judged,
        needLook,
        formulas: workbook
          ? {
              workedOut: workbook.checked + (workbook.unsaved ?? 0),
              notWorkedOut: workbook.unchecked,
              differ: workbook.differs.map(({ cell, saved, worked }) => ({ cell, saved, worked })),
            }
          : null,
      };
    });
  }
  bind({ handedMarks });
  const skillFiles = createSkillFiles({
    home,
    files: adapters.agentSkillFiles ?? NO_SKILL_FILES,
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    reportError: (error) => console.error(error),
  });
  // A file an agent cites by its path, from outside the Library (#3509).
  const fileCiting = createFileCiting({
    ...(adapters.canvasFiles && { readNamed: adapters.canvasFiles.readNamed }),
    kindOf,
    placeOf: (path) => documents.placeOf(path),
    readAgain: (path) => documents.checkNow(path),
    add: async (path, citedBy) =>
      (await documents.add([path], (documentId) => documents.setCitedBy(documentId, citedBy)))
        .documents[0]?.id ?? null,
    document: (documentId) => documents.get(documentId),
    passages: (documentId) => documents.passagesCovering(documentId, null, null),
    citeQuote: (passageId, quote) => citing.citeQuote(passageId, quote),
    now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    say: (key, params) => translate(settings.get().language, key, params),
  });
  adapters.ownAi?.setCustomAcpCommand?.(readCustomAcpCommand(settings));
  return { fileCiting, handedMarks, skillFiles };
}

export type Stage30 = Stage29 & ReturnType<typeof setupAgentPrep>;
