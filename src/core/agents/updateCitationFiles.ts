import * as Y from "yjs";
import { translate } from "../../shared/i18n";
import { quotedName } from "../../shared/naming";
import { MAX_NOTE_ASK_CHARS } from "../../shared/noteAsk";
import {
  proposalParts,
  readProposalAttribute,
  recordedTarget,
  targetText,
} from "../../shared/proposals";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { refusalOf, type WriteReport } from "../proposals/apply";
import { setProposal } from "../proposals/write";
import type { NoteRequestPurpose, UpdateCitationTarget } from "./noteAskPurpose";
import { findBlockById, readBlock } from "./updateCitationBlockRead";
import {
  citationBelongsToSpan,
  resolveCurrentAffixes,
  type UpdateCitationGuard,
} from "./updateCitationGuard";

const ZH_LEAD = translate("zh-CN", "agents.ask.inNote.updateCitation.noQuote", {
  document: "",
  sentence: "",
}).split("。")[0];

/**
 * The Update-the-sentence request where the AI reads Documents as files (#4392): it names the new
 * version's file to rewrite the sentence from, as no write there can cite.
 */
export function updateCitationFilesWords(
  words: string,
  purpose: NoteRequestPurpose | undefined,
  documentName: (documentId: string) => string | null,
  fileOf: (documentId: string) => string | null,
): string {
  const target = purpose?.kind === "update-citation" ? purpose.target : undefined;
  if (!target) return words;
  const file = fileOf(target.documentId);
  const name = documentName(target.documentId);
  if (file === null || name === null) return words;
  const language = ZH_LEAD && words.startsWith(ZH_LEAD) ? "zh-CN" : "en";
  const render = (sentence: string) =>
    translate(language, "agents.ask.inNote.updateCitation.files", {
      document: quotedName(name),
      file,
      sentence: quotedName(sentence),
    });
  const full = render(target.sentence);
  if (full.length <= MAX_NOTE_ASK_CHARS) return full;
  const room = Math.max(40, MAX_NOTE_ASK_CHARS - (render("").length + 1));
  return render(`${target.sentence.slice(0, room)}…`);
}

const targetOf = (guard: UpdateCitationGuard | undefined): UpdateCitationTarget | null => {
  if (!guard || guard === true) return null;
  if ("kind" in guard) return guard.kind === "update-citation" ? (guard.target ?? null) : null;
  return guard;
};

/**
 * Takes the stale Citation out of a sentence rewritten where no write can cite (#4392): left in,
 * it would show the new words as resting on the old version. Its removal follows the rewrite's own
 * changes, so accepting, rejecting or editing them decides it with them.
 */
export function withoutStaleCites<T extends { changed: boolean } & WriteReport>(
  copy: Y.XmlFragment,
  wrote: T,
  options: {
    request: string;
    updateCitation?: UpdateCitationGuard;
    cannotCite?: boolean;
    newId(): string;
  },
): T {
  const target = targetOf(options.updateCitation);
  if (!options.cannotCite || !target || !wrote.changed || refusalOf(wrote)) return wrote;
  const found = findBlockById(copy, target.blockId);
  if (!found) return wrote;
  const { request } = options;
  const affixes = resolveCurrentAffixes(readBlock(found.element, request, "before"), target);
  if (!affixes) return wrote;
  const next = found.parent.toArray()[found.index + 1];
  const replaced =
    readProposalAttribute(found.element.getAttribute(PROPOSAL_ATTRIBUTE))?.request === request &&
    next instanceof Y.XmlElement;
  const afterEl = replaced ? next : found.element;
  const after = readBlock(afterEl, request, "after");
  const start = affixes.before.length;
  const end = after.prose.length - affixes.after.length;
  const leading = start === 0 || affixes.before.endsWith("\n");
  const stale = after.citations.filter(
    (cite) =>
      citationBelongsToSpan(cite, start, end, leading) &&
      cite.documentId === target.documentId &&
      cite.contentHash !== target.newContentHash,
  );
  if (stale.length === 0) return wrote;
  const follows = replaced
    ? []
    : [
        ...new Set(
          proposalParts(afterEl).flatMap((ref) => (ref.request === request ? [ref.id] : [])),
        ),
      ];
  for (const { node } of stale) {
    if (replaced) afterEl.delete(afterEl.toArray().indexOf(node), 1);
    else
      setProposal(node, {
        id: options.newId(),
        request,
        target: recordedTarget(targetText(node)),
        kind: "delete",
        ...(follows.length > 0 && { follows }),
      });
  }
  return wrote;
}
