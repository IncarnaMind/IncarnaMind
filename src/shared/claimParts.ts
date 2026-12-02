import type {
  CalculatedFigure,
  CheckedVersion,
  CheckFigure,
  CheckWorking,
  Citation,
  CitationAttributes,
  CitationCheckReason,
  ClaimCalculation,
  ClaimCheckAttributes,
  ClaimCheckBasis,
  ClaimCheckFailure,
  ClaimCheckPart,
  ClaimCheckResult,
  ClaimCheckScope,
  ClaimCorrection,
  ClaimFirstReading,
  ClaimJudgment,
  ClaimPartCoverage,
  ClaimPartFigure,
  ClaimPartJudgment,
  ClaimPartPlan,
  ClaimPartSpan,
  ClaimReadDocument,
  ClaimVerdict,
  EvidenceExclusion,
  FigureCheckResult,
  LeftOutDocument,
  LibraryListName,
  UnsupportedReason,
} from "../core/api";
import { claimCheckActions } from "../core/api";
import { citedInputs } from "./calculatedFigures";
import { citationAttributesOf, parseQuotedWordsCheck } from "./citations";
import { aggregateFigureResults, readFigureFinding } from "./figureChecks";
import { graphemeBoundary } from "./graphemes";
import { type InlineTextProjection, inlineRange, inlineSpan } from "./inlineText";
import { isLibraryDocumentId, parseLibrarySource } from "./libraryFacts";
import { parseLocation } from "./locations";
import { hasSearchScope, storedSearchScope } from "./searchScope";

// Keyed by every reason, so a new one that isn't listed fails to compile instead of reading back
// from a saved Note as another (#1443).
const FAILURES: Record<ClaimCheckFailure, true> = {
  refused: true,
  malformed: true,
  empty: true,
  "no-evidence": true,
  "no-quote": true,
  "number-unquoted": true,
  "number-not-worked-out": true,
  unread: true,
  "rate-limit": true,
  "cost-cap": true,
  "plan-limit": true,
  "out-of-credit": true,
  failed: true,
  "timed-out": true,
  stopped: true,
  "answer-failed": true,
  "too-many": true,
  "consent-revoked": true,
  "local-mode": true,
  "consent-widened": true,
  "kept-inside": true,
  "outside-scope": true,
  "rows-run-failed": true,
  "rows-run-timed-out": true,
  "rows-unavailable": true,
  "rows-cut": true,
  analysis: true,
  "analysis-gone": true,
  "absence-read-limit": true,
  "absence-unconfirmed": true,
  "absence-other-document": true,
  "found-elsewhere": true,
  "cut-short": true,
  "read-budget": true,
  "workbook-changed": true,
  "workbook-differs": true,
  "workbook-external": true,
  "workbook-volatile": true,
  "workbook-circular": true,
  "workbook-not-read": true,
  "workbook-no-saved-value": true,
  "other-cell": true,
  "workbook-unsupported": true,
  "workbook-text": true,
  "figures-not-read": true,
  "sentence-figures-not-read": true,
  "two-readings": true,
  "sign-word": true,
  "sign-unclear": true,
  "readings-unsettled": true,
  "library-unsettled": true,
  "analysis-unnamed": true,
  "working-not-sent": true,
  "assistant-conclusion": true,
  "evidence-unkept": true,
  "too-long": true,
};
export const CLAIM_CHECK_FAILURES: readonly ClaimCheckFailure[] = Object.keys(FAILURES).filter(
  (key): key is ClaimCheckFailure => Object.hasOwn(FAILURES, key),
);
// A part the model answered that the check couldn't take: a limit or a stop on another part of the
// sentence is its reason instead, so the run waits it out or stops (#3022). Among these, a number
// no quote gives, a quote the sentence's Citations don't hold (#3019) or a figure read more than
// one way (#3088) says what the User can do, which "no-evidence" doesn't.
const SAYS_WHAT_TO_DO: ReadonlySet<ClaimCheckFailure> = new Set([
  "number-unquoted",
  "number-not-worked-out",
  "found-elsewhere",
  "two-readings",
  "sign-word",
  "sign-unclear",
  "readings-unsettled",
]);
const ANSWERED: ReadonlySet<ClaimCheckFailure> = new Set([
  ...SAYS_WHAT_TO_DO,
  "no-evidence",
  "no-quote",
  "malformed",
]);
const EXCLUSIONS: readonly EvidenceExclusion[] = [
  "own-file",
  "own-workings",
  "own-note",
  "checked-document",
  "same-text",
];
const CITATION_REASONS: readonly CitationCheckReason[] = [
  "quote-not-on-pages",
  "quoted-words-not-on-pages",
  "pages-outside-passage",
  "too-many-pages",
  "in-several-places",
  "no-text",
  "document-removed",
];
const VERDICTS: readonly ClaimVerdict[] = ["supported", "unsupported", "contradicted"];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function readClaimScope(value: unknown): ClaimCheckScope {
  if (!isRecord(value)) return { folderId: null, widened: false };
  const chosen = storedSearchScope(value.chosen);
  return {
    folderId: text(value.folderId),
    widened: value.widened === true,
    ...(chosen && hasSearchScope(chosen) && { chosen }),
  };
}

/** The Documents a check read whole, as its mark keeps them (#1443). */
export function readReadDocuments(value: unknown): ClaimReadDocument[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each: unknown) => {
    if (!isRecord(each) || !Array.isArray(each.locations)) return [];
    const documentId = text(each.documentId);
    const documentName = text(each.documentName);
    const contentHash = text(each.contentHash);
    return documentId && documentName !== null && contentHash
      ? [
          {
            documentId,
            documentName,
            contentHash,
            locations: each.locations.flatMap((location: unknown) => {
              const parsed = parseLocation(location);
              return parsed ? [parsed] : [];
            }),
          },
        ]
      : [];
  });
}

export function readCheckedVersions(value: unknown): CheckedVersion[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each: unknown) => {
    if (!isRecord(each)) return [];
    const documentId = text(each.documentId);
    const contentHash = text(each.contentHash);
    return documentId && contentHash ? [{ documentId, contentHash }] : [];
  });
}

export function readExcludedDocuments(value: unknown): LeftOutDocument[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each: unknown) => {
    if (!isRecord(each)) return [];
    const documentId = text(each.documentId);
    const reason = EXCLUSIONS.find((known) => known === each.reason);
    return documentId && reason
      ? [{ documentId, documentName: text(each.documentName) ?? "", reason }]
      : [];
  });
}

export function readClaimCalculation(value: unknown): ClaimCalculation | null {
  if (!isRecord(value) || !isRecord(value.figure)) return null;
  const stated = text(value.stated);
  const { figure } = value;
  if (stated === null || !Array.isArray(figure.inputs) || typeof figure.shown !== "string")
    return null;
  if (
    figure.inputs.some(
      (input: unknown) =>
        !isRecord(input) ||
        !isRecord(input.citation) ||
        (input.unitStatement !== null &&
          input.unitStatement !== undefined &&
          (!isRecord(input.unitStatement) || !isRecord(input.unitStatement.citation))),
    )
  )
    return null;
  return {
    figure: figure as unknown as CalculatedFigure,
    stated,
    agrees: value.agrees === true,
    ...((value.relation === "at most" || value.relation === "at least") && {
      relation: value.relation,
    }),
  };
}

/**
 * Whether a check found the sentence to be its writer's own view (#3322): a result of its own,
 * never a fault to look at.
 */
export const isOwnView = (result: {
  verdict?: unknown;
  unsupported?: Pick<UnsupportedReason, "word"> | null;
}): boolean => result.verdict === "unsupported" && result.unsupported?.word === "own-view";

/** A verdict's one line of working, as a mark keeps it; null when it holds none. */
const readWorkedOut = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== ""
    ? cutQuote(value, CHECK_QUOTE_CHARS_AT_MOST)
    : null;

/** A check's working over a data file's rows, as a mark keeps it; null when it can't be read. */
export function readCheckWorking(value: unknown): CheckWorking | null {
  if (!isRecord(value) || typeof value.title !== "string" || typeof value.code !== "string")
    return null;
  if (!Array.isArray(value.rows)) return null;
  const rows: CheckWorking["rows"] = [];
  for (const each of value.rows as unknown[]) {
    const citation = isRecord(each)
      ? checkedCitation(citationOf(each.citation) ?? undefined)
      : null;
    if (!isRecord(each) || !citation || typeof each.range !== "string") return null;
    if (typeof each.count !== "number") return null;
    rows.push({ citation, range: each.range, count: each.count });
  }
  const library = readLibraryRead(value.library);
  return {
    title: value.title,
    code: value.code,
    rows,
    ...(library && { library }),
    ranAt: typeof value.ranAt === "string" ? value.ranAt : "",
  };
}

