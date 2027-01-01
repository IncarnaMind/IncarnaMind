/**
 * A shared check's questions about a file's reference list (#4244): which page asks about which
 * Blocks, the lines those pages hold, what a page's answer leaves out, and how the list counts
 * toward the check's progress while the model is yet to say what it is.
 */
import { blockLineKey, readMindCheck, writeMindCheck } from "../../../shared/mindCheck";
import {
  forgetReferenceAnswers,
  leavesOut,
  leftOutKeys,
  pieceKey,
  type ReferenceProposal,
  writeReferenceAnswers,
} from "../../../shared/referenceEntries";
import { BLOCK_ID_ATTRIBUTE, MIND_SETTINGS_FIELD } from "../../api";
import { MindReadOnlyError } from "../../errors";
import type { MindContent } from "../../mindContent";
import type { CheckDraw, CheckShare } from "./judgedOutside";
import {
  answered,
  type DirectRefs,
  deferEmpty,
  namedOf,
  numberedAsks,
  type OfferedBlock,
  type OfferedEntry,
  type ReferenceAsk,
  type ReferenceAsked,
  type ReferenceQuestions,
  referenceOfferIn,
} from "./referenceEntries";
import { markedSentences, unmarkSentence } from "./sentences";

export type { DirectRefs };

interface ListLine {
  blockId: string;
  key: string;
}

/**
 * Forgets what `task`'s page asked about the reference list, for a later page to ask again: a
 * task given back or released with no answer leaves none of its entries out unasked.
 */
export function forgetAsked(questions: ReferenceQuestions | undefined, task: string): void {
  const asked = questions?.byTask.get(task);
  if (!asked) return;
  questions?.byTask.delete(task);
  for (const each of asked) questions?.asked.delete(each.blockId);
}

/**
 * The lines a draw or direct check takes its sentences from (those not waiting for a question),
 * and the entries it offers their page (#4244). The list waits for a page that asks the model
 * about it so long as other sentences are left to go with the question: the draw only offers it,
 * and a page that goes out takes what room its sentences leave. For a direct `again: true` pass,
 * lines already judged (`direct.doneIds`) are excluded only when deciding whether non-list
 * sentences remain, keeping sentence numbering intact. `asks` is what a direct pass's entries say:
 * an answer names Blocks by their numbers on its own page, so the same sentences beside another
 * list are another task.
 */
export function besideReferences<L extends { blockId: string }>(
  proposal: ReferenceProposal | null,
  draw: CheckDraw | undefined,
  direct: DirectRefs | undefined,
  { open, unheld, notHeld }: Record<"open" | "unheld" | "notHeld", readonly L[]>,
  idOf: (line: L) => string,
): { lines: readonly L[]; offer: OfferedEntry[] | null; asks?: string } {
  if (draw) {
    if (draw.narrow || draw.taskSuffix !== undefined) return { lines: notHeld, offer: null };
    const asking = referenceOfferIn(proposal, draw.share.references, open, new Set(unheld), idOf);
    const beside = asking ? notHeld.filter((each) => !asking.waiting.has(each)) : notHeld;
    if (!asking || beside.length === 0) return { lines: notHeld, offer: null };
    return { lines: beside, offer: asking.offer };
  }
  if (!direct) return { lines: notHeld, offer: null };
  const active =
    direct.doneIds && direct.doneIds.size > 0
      ? open.filter((each) => !direct.doneIds?.has(idOf(each)))
      : open;
  const asking = referenceOfferIn(proposal, direct.references, open, new Set(active), idOf);
  const beside = asking ? active.filter((each) => !asking.waiting.has(each)) : active;
  if (!asking || beside.length === 0) return { lines: open, offer: null };
  return {
    lines: open.filter((each) => !asking.waiting.has(each)),
    offer: asking.offer,
    asks: asking.offer
      .flat()
      .map(({ blockId, full }) => `${blockId}\u0000${full}`)
      .join("\u0001"),
  };
}

/**
 * The lines of `share` its progress counts: a reference-list Block counts once the model says
 * what it is, so neither one a page asked about nor one waiting for a page while sentences are
 * left for its question to go with, which starts no run of its own.
 */
