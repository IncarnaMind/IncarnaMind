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
import type { AgentWallContext } from "./namedReadRich";
import type { NoteRequestPurpose, UpdateCitationTarget } from "./noteAskPurpose";
import { type BlockRead, findBlockById, readBlock } from "./updateCitationBlockRead";
import { type UpdateCitationGuard, updateCitationAffixes } from "./updateCitationGuard";
import { citationBelongsToSpan } from "./updateCitationSpan";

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
    wallWriting?: AgentWallContext | null;
    newId(): string;
  },
): T {
  const target = targetOf(options.updateCitation);
  if (!options.cannotCite || !target || !wrote.changed || refusalOf(wrote)) return wrote;
  const found = findBlockById(copy, target.blockId);
  if (!found) return wrote;
  const { request } = options;
  const affixes = updateCitationAffixes(copy, request, target, true, options.wallWriting);
  if (!affixes) return wrote;
  const next = found.parent.toArray()[found.index + 1];
  const replaced =
    readProposalAttribute(found.element.getAttribute(PROPOSAL_ATTRIBUTE))?.request === request &&
    next instanceof Y.XmlElement;
  const afterEl = replaced ? next : found.element;
  const after = readBlock(afterEl, request, "after");
  const stale = (read: BlockRead) => {
    const start = affixes.before.length;
    const end = read.prose.length - affixes.after.length;
    const leading = start === 0 || affixes.before.endsWith("\n");
    return read.citations.filter(
      (cite) =>
        citationBelongsToSpan(cite, start, end, leading) &&
        cite.documentId === target.documentId &&
        cite.contentHash !== target.newContentHash,
    );
  };
  const holder = (node: Y.XmlElement) =>
    readProposalAttribute(node.getAttribute(PROPOSAL_ATTRIBUTE));
  const afterStale = stale(after);
  const kept = afterStale.filter(({ node }) => holder(node) === null);
  for (const { node } of afterStale) {
    const held = holder(node);
    if (held?.request === request && held.kind === "insert") {
      const at = afterEl.toArray().indexOf(node);
      if (at !== -1) afterEl.delete(at, 1);
    }
  }
  if (replaced) {
    for (const { node } of kept) {
      const at = afterEl.toArray().indexOf(node);
      if (at !== -1) afterEl.delete(at, 1);
    }
    return wrote;
  }
  // Already among the rewrite's own changes when the AI left its handle out: linked the same way.
  const removed = stale(readBlock(found.element, request, "before")).flatMap(({ node }) => {
    const held = holder(node);
    return held?.request === request && held.kind === "delete" ? [{ node, held }] : [];
  });
  const added = kept.map(({ node }) => ({ node, id: options.newId() }));
  if (added.length + removed.length === 0) return wrote;
  for (const { node, id } of added) setRemoval(node, id, request, []);
  const own = new Set([...added.map(({ id }) => id), ...removed.map(({ held }) => held.id)]);
  const follows = [
    ...new Set(
      proposalParts(afterEl).flatMap((ref) =>
        ref.request === request && !own.has(ref.id) ? [ref.id] : [],
      ),
    ),
  ];
  for (const { node, id } of added) setRemoval(node, id, request, follows);
  for (const { node, held } of removed) {
    setProposal(node, { ...held, ...(follows.length > 0 && { follows }) });
  }
  return wrote;
}

const setRemoval = (node: Y.XmlElement, id: string, request: string, follows: string[]) =>
  setProposal(node, {
    id,
    request,
    target: recordedTarget(targetText(node)),
    kind: "delete",
    ...(follows.length > 0 && { follows }),
  });