/** The Library's own lists a working read, as a mark keeps them; null when it holds none it can read. */
function readLibraryRead(value: unknown): CheckWorking["library"] | null {
  if (!isRecord(value) || !Array.isArray(value.lists)) return null;
  const source = parseLibrarySource(value.source);
  const lists = (value.lists as unknown[]).flatMap(
    (each): { list: LibraryListName; count: number }[] => {
      if (!isRecord(each)) return [];
      const { list, count } = each;
      return (list === "documents" || list === "folders" || list === "notes") &&
        typeof count === "number" &&
        Number.isInteger(count) &&
        count >= 0
        ? [{ list, count }]
        : [];
    },
  );
  return source && lists.length > 0 ? { source, lists } : null;
}

export function readUnsupportedReason(value: unknown): UnsupportedReason | null {
  if (!isRecord(value)) return null;
  return {
    ...((value.kind === "forecast-certainty" ||
      value.kind === "unbacked-cause" ||
      value.kind === "analysis-name" ||
      value.kind === "units" ||
      value.kind === "sign") && {
      kind: value.kind,
    }),
    ...((value.units === "another" || value.units === "unstated") && { units: value.units }),
    ...((value.word === "overstated" ||
      value.word === "partly-supported" ||
      value.word === "not-found" ||
      value.word === "own-view") && { word: value.word }),
    reason: text(value.reason),
    covered: text(value.covered),
    uncovered: text(value.uncovered),
    ...(value.found === true && { found: true }),
    ...(value.unconfirmed === true && { unconfirmed: true }),
    ...(isRecord(value.quoted) && { quoted: value.quoted as unknown as CitationAttributes }),
    ...(Array.isArray(value.missing) && {
      missing: value.missing.filter((each): each is string => typeof each === "string"),
    }),
  };
}

function citationOf(value: unknown): CitationAttributes | null {
  if (!isRecord(value)) return null;
  const nullable = ["passageId", "documentId", "documentName", "contentHash", "quote"];
  if (nullable.some((key) => value[key] !== null && typeof value[key] !== "string")) return null;
  if (
    [value.pageFrom, value.pageTo].some(
      (page) =>
        page !== null && (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1),
    )
  )
    return null;
  if (value.location !== null && parseLocation(value.location) === null) return null;
  const read = citationAttributesOf(value);
  const check = read.check;
  if (!check) return null;
  const checkReason = CITATION_REASONS.find((reason) => reason === value.checkReason) ?? null;
  if (value.checkReason !== null && !checkReason) return null;
  const quotedWords = parseQuotedWordsCheck(value.quotedWords);
  return {
    passageId: read.passageId ?? null,
    documentId: read.documentId ?? null,
    documentName: read.documentName ?? null,
    contentHash: read.contentHash ?? null,
    pageFrom: read.pageFrom ?? null,
    pageTo: read.pageTo ?? null,
    location: value.location === null ? null : (read.location ?? null),
    quote: read.quote ?? null,
    ...(read.yourNoteAt && { yourNoteAt: read.yourNoteAt }),
    check,
    checkReason,
    ...(typeof value.id === "string" && value.id && { id: value.id }),
    ...(read.verdict !== undefined && { verdict: read.verdict }),
    ...(quotedWords && { quotedWords }),
    ...((value.keptOver === null || typeof value.keptOver === "string") && {
      keptOver: value.keptOver,
    }),
  };
}

function citationsOf(value: unknown): CitationAttributes[] | null {
  if (!Array.isArray(value)) return null;
  const citations: CitationAttributes[] = [];
  for (const each of value as unknown[]) {
    const citation = citationOf(each);
    if (!citation) return null;
    citations.push(citation);
  }
  return citations;
}

/** A contradiction's correction as a mark stores it, or null when it isn't one. */
export function readClaimCorrection(value: unknown): ClaimCorrection | null {
  if (
    !isRecord(value) ||
    typeof value.from !== "string" ||
    value.from.trim() === "" ||
    !Array.isArray(value.choices) ||
    value.choices.length < 1 ||
    value.choices.length > 2
  )
    return null;
  const from = value.from;
  const choices: ClaimCorrection["choices"] = [];
  for (const each of value.choices as unknown[]) {
    const evidence = isRecord(each) ? citationOf(each.evidence) : null;
    const wording = isRecord(each) ? text(each.wording) : null;
    if (
      !evidence ||
      checkedCitation(evidence) === null ||
      wording === null ||
      wording.trim() === "" ||
      wording === from ||
      choices.some((choice) => choice.wording === wording)
    )
      return null;
    choices.push({ wording, evidence });
  }
  return { from, choices };
}

function boundary(text: string, at: number): boolean {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}

/**
 * The longest a quote a sentence's check stores is, in characters (#2220): about 30 words of the
 * Passage that decided it. Past it the quote is cut, and the rest of the words are the Document's,
 * at the place the receipt names. One rule for every receipt, wherever it sits, so a receipt that
 * moves on a re-check keeps its id and the sign-off resting on it, and the quote that decides a
 * part is never cut shorter than any other.
 */
export const CHECK_QUOTE_CHARS_AT_MOST = 200;

/**
 * `quote` cut to at most `chars`, at a word boundary when one is near it and never inside a
 * character a reader sees as one, with an ellipsis.
 */
function cutQuote(quote: string, chars: number): string {
  if (quote.length <= chars) return quote;
  const room = chars - 1;
  const space = Math.max(
    quote.lastIndexOf(" ", room),
    quote.lastIndexOf("\t", room),
    quote.lastIndexOf("\n", room),
  );
  const end = graphemeBoundary(quote, space > room - 32 ? space : room);
  return `${quote.slice(0, end).trimEnd()}…`;
}

/** A quote as a check's receipt stores it. */
export const boundedQuote = (quote: string): string => cutQuote(quote, CHECK_QUOTE_CHARS_AT_MOST);

const withQuote = (citation: CitationAttributes): CitationAttributes =>
  citation.quote === null ? citation : { ...citation, quote: boundedQuote(citation.quote) };

const boundedCorrection = (correction: ClaimCorrection): ClaimCorrection => ({
  ...correction,
  choices: correction.choices.map((choice) => ({
    ...choice,
    evidence: withQuote(choice.evidence),
  })),
});

/**
 * `parts` as a check stores them: every receipt keeps at most `CHECK_QUOTE_CHARS_AT_MOST`
 * characters of its quote, and every part, receipt and member is kept, so a card, the check record
 * and Undo still list them. Idempotent, so a check kept as the User's view is stored as it was.
 */
export function boundedCheckParts(parts: readonly ClaimCheckPart[]): ClaimCheckPart[] {
  return parts.map((part) => ({
    ...part,
    evidence: part.evidence.map(withQuote),
    ...(part.correction && { correction: boundedCorrection(part.correction) }),
    ...(part.unsupported?.quoted && {
      unsupported: { ...part.unsupported, quoted: withQuote(part.unsupported.quoted) },
    }),
    ...(part.coverage && {
      coverage: {
        ...part.coverage,
        domainEvidence: part.coverage.domainEvidence.map(withQuote),
        members: part.coverage.members.map((member) => ({
          ...member,
          evidence: member.evidence.map(withQuote),
        })),
      },
    }),
  }));
}

/** A mark without parts, with its quote bounded as `boundedCheckParts` bounds a part's. */
export function boundedCheck(check: ClaimCheckBasis): ClaimCheckBasis {
  return {
    ...check,
    ...(check.evidence && { evidence: withQuote(check.evidence) }),
    ...(check.correction && { correction: boundedCorrection(check.correction) }),
    ...(check.unsupported?.quoted && {
      unsupported: { ...check.unsupported, quoted: withQuote(check.unsupported.quoted) },
    }),
  };
}

/**
 * The parts of `sentence`, in order and apart, but for a fact inside the opinion before it: a
 * number the writer's view surrounds (`partsToCheck`). Null when they aren't parts of it.
 */