export function countedLines<L extends { blockId: string }>(
  proposal: ReferenceProposal | null,
  share: CheckShare,
  lines: readonly L[],
  idOf: (line: L) => string,
): readonly L[] {
  const inShare = lines.filter((line) => share.all.has(idOf(line)));
  if (!proposal && !share.references) return inShare;
  const asking = new Map(
    [...(share.references?.byTask ?? [])].map(([task, ask]) => [
      task,
      new Set(ask.map((each) => each.blockId)),
    ]),
  );
  const open = inShare.filter((line) => !share.landed.has(idOf(line)));
  const free = open.filter((line) => !share.held.has(idOf(line)) && !share.refused.has(idOf(line)));
  const offered = referenceOfferIn(proposal, share.references, open, new Set(free), idOf);
  const waiting =
    offered && free.some((line) => !offered.waiting.has(line)) ? offered.waiting : null;
  return inShare.filter((line) => {
    const holder = share.held.get(idOf(line));
    if (holder !== undefined && asking.get(holder)?.has(line.blockId)) return false;
    return !waiting?.has(line);
  });
}

/** How a page asks about a file's reference list and takes its answer. */
export interface ReferenceQuestionsApi {
  /**
   * Asks `task`'s page, which goes out now, about the entries `offered` that no other page asked
   * about since, holding their lines for its report; what it asks, numbered from 1.
   */
  claimReferences(
    share: CheckShare,
    task: string,
    offered: readonly OfferedEntry[],
  ): ReferenceAsked[];
  /**
   * Takes the model's answer to the reference-list Blocks `task`'s page asked about: the
   * sentences of the Blocks code confirms make no claim, left out by their Block; the rest are
   * given back, to be checked as sentences.
   */
  answerReferences(mindId: string, share: CheckShare, task: string, answer: unknown): void;
  /**
   * Takes a direct check's answer to the reference-list Blocks a page asked about (#4244), by the
   * same rule as `answerReferences`. Returns true when any Block's lines were left out now.
   */
  answerDirect(mindId: string, asks: readonly ReferenceAsk[], answer: unknown): boolean;
}

/** Keeps an answer about the Blocks of `asks` the model was shown as they still read. */
function keepAnswer(
  content: Pick<MindContent, "editSettings">,
  mindId: string,
  proposal: ReferenceProposal | null,
  asks: readonly ReferenceAsk[],
  answer: unknown,
): ReadonlySet<string> {
  if (!proposal) return new Set();
  // No answer leaves the Blocks the page asked about to their shape alone for the lookup, whatever
  // an earlier page said of them; one about Blocks since changed leaves those so.
  if (!answered(asks, answer)) {
    const asked = new Set(asks.map(({ blockId }) => blockId));
    if (asked.size > 0)
      content.editSettings(mindId, (settings) => forgetReferenceAnswers(settings, asked));
    return new Set();
  }
  const seen = asks.filter(({ blockId, full }) => proposal.texts.get(blockId) === full);
  const shown = new Set(seen.map(({ blockId }) => blockId));
  const named = new Set([...namedOf(asks, answer)].filter((blockId) => shown.has(blockId)));
  const pieces = seen.flatMap(({ b, blockId, full, piece }) =>
    piece !== undefined && answer.includes(b) && !named.has(blockId)
      ? [pieceKey(blockId, full, piece)]
      : [],
  );
  if (seen.length > 0) {
    content.editSettings(mindId, (settings) =>
      writeReferenceAnswers(settings, seen, named, proposal.texts, pieces),
    );
  }
  return named;
}

