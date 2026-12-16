import * as Y from "yjs";
import { translate } from "../../shared/i18n";
import { markValueOf } from "../../shared/markKeys";
import { quotedName } from "../../shared/naming";
import { MAX_NOTE_ASK_CHARS } from "../../shared/noteAsk";
import { readProposalAttribute, recordedTarget, targetText } from "../../shared/proposals";
import { createElement } from "../answers/blocks";
import { markedSentences } from "../answers/checks/sentences";
import {
  CITATION_NODE,
  type CitationAttributes,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../api";
import { refusalOf, type WriteReport } from "../proposals/apply";
import { insertNode, layout, setProposal } from "../proposals/write";
import type { NoteRequestPurpose, UpdateCitationTarget } from "./noteAskPurpose";
import { findBlockById, normalizeWords, readBlock } from "./updateCitationBlockRead";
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
 * version's file and asks for the rewritten sentence's check, as no write there can cite.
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

const isStale = (target: UpdateCitationTarget, cite: CitationAttributes | null | undefined) =>
  cite?.documentId === target.documentId && cite.contentHash !== target.newContentHash;

/**
 * Takes the stale Citation out of a sentence rewritten where no write can cite (#4392): left in,
 * it would show the new words as resting on the old version. Only an accepted rewrite is touched.
 */
export function withoutStaleCites<T extends { changed: boolean } & WriteReport>(
  copy: Y.XmlFragment,
  wrote: T,
  options: {
    request: string;
    updateCitation?: UpdateCitationGuard;
    citesFromCheck?: boolean;
    newId(): string;
  },
): T {
  const target = targetOf(options.updateCitation);
  if (!options.citesFromCheck || !target || !wrote.changed || refusalOf(wrote)) return wrote;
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
  const stale = new Set(
    after.citations
      .filter((cite) => citationBelongsToSpan(cite, start, end, leading))
      .filter((cite) => cite.documentId === target.documentId)
      .filter((cite) => cite.contentHash !== target.newContentHash)
      .map((cite) => cite.offset),
  );
  if (stale.size === 0) return wrote;
  let prose = 0;
  for (const child of afterEl.toArray()) {
    if (child instanceof Y.XmlText) {
      prose += (child.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[])
        .filter((run) => !markValueOf(PROPOSAL_DELETE_MARK, run.attributes))
        .reduce(
          (sum, run) =>
            sum +
            (typeof run.insert === "string" ? run.insert.replaceAll("[\u2060", "[").length : 0),
          0,
        );
      continue;
    }
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "hardBreak") prose += 1;
    if (child.nodeName !== CITATION_NODE || !stale.has(prose)) continue;
    if (!isStale(target, child.getAttributes() as unknown as CitationAttributes)) continue;
    if (replaced) afterEl.delete(afterEl.toArray().indexOf(child), 1);
    else
      setProposal(child, {
        id: options.newId(),
        request,
        target: recordedTarget(targetText(child)),
        kind: "delete",
      });
  }
  return wrote;
}

interface ProseAt {
  text: string;
  at: number[];
}

function proseOf(element: Y.XmlElement): ProseAt | null {
  let text = "";
  const at: number[] = [];
  for (const child of layout(element)) {
    if (child.node instanceof Y.XmlElement) {
      if (readProposalAttribute(child.node.getAttribute(PROPOSAL_ATTRIBUTE))) return null;
      if (child.node.nodeName === "hardBreak") {
        text += "\n";
        at.push(child.start);
      }
      continue;
    }
    let offset = child.start;
    for (const run of child.node.toDelta() as {
      insert?: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      if (typeof run.insert !== "string") continue;
      if (markValueOf(PROPOSAL_INSERT_MARK, run.attributes)) return null;
      if (markValueOf(PROPOSAL_DELETE_MARK, run.attributes)) return null;
      for (const char of run.insert) {
        if (!(char === "\u2060" && text.endsWith("["))) {
          text += char;
          at.push(offset);
        }
        offset += char.length;
      }
    }
  }
  return { text, at };
}

function rewrittenSpan(prose: string, target: UpdateCitationTarget): [number, number] | null {
  const before = target.before.replaceAll("[\u2060", "[");
  const after = target.after.replaceAll("[\u2060", "[");
  const from = target.beforeClipped ? prose.indexOf(before) + before.length : before.length;
  if (from < before.length || !prose.slice(0, from).endsWith(before)) return null;
  const to = target.afterClipped ? prose.lastIndexOf(after) : prose.length - after.length;
  if (to < from || !prose.slice(to).startsWith(after)) return null;
  return [from, to];
}

/**
 * Cites the new version in a sentence rewritten by Update the sentence once its Check confirmed a
 * quote of that version (#4392): the Check's own Citation goes in before the sentence's full stop,
 * in place of any Citation of the old version. Returns whether the Note changed.
 */
export function citeCheckedRewrite(
  blocks: Y.XmlFragment,
  purpose: NoteRequestPurpose | undefined,
  newId: () => string,
): boolean {
  const target = purpose?.kind === "update-citation" ? purpose.target : undefined;
  const found = target ? findBlockById(blocks, target.blockId) : null;
  if (!target || !found) return false;
  const prose = proseOf(found.element);
  const span = prose ? rewrittenSpan(prose.text, target) : null;
  if (!prose || !span) return false;
  const sentence = normalizeWords(prose.text.slice(span[0], span[1]));
  const evidence = markedSentences(blocks).find(
    ({ element, check }) =>
      element === found.element &&
      check.state === "supported" &&
      check.evidence?.documentId === target.documentId &&
      check.evidence.contentHash === target.newContentHash &&
      normalizeWords(check.text) === sentence,
  )?.check.evidence;
  if (!evidence) return false;
  const kids = layout(found.element);
  const first = prose.at[span[0]] ?? 0;
  const last = (prose.at[span[1] - 1] ?? -1) + 1;
  const inSpan = kids.filter(
    (child) =>
      child.node instanceof Y.XmlElement &&
      child.node.nodeName === CITATION_NODE &&
      child.start >= first &&
      child.start <= last,
  );
  const citeOf = (child: (typeof kids)[number]) =>
    (child.node as Y.XmlElement).getAttributes() as unknown as CitationAttributes;
  if (inSpan.some((child) => citeOf(child).contentHash === target.newContentHash)) return false;
  for (const child of [...inSpan].reverse()) {
    if (isStale(target, citeOf(child))) found.element.delete(kids.indexOf(child), 1);
  }
  const fresh = proseOf(found.element);
  const freshSpan = fresh ? rewrittenSpan(fresh.text, target) : null;
  if (!fresh || !freshSpan) return true;
  const words = fresh.text.slice(freshSpan[0], freshSpan[1]).trimEnd();
  const stop = /[.!?。！？]$/.test(words) ? 1 : 0;
  const index = freshSpan[0] + words.length - stop;
  const at = index < fresh.text.length ? (fresh.at[index] ?? 0) : (fresh.at[index - 1] ?? -1) + 1;
  insertNode(
    found.element,
    at,
    createElement({ type: CITATION_NODE, attrs: { ...evidence, id: newId() } }),
  );
  return true;
}