const ITSELF = { itself: true } as const;

/** A part's plan alone: its span, its kind, and whether it is about its own note or Answer. */
export const planOf = ({ span, kind, itself }: ClaimPartPlan): ClaimPartPlan => ({
  span,
  kind,
  ...(itself && ITSELF),
});

export function readPartPlans(value: unknown, sentence: string): ClaimPartPlan[] | null {
  if (!Array.isArray(value)) return null;
  const parts: ClaimPartPlan[] = [];
  let end = 0;
  let opinion: ClaimPartSpan | null = null;
  let inner = 0;
  for (const each of value as unknown[]) {
    if (!isRecord(each) || !isRecord(each.span)) return null;
    const { start, end: to } = each.span;
    if (
      typeof start !== "number" ||
      typeof to !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(to) ||
      to <= start ||
      to > sentence.length ||
      !boundary(sentence, start) ||
      !boundary(sentence, to)
    )
      return null;
    if (each.kind !== "fact" && each.kind !== "opinion") return null;
    if (each.itself !== undefined && (each.itself !== true || each.kind !== "opinion")) return null;
    const nested =
      start < end &&
      each.kind === "fact" &&
      opinion !== null &&
      start >= inner &&
      to <= opinion.end &&
      to - start < opinion.end - opinion.start;
    if (start < end && !nested) return null;
    parts.push({ span: { start, end: to }, kind: each.kind, ...(each.itself === true && ITSELF) });
    if (nested) {
      inner = to;
      continue;
    }
    end = to;
    opinion = each.kind === "opinion" ? { start, end: to } : null;
    inner = start;
  }
  return parts;
}

export function figuresByPart(
  sentence: string,
  plans: readonly ClaimPartPlan[],
  figures: readonly CheckFigure[],
  projection?: InlineTextProjection,
): CheckFigure[][] | null {
  if (projection && projection.text !== sentence) return null;
  if (projection && plans.some((plan) => !inlineRange(projection, plan.span.start, plan.span.end)))
    return null;
  const owned = plans.map((): CheckFigure[] => []);
  const ids = new Set<string>();
  for (const figure of figures) {
    if (ids.has(figure.id)) return null;
    ids.add(figure.id);
    if (
      !projection &&
      plans.length === 1 &&
      plans[0]?.kind === "fact" &&
      plans[0].span.start === 0 &&
      plans[0].span.end === sentence.length
    ) {
      owned[0]?.push(figure);
      continue;
    }
    if (figure.locator.kind === "chart") {
      if (
        plans.length !== 1 ||
        plans[0]?.kind !== "fact" ||
        plans[0].span.start !== 0 ||
        plans[0].span.end !== sentence.length
      )
        return null;
      owned[0]?.push(figure);
      continue;
    }
    const span =
      projection && inlineSpan(projection, figure.locator.from.offset, figure.locator.to.offset);
    if (!span) return null;
    const holds = (plan: ClaimPartPlan) =>
      plan.span.start <= span.start && plan.span.end >= span.end;
    const fact = plans.findIndex((plan) => plan.kind === "fact" && holds(plan));
    const owner = fact >= 0 ? fact : plans.findIndex(holds);
    if (owner < 0) return null;
    owned[owner]?.push(figure);
  }
  return owned;
}

/**
 * `plans` with every figure of the sentence inside a fact (#1932): opinions can surround a number,
 * but the number is a checkable fact, so a figure the sort left in an opinion beside its facts
 * becomes a fact inside it, and the opinion stays one, counted and shown once (#2002). A figure
 * between parts, or across one's edge, joins the facts it touches, and an opinion keeps only its
 * words outside them. A sentence with figures that the sort gives no fact is one fact: checked as
 * its digits alone, the words that say what they count, a duty among them, went unjudged, and the
 * digits' Supported stood for the sentence (#2184), unless `selected`: an opinion the User picked to
 * check alone keeps its row and its figure as a fact inside it. One the sort says asserts nothing
 * (a heading, a question) stays so: its numbers say nothing either.
 *
 * A sentence the sort calls all opinion is one fact too (#3322): the check's model, which reads the
 * Documents, says whether they give it or it is the writer's own view, and what they hold for and
 * against it. Words about the text they are in stay left out.
 */
export function partsToCheck(
  sentence: string,
  plans: readonly ClaimPartPlan[],
  figures: readonly CheckFigure[],
  projection?: InlineTextProjection,
  selected = false,
): readonly ClaimPartPlan[] {
  if (plans.length === 0) return plans;
  const whole: ClaimPartPlan[] = [{ kind: "fact", span: { start: 0, end: sentence.length } }];
  const opinion = plans.some((plan) => plan.kind === "opinion" && !plan.itself);
  if (!selected && !plans.some((plan) => plan.kind === "fact") && (figures.length > 0 || opinion))
    return whole;
  if (figures.length === 0) return plans;
  const spans: ClaimPartSpan[] = [];
  for (const figure of figures) {
    const span =
      figure.locator.kind === "text" &&
      projection?.text === sentence &&
      inlineSpan(projection, figure.locator.from.offset, figure.locator.to.offset);
    if (!span) return plans.some((plan) => plan.kind === "fact") ? plans : whole;
    spans.push(span);
  }
  let parts = [...plans];
  for (const span of spans) {
    const touched = parts.filter((part) => overlaps(part.span, span));
    if (touched.some((part) => part.kind === "fact" && within(span, part.span))) continue;
    const facts = touched.filter((part) => part.kind === "fact");
    const fact: ClaimPartPlan = {
      kind: "fact",
      span: {
        start: Math.min(span.start, ...facts.map((part) => part.span.start)),
        end: Math.max(span.end, ...facts.map((part) => part.span.end)),
      },
    };
    parts = [
      ...parts.flatMap((part) => {
        if (facts.includes(part)) return [];
        if (part.kind === "fact" || !overlaps(part.span, fact.span)) return [part];
        const before = opinionPiece(sentence, part.span.start, fact.span.start);
        const after = opinionPiece(sentence, fact.span.end, part.span.end);
        if (within(fact.span, part.span)) return before.length || after.length ? [part] : [];
        return part.span.start < fact.span.start ? before : after;
      }),
      fact,
    ].sort((a, b) => a.span.start - b.span.start || b.span.end - a.span.end);
  }
  return parts;
}

const overlaps = (a: ClaimPartSpan, b: ClaimPartSpan) => a.start < b.end && a.end > b.start;

const within = (inner: ClaimPartSpan, outer: ClaimPartSpan) =>
  outer.start <= inner.start && inner.end <= outer.end;

function opinionPiece(sentence: string, start: number, end: number): ClaimPartPlan[] {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(sentence[from] ?? "")) from++;
  while (to > from && /\s/.test(sentence[to - 1] ?? "")) to--;
  return /[\p{L}\p{N}]/u.test(sentence.slice(from, to))
    ? [{ kind: "opinion", span: { start: from, end: to } }]
    : [];
}

function coverageOf(value: unknown): ClaimPartCoverage | null {
  if (
    !isRecord(value) ||
    typeof value.unit !== "string" ||
    value.unit.trim() === "" ||
    (value.quantifier !== "all" && value.quantifier !== "most") ||
    typeof value.complete !== "boolean" ||
    !Array.isArray(value.members)
  )
    return null;
  const domainEvidence = citationsOf(value.domainEvidence);
  if (!domainEvidence) return null;
  const members: ClaimPartCoverage["members"] = [];
  const labels = new Set<string>();
  for (const member of value.members as unknown[]) {
    if (!isRecord(member) || typeof member.label !== "string" || member.label.trim() === "")
      return null;
    const verdict =
      VERDICTS.find((verdict) => verdict === member.verdict) ??
      (member.verdict === "not-checked" ? "not-checked" : null);
    const evidence = citationsOf(member.evidence);
    if (!verdict || !evidence || labels.has(member.label)) return null;
    labels.add(member.label);
    members.push({ label: member.label, verdict, evidence });
  }
  return {
    unit: value.unit,
    quantifier: value.quantifier,
    complete: value.complete,
    members,
    domainEvidence,
  };
}

/** Document ids read for a Part beyond its stored versions and evidence (#4050); null when malformed. */
function readBeyondEvidenceIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const ids = new Set<string>();
  for (const each of value) {
    if (typeof each !== "string" || each === "") return null;
    if (!isLibraryDocumentId(each)) ids.add(each);
  }
  return [...ids];
}