export function referenceQuestionsOf<L extends ListLine>(
  content: Pick<MindContent, "edit" | "editSettings">,
  listOf: (mindId: string) => {
    lines: readonly L[];
    proposal: ReferenceProposal | null;
    skipped: ReadonlySet<string>;
  },
  idOf: (line: L) => string,
): ReferenceQuestionsApi {
  /**
   * Leaves the lines of the Blocks `leaving` out, by their Blocks, and takes an earlier check's marks
   * off them in the same write: a line is judged or left out, never both. False when the Note has no
   * check record to keep that in.
   */
  const leaveOut = (
    mindId: string,
    { texts }: ReferenceProposal,
    leaving: ReadonlySet<string>,
    lines: readonly L[],
  ): boolean =>
    content.edit(mindId, (blocks) => {
      const settings = blocks.doc?.getMap(MIND_SETTINGS_FIELD);
      const run = settings && readMindCheck(settings);
      if (!run) return false;
      for (const { element, from, to, check } of markedSentences(blocks)) {
        const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
        if (typeof id === "string" && leaving.has(id))
          unmarkSentence(element, from, to, check.action);
      }
      // Each line by its Block, never by its words alone: the same words elsewhere in the
      // file, in the body or in another entry, stay to check.
      const keys = [...leaving].flatMap((id) =>
        leftOutKeys(
          id,
          texts.get(id) ?? "",
          lines.filter((line) => line.blockId === id).map((line) => line.key),
        ),
      );
      writeMindCheck(settings, { ...run, skipped: [...new Set([...run.skipped, ...keys])] });
      return true;
    });

  const applyAnswer = (mindId: string, ask: readonly ReferenceAsk[], answer: unknown) => {
    const { lines, proposal, skipped } = listOf(mindId);
    const out = (blockId: string) =>
      lines.every(
        (line) => line.blockId !== blockId || skipped.has(blockLineKey(blockId, line.key)),
      );
    // A Block the User changed while the model answered was never shown as it is: it is checked.
    let leaving = new Set<string>();
    let recorded = false;
    try {
      const named = keepAnswer(content, mindId, proposal, ask, answer);
      if (proposal) leaving = leavesOut(proposal, named, out);
      if (proposal && lines.some((line) => leaving.has(line.blockId))) {
        recorded = leaveOut(mindId, proposal, leaving, lines);
      }
    } catch (error) {
      // A newer version of IncarnaMind took the Note over since its results landed: it keeps no
      // answer now, and the report says why the check ends.
      if (!(error instanceof MindReadOnlyError)) throw error;
    }
    return { lines, recorded, leaves: (line: L) => leaving.has(line.blockId) };
  };

  return {
    claimReferences(share, task, offered) {
      share.references ??= { asked: new Set(), byTask: new Map() };
      const questions = share.references;
      const taken = (block: OfferedBlock) =>
        questions.asked.has(block.blockId) ||
        block.lines.some(
          (id) => share.held.has(id) || share.landed.has(id) || share.refused.has(id),
        );
      const asks = numberedAsks(offered.filter((entry) => !entry.some(taken)));
      if (asks.length === 0) return [];
      questions.byTask.set(task, asks);
      const askedNow = new Set(asks.map((each) => each.blockId));
      for (const block of offered.flat()) {
        if (!askedNow.has(block.blockId)) continue;
        questions.asked.add(block.blockId);
        for (const id of block.lines) share.held.set(id, task);
        share.left = Math.max(0, share.left - block.lines.length);
      }
      return asks.map(({ b, text }) => ({ b, text }));
    },

    answerDirect(mindId, asks, answer) {
      return applyAnswer(mindId, asks, answer).recorded;
    },

    answerReferences(mindId, share, task, answer) {
      const ask = share.references?.byTask.get(task);
      if (!ask) return;
      const deferred = deferEmpty(share.references, task, answer);
      if (deferred) forgetAsked(share.references, task);
      else share.references?.byTask.delete(task);
      const { lines, recorded, leaves } = deferred
        ? { lines: listOf(mindId).lines, recorded: false, leaves: () => false }
        : applyAnswer(mindId, ask, answer);
      // Every line the page held, those edited or deleted since too, or the Check never ends.
      const now = new Map(lines.map((line) => [idOf(line), line]));
      for (const id of ask.flatMap((each) => each.lines)) {
        if (share.held.get(id) !== task) continue;
        share.held.delete(id);
        const line = now.get(id);
        if (!line || (recorded && leaves(line))) share.all.delete(id);
        else share.left += 1;
      }
    },
  };
}
