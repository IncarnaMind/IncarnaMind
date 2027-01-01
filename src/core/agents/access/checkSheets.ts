import { mindName } from "../../../shared/naming";
import type {
  CheckShare,
  CheckTask,
  SheetDeliveryRecord,
} from "../../answers/checks/judgedOutside";
import { narrowOf } from "../../answers/checks/narrowCheck";
import type { Mind } from "../../api";
import { keywordTerms } from "../../documents/keywords";
import { notReadSummary } from "../../documents/notRead";
import type { WindowedPassage } from "../../documents/search";
import type { CallHears } from "../askedChecks";
import { resolveCheckTaskPassages } from "../checkTaskPassages";
import { citeTag } from "../citations";
import { allDocumentsOfGrant } from "../conversationFilesSession";
import { fitCheckTaskPassages } from "../fitWorkbookPassages";
import { createMonthGaps } from "../monthGaps";
import { otherFiguresIn } from "../otherLanguageSearch";
import { RULES_GIVEN } from "../ownCheck";
import { isSheetFile, textPeriods } from "../ownPeriodPassages";
import { PassageStatements } from "../passageStatements";
import {
  attachPreloadOfferPassages,
  resolveCitedForTask,
  resolveCitedOne,
} from "../preloadCheckPassages";
import { fitWhile as fitWhileBound, type ResultBound, resultSize } from "../resultBound";
import type { SheetFramingPlan } from "../sheetParts";
import type { WorkbookSentencePassages } from "../workbookRowPassages";
import type { AccessStage3 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { createCheckTargets } from "./checkTargets";
import type { AgentCheckTask, CheckAside, DrawnPart } from "./checkTypes";
import type { createCitationCore } from "./citationCore";
import type { AdmittedPairing } from "./noteTypes";
import type { createAccessScope } from "./scope";

/** What the runs that share a check have read, so each Passage is split once for all of them (#4232). */
const statementsByShare = new WeakMap<object, PassageStatements<WindowedPassage>>();

function statementsOfRun(grant: AccessStage3["grant"]): PassageStatements<WindowedPassage> {
  const share = grant?.kind === "check" ? grant.share : undefined;
  const statements =
    (share && statementsByShare.get(share)) ?? new PassageStatements<WindowedPassage>();
  if (share) statementsByShare.set(share, statements);
  return statements;
}

export function createCheckSheets(
  base: AccessStage3,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  citationCoreMod: ReturnType<typeof createCitationCore>,
  checkTargetsMod: ReturnType<typeof createCheckTargets>,
) {
  const {
    asResult,
    batchWindowFor,
    bound,
    deps,
    formatPassageWindow,
    grant,
    locationOf,
    pairingId,
    refs,
    resultFits,
    t,
  } = base;
  const { clipLabel } = callFormatMod;
  const { findPassageInScope, partialFor, scopeOf } = scopeMod;
  const { checkReach, mint } = citationCoreMod;
  const { noteToCheck } = checkTargetsMod;
  const citedResolverFor = (pairing: AdmittedPairing, inScope: ReadonlySet<string>) => ({
    findPassage: (passageId: string) => findPassageInScope(pairing, inScope, passageId),
    formatPassage: (passage: WindowedPassage, quote: string) =>
      // Its words alone find a like sentence first in a Passage that repeats itself (#3946).
      asResult(pairing, passage, keywordTerms(quote), true, quote),
    mintCiteToken: (passage: WindowedPassage, quote: string) => {
      if (deps.notCited(passage.passageId)) return null;
      const citation = deps.citing.citeQuote(passage.passageId, quote);
      return citation?.check === "found" ? citeTag(mint(pairing, citation).token) : null;
    },
  });
  /** The Documents of the Folder `mind` is checked against, those that couldn't be read too. */
  const folderScope = (pairing: AdmittedPairing, mind: Mind) =>
    scopeOf(
      pairing,
      mind.folderId !== null && !allDocumentsOfGrant(grant) ? [mind.folderId] : undefined,
    );
  const statements = statementsOfRun(grant);
  const monthGaps = createMonthGaps(t);
  /**
   * A drawn task's sentences with the Passages a check reads first (#3946): those their Citations
   * quote and the best a search of the Note's Documents finds for their words, and the [cite:…]
   * of each quote it cites, with the Passage that shows it. Refused when the agent no longer
   * reaches the Note once the searches end.
   */
  const passagesFor = async (
    mindId: string,
    task: CheckTask,
  ): Promise<WorkbookSentencePassages[]> => {
    const scope = task.drawn?.documentIds ?? [];
    const frameById = new Map((task.frames ?? []).map((each) => [each.id, each]));
    const publicSentences = task.sentences.map(({ id: _id, ...pub }) => pub);
    const admitted = deps.admit(pairingId);
    const checked = noteToCheck(admitted, mindId);
    const found = await resolveCheckTaskPassages(publicSentences, {
      scope,
      rowNames: task.drawn?.rowNames,
      frameById,
      ...(task.drawn?.linked && { linked: task.drawn.linked }),
      search: (query, ids, params) => deps.search(query, ids, params),
      otherFigures: otherFiguresIn(deps.searchableLanguages?.(scope) ?? []),
      windowFor: batchWindowFor(),
      sheets: {
        among: (ids) =>
          deps.documentsNamed(ids).flatMap(({ id, kind }) => (isSheetFile(kind) ? [id] : [])),
        // A long sheet is several pages, and a Passage can hold the end of one sheet and the next.
        sheetOf: ({ documentId, documentKind, contentHash, pageFrom, pageTo }) => {
          if (!isSheetFile(documentKind)) return null;
          const pages = deps.pageTexts(documentId, contentHash, pageFrom, pageTo);
          return JSON.stringify([...new Set(pages.map(({ label }) => label?.sheet ?? ""))]);
        },
        nameOf: (passage) => passage.documentName,
        unitsOf: ({ documentId, contentHash, pageFrom, pageTo }) =>
          deps.pageTexts(documentId, contentHash, pageFrom, pageTo),
      },
      periods: textPeriods(deps, checked, () => folderScope(admitted, checked)),
      locationOf,
      passagesOf: (documentId) => deps.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER),
      statements,
      refreshScope: () => {
        const pairing = deps.admit(pairingId);
        noteToCheck(pairing, mindId);
        const reach = checkReach(pairing);
        const inScope = new Set(scope.filter((id) => reach.has(id)));
        const resolver = citedResolverFor(pairing, inScope);
        return {
          inScope,
          formatWindow: (passage, win, loc) =>
            formatPassageWindow(pairing, passage, win, true, loc),
          resolveCited: (sentences) => resolveCitedForTask(sentences, task.drawn?.cited, resolver),
          resolveCitedAt: (sentence, at) =>
            resolveCitedOne(sentence, task.drawn?.cited?.[at], resolver),
        };
      },
    });
    monthGaps.given(task.task, found);
    return found;
  };
  const searching = (mindId: string, task: CheckTask) =>
    deps.searching?.(mindId, task.task, new Set(task.drawn?.documentIds));
  const withPassages = async (mindId: string, task: CheckTask) => {
    const given = searching(mindId, task);
    const found = await passagesFor(mindId, task);
    given?.();
    return found;
  };
  /** An offered page with its Passages; null when it goes without them, as they don't fit or load. */
  const offerPassages = async (
    mindId: string,
    task: CheckTask,
    params: Omit<Parameters<typeof attachPreloadOfferPassages>[0], "loadEntries">,
  ) => {
    const given = searching(mindId, task);
    const loadEntries = () => passagesFor(mindId, task);
    const offer = await attachPreloadOfferPassages({ ...params, loadEntries });
    if (offer) given?.();
    return offer;
  };
  const fitted: typeof fitCheckTaskPassages = (
    found,
    build,
    frameById,
    alone,
    fits = resultFits,
    allowDropRequired = true,
  ) => fitCheckTaskPassages(found, build, frameById, alone, fits, allowDropRequired);
  const shareOf = (
    hears: CallHears | null,
    mindId: string,
    create: boolean,
  ): CheckShare | undefined =>
    grant?.kind === "check"
      ? grant.share
      : grant?.kind === "conversation"
        ? hears?.checkShare?.(mindId, create)
        : undefined;
  /**
   * A line for each sheet whose rows past the cap are left to read with `sheetsFrom`, within a
   * quarter of the bound: past that, one line names how many more and where they start (#3974).
   */
  const omittedSheetLines = (plan: SheetFramingPlan | undefined): string[] => {
    const omitted = plan?.omittedCrossSheet ?? [];
    const lines = omitted.map((item) =>
      t("agents.check.sheetsOmitted", { sheet: item.sheet, rows: item.rows, from: item.from }),
    );
    const linesOf = (count: number) => {
      const rest = omitted.length - count;
      const first = omitted[count];
      return rest > 0 && first
        ? [
            ...lines.slice(0, count),
            t(
              rest === 1
                ? "agents.check.sheetsOmittedMore.one"
                : "agents.check.sheetsOmittedMore.other",
              { count: rest, from: first.from },
            ),
          ]
        : lines;
    };
    return fitWhileBound(lines.length, linesOf, {
      tokens: Math.floor(bound.tokens / 4),
      bytes: Math.floor(bound.bytes / 4),
    }).result;
  };
  /** `how` with what is left of a workbook's sheets to read before judging, first (#3974). */
  const withSheetNotes = (
    how: string,
    sheetsNext: number | undefined,
    notes: readonly string[] = [],
  ): string => {
    const prefixes = [
      ...(sheetsNext !== undefined ? [t("agents.check.sheetsMore", { from: sheetsNext })] : []),
      ...notes,
    ];
    return prefixes.length > 0 ? `${prefixes.join("\n")}\n\n${how}` : how;
  };
  /**
   * What each page of a check of `mind` says beside its sentences: its Folder's Documents read only
   * in part (#3962), and how the text begins and ends. A check of one sentence is given nothing
   * else of the Note (#4292).
   */
  const besideCheck = (
    pairing: AdmittedPairing,
    mind: Mind,
  ): { aside: CheckAside; notReadIds: string[] } => {
    const scopedIds = folderScope(pairing, mind);
    const partials = partialFor(scopedIds.length > 0 ? scopedIds : scopeOf(pairing, undefined));
    const notRead = notReadSummary(partials);
    const textEnds = narrowOf(grant) ? null : deps.textEnds?.(mind.id);
    return {
      aside: { ...(notRead !== null && { notRead }), ...(textEnds && { textEnds }) },
      notReadIds: partials.map((each) => each.id),
    };
  };
  /** What the numbers `sentences` cite stand for, as a page of them holds it (#5143). */
  const citedNumbersIn = (mindId: string, sentences: readonly { text: string }[]) => {
    const citedNumbers = deps.citedNumbers?.(
      mindId,
      sentences.map(({ text }) => text),
    );
    return citedNumbers?.length ? { citedNumbers } : {};
  };
  /** A draw of a check IncarnaMind started, as `check_mind_yourself` gives it (#3946). */
  const drawnTask = (mind: Mind, part: DrawnPart, aside: CheckAside): AgentCheckTask => ({
    mindId: mind.id,
    title: clipLabel(mindName(mind)),
    task: part.task,
    ...(part.frames && part.frames.length > 0 && { frames: part.frames }),
    sentences: part.sentences,
    ...citedNumbersIn(mind.id, part.sentences),
    ...(part.references && { references: part.references }),
    ...(part.passages !== undefined && { passages: part.passages }),
    left: part.left,
    how: withSheetNotes(part.how ?? RULES_GIVEN, part.sheetsNext, part.sheetNotes) + refs.ask(part),
    ...(part.slides && { slides: part.slides }),
    ...(part.sheets && part.sheets.length > 0 && { sheets: part.sheets }),
    ...(part.sheetsNext !== undefined && { sheetsNext: part.sheetsNext }),
    ...(part.sentences.length > 0 ? aside : aside.notRead && { notRead: aside.notRead }),
  });
  const planOfDelivery = (delivery: SheetDeliveryRecord): SheetFramingPlan | undefined =>
    delivery.plan as SheetFramingPlan | undefined;
  /**
   * The bound a result's sentences are fitted to beside a workbook's sheets (#3974): sheets taking
   * at most half of what `fixed` leaves go whole beside them; larger ones leave the sentences half
   * of it, and are given in parts in the rest.
   */
  const sentencesBesideSheets = (
    fixed: object,
    sheets: readonly string[],
  ): { whole: boolean; within: ResultBound } => {
    const used = resultSize(fixed);
    const room = {
      tokens: Math.max(0, bound.tokens - used.tokens),
      bytes: Math.max(0, bound.bytes - used.bytes),
    };
    const size = resultSize(sheets);
    if (size.tokens <= room.tokens / 2 && size.bytes <= room.bytes / 2) {
      return { whole: true, within: bound };
    }
    return {
      whole: false,
      within: {
        tokens: bound.tokens - Math.ceil(room.tokens / 2),
        bytes: bound.bytes - Math.ceil(room.bytes / 2),
      },
    };
  };
  return {
    citedResolverFor,
    monthGaps,
    withPassages,
    offerPassages,
    fitted,
    shareOf,
    omittedSheetLines,
    withSheetNotes,
    besideCheck,
    citedNumbersIn,
    drawnTask,
    planOfDelivery,
    sentencesBesideSheets,
  };
}