/**
 * Unique prompt-only Document ids read for a Part that are not already stored in `part.versions`,
 * on any Citation of that Part, or in its `correction` / `working` (#4050).
 */
function beyondEvidenceIds(
  readIds: readonly string[],
  part: Pick<
    ClaimCheckPart,
    | "versions"
    | "evidence"
    | "unsupported"
    | "calculation"
    | "coverage"
    | "figures"
    | "remainder"
    | "correction"
    | "working"
  >,
): string[] {
  if (readIds.length === 0) return [];
  const stored = new Set<string>();
  for (const version of part.versions) {
    if (
      typeof version.documentId === "string" &&
      version.documentId !== "" &&
      !isLibraryDocumentId(version.documentId)
    ) {
      stored.add(version.documentId);
    }
  }
  for (const citation of partCitations(part)) {
    if (typeof citation.documentId === "string" && citation.documentId !== "") {
      stored.add(citation.documentId);
    }
  }
  for (const choice of part.correction?.choices ?? []) {
    if (typeof choice.evidence.documentId === "string" && choice.evidence.documentId !== "") {
      stored.add(choice.evidence.documentId);
    }
  }
  for (const row of part.working?.rows ?? []) {
    if (typeof row.citation.documentId === "string" && row.citation.documentId !== "") {
      stored.add(row.citation.documentId);
    }
  }
  const beyond = new Set<string>();
  for (const id of readIds) {
    if (id !== "" && !isLibraryDocumentId(id) && !stored.has(id)) beyond.add(id);
  }
  return [...beyond];
}

function judgmentOf(value: unknown): ClaimPartJudgment | null {
  if (!isRecord(value)) return null;
  const action = claimCheckActions.find((action) => action === value.action);
  const versions = readCheckedVersions(value.versions);
  const excluded = readExcludedDocuments(value.excluded);
  const readBeyondEvidence =
    value.readBeyondEvidence === undefined
      ? undefined
      : readBeyondEvidenceIds(value.readBeyondEvidence);
  if (
    !Array.isArray(value.versions) ||
    versions.length !== value.versions.length ||
    !Array.isArray(value.excluded) ||
    excluded.length !== value.excluded.length ||
    readBeyondEvidence === null ||
    (value.kept !== undefined && value.kept !== true) ||
    ["id", "request", "text", "checkedAt"].some(
      (key) => value[key] !== undefined && typeof value[key] !== "string",
    ) ||
    (value.action !== undefined && !action) ||
    (value.scope !== undefined &&
      (!isRecord(value.scope) ||
        (value.scope.folderId !== null && typeof value.scope.folderId !== "string") ||
        typeof value.scope.widened !== "boolean" ||
        (value.scope.chosen !== undefined && !storedSearchScope(value.scope.chosen)))) ||
    ["providerId", "modelId"].some(
      (key) => value[key] !== undefined && value[key] !== null && typeof value[key] !== "string",
    )
  )
    return null;
  const common = {
    versions,
    excluded,
    ...(value.readDocuments !== undefined && {
      readDocuments: readReadDocuments(value.readDocuments),
    }),
    ...(readBeyondEvidence && readBeyondEvidence.length > 0 && { readBeyondEvidence }),
    ...(value.kept === true && { kept: true as const }),
    ...(typeof value.id === "string" && { id: value.id }),
    ...(typeof value.text === "string" && { text: value.text }),
    ...(action && { action }),
    ...(value.scope !== undefined && { scope: readClaimScope(value.scope) }),
    ...(typeof value.request === "string" && { request: value.request }),
    ...(typeof value.checkedAt === "string" && { checkedAt: value.checkedAt }),
    ...((value.providerId === null || typeof value.providerId === "string") && {
      providerId: value.providerId,
    }),
    ...((value.modelId === null || typeof value.modelId === "string") && {
      modelId: value.modelId,
    }),
  };
  if (value.verdict === "checking") return { ...common, verdict: "checking" };
  if (value.verdict === "not-checked") {
    const reason = CLAIM_CHECK_FAILURES.find((reason) => reason === value.reason);
    const detailDocumentId =
      typeof value.detailDocumentId === "string" && value.detailDocumentId !== ""
        ? value.detailDocumentId
        : undefined;
    return reason && (value.detail === null || typeof value.detail === "string")
      ? {
          ...common,
          verdict: "not-checked",
          reason,
          detail: value.detail,
          ...(detailDocumentId && { detailDocumentId }),
        }
      : null;
  }
  const verdict = VERDICTS.find((verdict) => verdict === value.verdict);
  const evidence =
    value.evidence === null ? null : checkedCitation(citationOf(value.evidence) ?? undefined);
  const unsupported = readUnsupportedReason(value.unsupported);
  const calculation = readClaimCalculation(value.calculation);
  const working = readCheckWorking(value.working);
  const workedOut = readWorkedOut(value.workedOut);
  const correction = verdict === "contradicted" ? readClaimCorrection(value.correction) : null;
  if (
    !verdict ||
    (value.evidence !== null && evidence === null) ||
    (value.says !== null && typeof value.says !== "string") ||
    (value.unsupported !== null && unsupported === null) ||
    (value.calculation !== null && calculation === null) ||
    (isRecord(value.unsupported) &&
      value.unsupported.quoted !== undefined &&
      citationOf(value.unsupported.quoted) === null) ||
    calculation?.figure.inputs.some(
      (input) =>
        citationOf(input.citation) === null ||
        (input.unitStatement && citationOf(input.unitStatement.citation) === null),
    ) ||
    typeof value.citedCaseUnchecked !== "boolean" ||
    typeof value.citedCaseFound !== "boolean"
  )
    return null;
  return {
    ...common,
    verdict,
    evidence,
    ...(correction && { correction }),
    says: text(value.says),
    unsupported,
    calculation,
    ...(working && { working }),
    ...(workedOut && { workedOut }),
    citedCaseUnchecked: value.citedCaseUnchecked,
    citedCaseFound: value.citedCaseFound,
  };
}

function readFirstReading(value: unknown): ClaimFirstReading | null {
  if (
    !isRecord(value) ||
    (value.verdict !== "supported" && value.verdict !== "contradicted") ||
    (value.providerId !== null && typeof value.providerId !== "string") ||
    typeof value.modelId !== "string"
  )
    return null;
  return { verdict: value.verdict, providerId: value.providerId, modelId: value.modelId };
}

/**
 * `check` with a decision model's first reading on its fact (#3118): the one part a sentence has,
 * which a mark still being checked gets here.
 */
export function withFirstReading(
  check: ClaimCheckAttributes,
  firstReading: ClaimFirstReading,
): ClaimCheckAttributes {
  const parts = check.parts ?? [
    pendingPart({ kind: "fact", span: { start: 0, end: check.text.length } }),
  ];
  return {
    ...check,
    parts: parts.map((part) => (part.kind === "fact" ? { ...part, firstReading } : part)),
  };
}

/** The decision model's first reading of the sentence a check is about (#3118), as its fact keeps it. */
export const firstReadingOf = (
  check: Pick<ClaimCheckAttributes, "parts">,
): ClaimFirstReading | null => check.parts?.find((part) => part.firstReading)?.firstReading ?? null;

/**
 * Whether the check's evidence only places its Passage in the Document: a decision model's verdict
 * that rests on the Passage (`ClaimCheckPart.restsOnPassage`), whose line nothing shows as a quote.
 */
export const restsOnPassage = (check: Pick<ClaimCheckAttributes, "parts">): boolean =>
  check.parts?.some((part) => part.restsOnPassage === true) ?? false;

/** The model and time that judged a part and a decision model's first reading of it, those it has. */
const judgedBy = (part: ClaimCheckPart) => ({
  ...(part.checkedAt !== undefined && { checkedAt: part.checkedAt }),
  ...(part.providerId !== undefined && { providerId: part.providerId }),
  ...(part.modelId !== undefined && { modelId: part.modelId }),
  ...(part.firstReading && { firstReading: part.firstReading }),
});

export function readClaimParts(
  value: unknown,
  sentence: string,
  state?: ClaimCheckAttributes["state"],
): ClaimCheckPart[] | null {
  const plans = readPartPlans(value, sentence);
  if (!plans || !Array.isArray(value)) return null;
  const parts: ClaimCheckPart[] = [];
  const figureIds = new Set<string>();
  for (const [index, each] of (value as unknown[]).entries()) {
    const plan = plans[index];
    if (!plan || !isRecord(each)) return null;
    const verdict =
      VERDICTS.find((verdict) => verdict === each.verdict) ??
      (each.verdict === "not-checked" || each.verdict === "checking" ? each.verdict : null);
    if (each.verdict !== null && verdict === null) return null;
    if (verdict === null && plan.kind === "fact" && state !== "checking") return null;
    const evidence = citationsOf(each.evidence);
    const versions = readCheckedVersions(each.versions);
    const excluded = readExcludedDocuments(each.excluded);
    const readBeyondEvidence =
      each.readBeyondEvidence === undefined
        ? undefined
        : readBeyondEvidenceIds(each.readBeyondEvidence);
    if (
      !evidence ||
      !Array.isArray(each.versions) ||
      versions.length !== each.versions.length ||
      !Array.isArray(each.excluded) ||
      excluded.length !== each.excluded.length ||
      readBeyondEvidence === null
    )
      return null;
    const decidingEvidence = each.decidingEvidence;
    if (
      decidingEvidence !== undefined &&
      decidingEvidence !== null &&
      (typeof decidingEvidence !== "number" ||
        !Number.isInteger(decidingEvidence) ||
        decidingEvidence < 0 ||
        checkedCitation(evidence[decidingEvidence]) === null)
    )
      return null;
    for (const key of ["says", "detail"]) {
      if (each[key] !== null && typeof each[key] !== "string") return null;
    }
    if (
      each.currencyClause !== undefined &&
      each.currencyClause !== null &&
      typeof each.currencyClause !== "string"
    )
      return null;
    const reason = CLAIM_CHECK_FAILURES.find((reason) => reason === each.reason) ?? null;
    if (each.reason !== null && !reason) return null;
    if (typeof each.citedCaseUnchecked !== "boolean" || typeof each.citedCaseFound !== "boolean")
      return null;
    if (
      (each.checkedAt !== undefined && typeof each.checkedAt !== "string") ||
      ["providerId", "modelId"].some(
        (key) => each[key] !== undefined && each[key] !== null && typeof each[key] !== "string",
      )
    )
      return null;
    const unsupported = readUnsupportedReason(each.unsupported);
    const calculation = readClaimCalculation(each.calculation);
    const working = readCheckWorking(each.working);
    const workedOut = readWorkedOut(each.workedOut);
    if (
      (each.unsupported !== null && unsupported === null) ||
      (each.calculation !== null && calculation === null)
    )
      return null;
    if (
      isRecord(each.unsupported) &&
      each.unsupported.quoted !== undefined &&
      citationOf(each.unsupported.quoted) === null
    )
      return null;
    if (
      calculation?.figure.inputs.some(
        (input) =>
          citationOf(input.citation) === null ||
          (input.unitStatement && citationOf(input.unitStatement.citation) === null),
      )
    )
      return null;
    const coverage = each.coverage === undefined ? undefined : coverageOf(each.coverage);
    if (coverage === null) return null;
    const correction = verdict === "contradicted" ? readClaimCorrection(each.correction) : null;
    if (each.kept !== undefined && each.kept !== true) return null;
    if (each.restsOnPassage !== undefined && each.restsOnPassage !== true) return null;
    const firstReading = readFirstReading(each.firstReading);
    if (each.firstReading !== undefined && !firstReading) return null;
    const figures: ClaimPartFigure[] = [];
    if (each.figures !== undefined) {
      if (!Array.isArray(each.figures) || each.figures.length === 0) return null;
      for (const raw of each.figures) {
        const finding = readFigureFinding(raw);
        const result = isRecord(raw) ? judgmentOf(raw.result) : null;
        if (
          !finding ||
          !result ||
          figureIds.has(finding.id) ||
          (result.id !== undefined && result.id !== finding.id)
        )
          return null;
        figureIds.add(finding.id);
        figures.push({ ...finding, result });
      }
    }
    const remainder = each.remainder == null ? each.remainder : judgmentOf(each.remainder);
    if (
      (each.remainder !== undefined && each.figures === undefined) ||
      (each.remainder != null && !remainder)
    )
      return null;
    parts.push({
      ...plan,
      ...(each.readDocuments !== undefined && {
        readDocuments: readReadDocuments(each.readDocuments),
      }),
      ...(readBeyondEvidence && readBeyondEvidence.length > 0 && { readBeyondEvidence }),
      ...(typeof each.currencyClause === "string" &&
        each.currencyClause !== "" && {
          currencyClause: cutQuote(each.currencyClause, CHECK_QUOTE_CHARS_AT_MOST),
        }),
      verdict,
      evidence,
      ...(decidingEvidence !== undefined && { decidingEvidence }),
      ...(correction && { correction }),
      says: text(each.says),
      unsupported,
      calculation,
      ...(working && { working }),
      ...(workedOut && { workedOut }),
      reason,
      detail: text(each.detail),
      ...(text(each.detailDocumentId) !== null && {
        detailDocumentId: text(each.detailDocumentId) as string,
      }),
      versions,
      excluded,
      citedCaseUnchecked: each.citedCaseUnchecked,
      citedCaseFound: each.citedCaseFound,
      ...(coverage && { coverage }),
      ...(each.kept === true && { kept: true }),
      ...(each.byAssistant === true && plan.kind === "opinion" && { byAssistant: true }),
      ...(firstReading && { firstReading }),
      ...(each.restsOnPassage === true && { restsOnPassage: true }),
      ...(each.restsOnEveryQuote === true && { restsOnEveryQuote: true }),
      ...(each.figures !== undefined && { figures }),
      ...(remainder !== undefined && { remainder }),
      ...(typeof each.checkedAt === "string" && { checkedAt: each.checkedAt }),
      ...((each.providerId === null || typeof each.providerId === "string") && {
        providerId: each.providerId,
      }),
      ...((each.modelId === null || typeof each.modelId === "string") && {
        modelId: each.modelId,
      }),
    });
  }
  return parts;
}

export function pendingPart(plan: ClaimPartPlan): ClaimCheckPart {
  return {
    span: { ...plan.span },
    kind: plan.kind,
    ...(plan.itself && ITSELF),
    verdict: plan.kind === "fact" ? "checking" : null,
    evidence: [],
    says: null,
    unsupported: null,
    calculation: null,
    reason: null,
    detail: null,
    versions: [],
    excluded: [],
    citedCaseUnchecked: false,
    citedCaseFound: false,
  };
}

/** Strips `readBeyondEvidence` from a nested figure or remainder judgment so ids are stored once on the Part (#4050). */
function withoutReadBeyond(judgment: ClaimPartJudgment): ClaimPartJudgment {
  if (judgment.verdict === "checking" || judgment.readBeyondEvidence === undefined) {
    return judgment;
  }
  const { readBeyondEvidence: _rolled, ...rest } = judgment;
  return rest;
}

export function partWithResult(
  plan: ClaimPartPlan,
  result: ClaimCheckResult,
  evidence?: readonly CitationAttributes[],
  coverage?: ClaimPartCoverage,
): ClaimCheckPart {
  if (result.figures?.length) {
    const aggregate = aggregateFigureResults(result.figures, result.remainder);
    result = {
      ...result,
      ...aggregate,
      versions: [
        ...new Map(
          [...result.versions, ...aggregate.versions].map((version) => [
            JSON.stringify(version),
            version,
          ]),
        ).values(),
      ],
      excluded: [
        ...new Map(
          [...result.excluded, ...aggregate.excluded].map((left) => [JSON.stringify(left), left]),
        ).values(),
      ],
    };
  }
  const correction = result.verdict === "contradicted" ? result.correction : undefined;
  const citations = [
    ...(result.verdict !== "not-checked" && result.evidence ? [result.evidence] : []),
    ...(correction?.choices.map((choice) => choice.evidence) ?? []),
    ...(evidence ?? []),
    ...(result.figures
      ? partCitations({
          ...pendingPart(plan),
          figures: result.figures,
          ...(result.remainder !== undefined && { remainder: result.remainder }),
        })
      : []),
  ];
  const receipt = new Map<string, CitationAttributes>();
  for (const given of citations) {
    const citation: CitationAttributes = citationOf(given) ?? given;
    const key = JSON.stringify([
      citation.passageId,
      citation.documentId,
      citation.documentName,
      citation.contentHash,
      citation.pageFrom,
      citation.pageTo,
      parseLocation(citation.location),
      citation.quote,
      citation.check,
      citation.checkReason,
      citation.verdict,
      citation.quotedWords,
      citation.keptOver,
    ]);
    if (!receipt.has(key) || citation.id) receipt.set(key, citation);
  }
  const kept = [...receipt.values()];
  const storedFigures = result.figures?.map((figure) => ({
    ...figure,
    result: withoutReadBeyond(figure.result),
  }));
  const storedRemainder =
    result.remainder == null ? result.remainder : withoutReadBeyond(result.remainder);
  const built: ClaimCheckPart = {
    ...pendingPart(plan),
    verdict: result.verdict,
    ...(result.readDocuments !== undefined && { readDocuments: result.readDocuments }),
    ...(result.currencyClause && {
      currencyClause: cutQuote(result.currencyClause, CHECK_QUOTE_CHARS_AT_MOST),
    }),
    ...(result.kept && { kept: true }),
    ...(correction && { correction }),
    ...(storedFigures && { figures: storedFigures }),
    ...(storedRemainder !== undefined && { remainder: storedRemainder }),
    decidingEvidence: result.verdict !== "not-checked" && result.evidence ? 0 : null,
    versions: [...result.versions],
    excluded: [...result.excluded],
    ...(result.verdict === "not-checked"
      ? {
          reason: result.reason,
          detail: result.detail,
          ...(result.detailDocumentId ? { detailDocumentId: result.detailDocumentId } : {}),
          evidence: kept,
        }
      : {
          evidence: kept,
          says: result.says,
          unsupported: result.unsupported,
          calculation: result.calculation,
          ...(result.working && { working: result.working }),
          ...(result.workedOut && {
            workedOut: cutQuote(result.workedOut, CHECK_QUOTE_CHARS_AT_MOST),
          }),
          citedCaseUnchecked: result.citedCaseUnchecked,
          citedCaseFound: result.citedCaseFound,
        }),
    ...(coverage && { coverage }),
  };
  const rawReadIds = [
    ...(result.readBeyondEvidence ?? []),
    ...(result.figures?.flatMap((figure) =>
      "readBeyondEvidence" in figure.result && figure.result.readBeyondEvidence
        ? figure.result.readBeyondEvidence
        : [],
    ) ?? []),
    ...(result.remainder &&
    "readBeyondEvidence" in result.remainder &&
    result.remainder.readBeyondEvidence
      ? result.remainder.readBeyondEvidence
      : []),
  ];
  const beyond = beyondEvidenceIds(rawReadIds, built);
  return beyond.length > 0 ? { ...built, readBeyondEvidence: beyond } : built;
}

export function coverageCount(coverage: ClaimPartCoverage): { covered: number; total: number } {
  return {
    covered: coverage.members.filter(
      (member) =>
        member.verdict === "supported" &&
        member.evidence.length > 0 &&
        member.evidence.every((citation) => checkedCitation(citation) !== null),
    ).length,
    total: coverage.members.length,
  };
}

/** A stored receipt as the Citation its check found; null when its quote wasn't found. */
export function checkedCitation(citation: CitationAttributes | undefined): Citation | null {
  if (
    citation?.check !== "found" ||
    typeof citation.passageId !== "string" ||
    typeof citation.documentId !== "string" ||
    typeof citation.documentName !== "string" ||
    typeof citation.contentHash !== "string" ||
    typeof citation.quote !== "string" ||
    !citation.quote.trim() ||
    !citation.passageId ||
    !citation.documentId ||
    !citation.contentHash
  )
    return null;
  const {
    passageId,
    documentId,
    documentName,
    contentHash,
    quote,
    quotedWords,
    unsure: _unsure,
    pageChecked: _pageChecked,
    verdictDocuments: _verdictDocuments,
    ...rest
  } = citation;
  return {
    ...rest,
    passageId,
    documentId,
    documentName,
    contentHash,
    quote,
    ...(quotedWords && { quotedWords }),
  };
}

function notCheckedPart(
  { correction: _correction, detailDocumentId: _detailDoc, ...part }: ClaimCheckPart,
  reason: ClaimCheckFailure,
  detail: string | null = null,
  detailDocumentId?: string,
): ClaimCheckPart {
  return {
    ...part,
    verdict: "not-checked",
    reason,
    detail,
    ...(detailDocumentId ? { detailDocumentId } : {}),
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
  };
}

/** An opinion left out of a sentence the assistant wrote: never judged, it counts as not checked (#3019). */
export const leftOutByAssistant = (part: ClaimCheckPart): boolean =>
  part.byAssistant === true && part.kind === "opinion" && part.verdict === null && !part.itself;

/**
 * `parts` as whoever wrote their sentence leaves them (#3019): when the assistant did, each opinion
 * left out is the assistant's; otherwise none is.
 */
export function partsWrittenBy(
  parts: readonly ClaimCheckPart[],
  assistant: boolean,
): ClaimCheckPart[] {
  return parts.map((part) => {
    const own = assistant && part.kind === "opinion" && part.verdict === null && !part.itself;
    if (own === (part.byAssistant === true)) return part;
    if (own) return { ...part, byAssistant: true };
    const { byAssistant: _byAssistant, ...rest } = part;
    return rest;
  });
}

export function resultFromParts(parts: readonly ClaimCheckPart[]): ClaimCheckResult {
  parts = parts.map((part) => {
    if (!part.figures?.length || part.verdict === "checking") return part;
    const figures = part.figures.map((figure) => {
      const result = resultFromParts([
        partWithResult(
          part,
          terminalJudgment(figure.result),
          partCitations({ ...pendingPart(part), figures: [figure] }),
        ),
      ]);
      const { parts: _parts, figures: _figures, remainder: _remainder, ...judgment } = result;
      return {
        ...figure,
        result: { ...judgment, ...judgmentMetadata(figure.result) },
      } satisfies FigureCheckResult;
    });
    const remainder = part.remainder ? terminalJudgment(part.remainder) : part.remainder;
    return {
      ...partWithResult(
        part,
        {
          ...aggregateFigureResults(figures, remainder),
          versions: part.versions,
          excluded: part.excluded,
          ...(part.readBeyondEvidence && { readBeyondEvidence: part.readBeyondEvidence }),
          figures,
          ...(part.currencyClause && { currencyClause: part.currencyClause }),
          ...(remainder !== undefined && { remainder }),
        },
        part.evidence,
        part.coverage,
      ),
      ...judgedBy(part),
    };
  });
  const versions = [
    ...new Map(
      parts
        .flatMap((part) => part.versions)
        .map((version) => [JSON.stringify([version.documentId, version.contentHash]), version]),
    ).values(),
  ];
  const excluded = [
    ...new Map(
      parts
        .flatMap((part) => part.excluded)
        .map((left) => [JSON.stringify([left.documentId, left.reason]), left]),
    ).values(),
  ];
  const outcomes = parts.map((part): { part: ClaimCheckPart; evidence: Citation[] } => {
    const members = part.coverage?.members ?? [];
    const coverage = part.coverage;
    const canonical: ClaimCheckPart = {
      ...part,
      ...(coverage && {
        coverage: {
          ...coverage,
          members: members.map((member) =>
            (member.verdict === "supported" || member.verdict === "contradicted") &&
            (member.evidence.length === 0 ||
              member.evidence.some((citation) => checkedCitation(citation) === null))
              ? { ...member, verdict: "not-checked" }
              : member,
          ),
        },
      }),
    };
    if (
      part.decidingEvidence !== undefined &&
      part.decidingEvidence !== null &&
      (!Number.isInteger(part.decidingEvidence) ||
        part.decidingEvidence < 0 ||
        checkedCitation(part.evidence[part.decidingEvidence]) === null)
    )
      return { part: notCheckedPart(canonical, "malformed"), evidence: [] };
    if (part.verdict === "checking" || (part.kind === "fact" && part.verdict === null)) {
      return { part: notCheckedPart(canonical, "malformed"), evidence: [] };
    }
    if (part.verdict === "not-checked") {
      return {
        part: notCheckedPart(
          canonical,
          part.reason ?? "failed",
          part.detail,
          part.detailDocumentId,
        ),
        evidence: [],
      };
    }
    if (part.verdict === null || part.kept) return { part: canonical, evidence: [] };
    let verdict = part.verdict;
    if (part.calculation?.agrees === false) verdict = "contradicted";
    if (coverage && verdict === "supported") {
      const { covered, total } = coverageCount(coverage);
      const enough =
        total > 0 && (coverage.quantifier === "most" ? covered > total / 2 : covered === total);
      if (!coverage.complete || coverage.domainEvidence.length === 0 || !enough)
        verdict = "unsupported";
    }
    const evidence = [
      ...members
        .filter((member) => member.verdict === verdict)
        .flatMap((member) => member.evidence),
      ...part.evidence,
      ...members.flatMap((member) => member.evidence),
      ...(part.calculation?.figure.inputs.map((input) => input.citation) ?? []),
    ]
      .map(checkedCitation)
      .filter((citation): citation is Citation => citation !== null);
    const unfoundMember = members.some(
      (member) =>
        (member.verdict === "supported" || member.verdict === "contradicted") &&
        (member.evidence.length === 0 ||
          member.evidence.some((citation) => checkedCitation(citation) === null)),
    );
    const calculation = part.calculation;
    const unfoundInput =
      calculation !== null &&
      (calculation.figure.inputs.length === 0 ||
        calculation.figure.inputs.some(
          (input) =>
            checkedCitation(input.citation) === null ||
            (input.unitStatement && checkedCitation(input.unitStatement.citation) === null),
        ));
    const unfoundDomain =
      coverage?.domainEvidence.some((citation) => checkedCitation(citation) === null) ?? false;
    const unfoundEvidence =
      (verdict === "supported" || verdict === "contradicted") &&
      part.evidence.some((citation) => checkedCitation(citation) === null);
    const resolved = { ...canonical, verdict };
    const incomplete =
      unfoundMember ||
      unfoundInput ||
      unfoundDomain ||
      unfoundEvidence ||
      ((verdict === "supported" || verdict === "contradicted") &&
        evidence.length === 0 &&
        // An absence that holds has no quote: the Documents read whole back it.
        !(verdict === "supported" && (part.readDocuments?.length ?? 0) > 0));
    return { part: incomplete ? notCheckedPart(resolved, "no-evidence") : resolved, evidence };
  });
  const native = outcomes.flatMap(({ part }) =>
    (part.figures ?? []).map((figure) => ({ ...figure, result: terminalJudgment(figure.result) })),
  );
  const remainders = outcomes.flatMap(({ part }) => {
    if (part.kind !== "fact") return [];
    if (!part.figures?.length) return [part];
    return part.remainder ? [partWithResult(part, terminalJudgment(part.remainder))] : [];
  });
  const remainderResult = native.length && remainders.length ? resultFromParts(remainders) : null;
  const remainder = remainderResult
    ? (() => {
        const {
          parts: _parts,
          figures: _figures,
          remainder: _remainder,
          ...judgment
        } = remainderResult;
        return judgment;
      })()
    : null;
  const readDocuments = outcomes.flatMap(({ part }) => part.readDocuments ?? []);
  const readBeyondEvidence = [
    ...new Set(outcomes.flatMap(({ part }) => part.readBeyondEvidence ?? [])),
  ];
  const common = {
    parts: outcomes.map(({ part }) => part),
    versions,
    excluded,
    ...(readDocuments.length > 0 && { readDocuments }),
    ...(readBeyondEvidence.length > 0 && { readBeyondEvidence }),
    ...(native.length > 0 && {
      figures: native,
      ...(outcomes.some(({ part }) => part.figures?.length && part.remainder === undefined)
        ? {}
        : { remainder }),
    }),
  };
  const failed = (
    reason: ClaimCheckFailure,
    detail: string | null = null,
    detailDocumentId?: string,
  ): ClaimCheckResult => ({
    ...common,
    verdict: "not-checked",
    reason,
    detail,
    ...(detailDocumentId ? { detailDocumentId } : {}),
  });
  if (new Set(native.map((figure) => figure.id)).size !== native.length) return failed("malformed");
  const judged = outcomes.filter(({ part }) => part.verdict !== null && !part.kept);
  // The writer's own view beside a fact is no fault of the sentence, which takes its facts' result;
  // a sentence is an own view only when every part judged is one (#3322).
  const facts = judged.filter(({ part }) => !isOwnView(part));
  const checked = facts.length > 0 ? facts : judged;
  if (checked.length === 0)
    return outcomes.some(({ part }) => part.kept)
      ? {
          ...common,
          verdict: "supported",
          kept: true,
          evidence: null,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
        }
      : failed("malformed");
  // The worst result across the parts is the sentence's: a part that couldn't be checked never
  // hides a contradicted or unsupported one, and leaves a sentence otherwise supported Not checked.
  const adverse =
    checked.find(({ part }) => part.verdict === "contradicted") ??
    checked.find(({ part }) => part.verdict === "unsupported");
  const failures = checked.filter(({ part }) => part.verdict === "not-checked");
  const failure =
    failures.find(({ part }) => !part.reason || !ANSWERED.has(part.reason)) ??
    failures.find(({ part }) => part.reason && SAYS_WHAT_TO_DO.has(part.reason)) ??
    failures[0];
  if (!adverse && failure)
    return failed(
      failure.part.reason ?? "failed",
      failure.part.detail,
      failure.part.detailDocumentId,
    );
  // Only once every part judged is supported, as this reason's words say.
  if (!adverse && outcomes.some(({ part }) => leftOutByAssistant(part)))
    return failed("assistant-conclusion");
  const outcome = adverse ?? checked[0];
  if (
    !outcome ||
    (outcome.part.verdict !== "supported" &&
      outcome.part.verdict !== "unsupported" &&
      outcome.part.verdict !== "contradicted")
  )
    return failed("malformed");
  const partialFactEvidence = checked.some(
    ({ part, evidence }) =>
      part.kind === "fact" &&
      (part.coverage
        ? part.coverage.members.some(
            (member) =>
              member.verdict === "supported" &&
              member.evidence.length > 0 &&
              member.evidence.every((citation) => checkedCitation(citation) !== null),
          )
        : part.verdict === "supported" && evidence.length > 0),
  );
  const unsupported =
    outcome.part.verdict === "unsupported" && partialFactEvidence
      ? {
          reason: null,
          covered: null,
          uncovered: null,
          ...outcome.part.unsupported,
          found: true as const,
        }
      : outcome.part.unsupported;
  const correction = outcome.part.verdict === "contradicted" ? outcome.part.correction : undefined;
  return {
    ...common,
    verdict: outcome.part.verdict,
    ...(outcome.part.currencyClause && { currencyClause: outcome.part.currencyClause }),
    ...(correction && { correction }),
    evidence:
      outcome.part.decidingEvidence !== undefined
        ? outcome.part.decidingEvidence === null
          ? null
          : checkedCitation(outcome.part.evidence[outcome.part.decidingEvidence])
        : outcome.part.verdict === "unsupported" &&
            unsupported?.quoted &&
            unsupported.covered &&
            unsupported.uncovered
          ? null
          : (outcome.evidence[0] ?? null),
    says: outcome.part.says,
    unsupported,
    calculation: outcome.part.calculation,
    ...(outcome.part.working && { working: outcome.part.working }),
    ...(outcome.part.workedOut && { workedOut: outcome.part.workedOut }),
    citedCaseUnchecked: checked.some(({ part }) => part.citedCaseUnchecked),
    citedCaseFound: checked.some(({ part }) => part.citedCaseFound),
  };
}

export function partCitations(
  part: Pick<
    ClaimCheckPart,
    "evidence" | "unsupported" | "calculation" | "coverage" | "figures" | "remainder"
  >,
): (CitationAttributes | Citation)[] {
  return [
    ...part.evidence,
    ...(part.unsupported?.quoted ? [part.unsupported.quoted] : []),
    ...(part.calculation?.figure.inputs.flatMap((input) => [
      input.citation,
      ...(input.unitStatement ? [input.unitStatement.citation] : []),
    ]) ?? []),
    ...(part.coverage?.domainEvidence ?? []),
    ...(part.coverage?.members.flatMap((member) => member.evidence) ?? []),
    ...(part.figures ?? []).flatMap((figure) => [
      ...(figure.source ? [figure.source] : []),
      ...(figure.sourceInput
        ? [
            figure.sourceInput.citation,
            ...(figure.sourceInput.unitStatement
              ? [figure.sourceInput.unitStatement.citation]
              : []),
          ]
        : []),
      ...(figure.calculated ? citedInputs(figure.calculated.figure) : []).flatMap((input) => [
        input.citation,
        ...(input.unitStatement ? [input.unitStatement.citation] : []),
      ]),
      ...(figure.sourceFooting ?? []).flatMap((axis) =>
        axis.inputs.flatMap((input) => [
          input.citation,
          ...(input.unitStatement ? [input.unitStatement.citation] : []),
        ]),
      ),
      ...("evidence" in figure.result && figure.result.evidence ? [figure.result.evidence] : []),
      ...("calculation" in figure.result && figure.result.calculation
        ? (citedInputs(figure.result.calculation.figure).flatMap((input) => [
            input.citation,
            ...(input.unitStatement ? [input.unitStatement.citation] : []),
          ]) ?? [])
        : []),
      ...("unsupported" in figure.result && figure.result.unsupported?.quoted
        ? [figure.result.unsupported.quoted]
        : []),
    ]),
    ...(part.remainder && "evidence" in part.remainder
      ? [
          ...(part.remainder.evidence ? [part.remainder.evidence] : []),
          ...(part.remainder.unsupported?.quoted ? [part.remainder.unsupported.quoted] : []),
          ...(part.remainder.calculation?.figure.inputs.flatMap((input) => [
            input.citation,
            ...(input.unitStatement ? [input.unitStatement.citation] : []),
          ]) ?? []),
        ]
      : []),
  ];
}

function terminalJudgment(result: ClaimPartJudgment): ClaimJudgment {
  return result.verdict === "checking"
    ? {
        verdict: "not-checked",
        reason: "malformed",
        detail: null,
        versions: result.versions,
        excluded: result.excluded,
      }
    : result;
}

function judgmentMetadata(result: ClaimPartJudgment) {
  return {
    ...(result.id !== undefined && { id: result.id }),
    ...(result.request !== undefined && { request: result.request }),
    ...(result.action !== undefined && { action: result.action }),
    ...(result.text !== undefined && { text: result.text }),
    ...(result.scope !== undefined && { scope: result.scope }),
    ...(result.checkedAt !== undefined && { checkedAt: result.checkedAt }),
    ...(result.providerId !== undefined && { providerId: result.providerId }),
    ...(result.modelId !== undefined && { modelId: result.modelId }),
  };
}

function judgmentOn(result: ClaimPartJudgment, basis: ClaimCheckBasis): ClaimPartJudgment {
  return {
    ...result,
    id: result.id === undefined ? basis.id : result.id,
    request: result.request === undefined ? basis.request : result.request,
    action: result.action === undefined ? basis.action : result.action,
    text: result.text === undefined ? basis.text : result.text,
    scope: result.scope === undefined ? basis.scope : result.scope,
    checkedAt: result.checkedAt === undefined ? basis.checkedAt : result.checkedAt,
    providerId: result.providerId === undefined ? basis.providerId : result.providerId,
    modelId: result.modelId === undefined ? basis.modelId : result.modelId,
  };
}

function storedJudgment(basis: ClaimCheckBasis, result: ClaimPartJudgment): ClaimCheckBasis {
  const {
    kept: _kept,
    parts: _parts,
    readDocuments: _read,
    correction: _correction,
    detailDocumentId: _detailDoc,
    ...old
  } = basis;
  const common = {
    ...old,
    ...judgmentMetadata(result),
    versions: result.versions,
    excluded: result.excluded,
    ...(result.verdict !== "checking" &&
      result.readDocuments !== undefined && { readDocuments: result.readDocuments }),
    ...(result.kept && { kept: true as const }),
  };
  return result.verdict === "checking" || result.verdict === "not-checked"
    ? {
        ...common,
        state: result.verdict,
        reason: result.verdict === "not-checked" ? result.reason : null,
        detail: result.verdict === "not-checked" ? result.detail : null,
        ...(result.verdict === "not-checked" &&
          result.detailDocumentId && { detailDocumentId: result.detailDocumentId }),
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
      }
    : {
        ...common,
        state: result.verdict,
        reason: null,
        detail: null,
        evidence: result.evidence,
        ...(result.correction && { correction: result.correction }),
        says: result.says,
        unsupported: result.unsupported,
        calculation: result.calculation,
        citedCaseUnchecked: result.citedCaseUnchecked,
        citedCaseFound: result.citedCaseFound,
      };
}

export function checkWithParts(
  check: ClaimCheckAttributes,
  parts: readonly ClaimCheckPart[],
): ClaimCheckAttributes {
  const kept = boundedCheckParts(parts);
  const projected = resultFromParts(kept);
  const pending = kept.some(
    (part) =>
      part.verdict === "checking" ||
      part.figures?.some((figure) => figure.result.verdict === "checking") ||
      part.remainder?.verdict === "checking",
  );
  const stored = (pending ? [...kept] : (projected.parts ?? [])).map((part) => ({
    ...part,
    // A part with no model of its own was judged by the check that wrote this one.
    checkedAt: part.checkedAt ?? check.checkedAt,
    providerId: part.providerId === undefined ? check.providerId : part.providerId,
    modelId: part.modelId === undefined ? check.modelId : part.modelId,
    ...(part.figures && {
      figures: part.figures.map((figure) => ({
        ...figure,
        result: judgmentOn(figure.result, { ...check, id: figure.id }),
      })),
    }),
    ...(part.remainder && {
      remainder: judgmentOn(part.remainder, { ...check, id: `${check.id}:remainder` }),
    }),
  }));
  const { figures: _figures, remainder: _remainder, ...basis } = check;
  const parent = storedJudgment(
    basis,
    pending
      ? { verdict: "checking", versions: projected.versions, excluded: projected.excluded }
      : projected,
  );
  // What a figure's own data adds back to a part's receipts is bounded too (#2220).
  const boundedStored = (stored: ClaimCheckAttributes): ClaimCheckAttributes => ({
    ...boundedCheck(stored),
    parts: boundedCheckParts(stored.parts ?? []),
  });
  const native = stored.flatMap((part) => part.figures ?? []);
  if (native.length === 0) return boundedStored({ ...parent, parts: stored });
  const figures = native.map((figure) => {
    const { result: _result, ...finding } = figure;
    return { ...finding, ...storedJudgment({ ...basis, id: figure.id }, figure.result) };
  });
  const remainderPending = stored.some(
    (part) =>
      part.kind === "fact" &&
      (part.figures?.length ? part.remainder?.verdict === "checking" : part.verdict === "checking"),
  );
  const remainderOwners = stored.flatMap((part): (ClaimPartJudgment | null)[] =>
    part.kind !== "fact"
      ? []
      : part.figures?.length
        ? part.remainder
          ? [part.remainder]
          : []
        : [null],
  );
  const remainderMetadata =
    remainderOwners.length === 1 && remainderOwners[0] ? judgmentMetadata(remainderOwners[0]) : {};
  return boundedStored({
    ...parent,
    parts: stored,
    figures,
    ...(projected.remainder !== undefined && {
      remainder: remainderPending
        ? storedJudgment(
            { ...basis, id: `${basis.id}:remainder` },
            { verdict: "checking", versions: projected.versions, excluded: projected.excluded },
          )
        : projected.remainder === null
          ? null
          : storedJudgment(
              { ...basis, id: `${basis.id}:remainder` },
              { ...projected.remainder, ...remainderMetadata },
            ),
    }),
  });
}

export function keepCheckAsView(
  check: ClaimCheckAttributes,
  ids?: ReadonlySet<string>,
): ClaimCheckAttributes {
  if (!check.parts)
    return ids
      ? {
          ...check,
          ...(check.figures && {
            figures: check.figures.map((figure) =>
              ids.has(figure.id) ? { ...figure, kept: true } : figure,
            ),
          }),
        }
      : { ...check, kept: true };
  const whole = ids === undefined || check.kept === true;
  const parts = check.parts.map((part) => ({
    ...part,
    ...(whole && part.verdict !== null && { kept: true as const }),
    ...(part.figures && {
      figures: part.figures.map((figure) =>
        whole || ids?.has(figure.id)
          ? { ...figure, result: { ...figure.result, kept: true as const } }
          : figure,
      ),
    }),
    ...(whole && part.remainder && { remainder: { ...part.remainder, kept: true as const } }),
  }));
  return checkWithParts(check, parts);
}
