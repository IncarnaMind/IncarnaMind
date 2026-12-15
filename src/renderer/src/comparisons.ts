/**
 * Compare Documents (#98), the window's side: the start sheet each Mind may
 * have open (its Documents, Questions and what else the table should show,
 * kept until it is made or closed), the comparison tables being filled, the
 * one table filling the card (Expand), and why a table couldn't be made or
 * filled, by Mind or table, until the next try.
 */
import { create } from "zustand";
import type {
  ChatModelChoice,
  ComparisonFillRequest,
  ComparisonResult,
  ComparisonStopRequest,
  Document,
  RunEstimate,
} from "../../core/api";
import { comparisonQuestionsOf, MAX_COMPARISON_DOCUMENTS } from "../../shared/comparisons";
import { leftOutOfEvidence } from "../../shared/evidence";
import { clientId } from "./clientId";
import { startingChecks } from "./compareScope";
import { cancelCellCardOpen } from "./comparisonCellState";
import { useComparisonColumns } from "./comparisonColumnState";
import { core } from "./core";
import { currentMindIdOf } from "./layoutSlice";
import { isListedDocument } from "./meetingTranscript";
import { flushMindUpdates } from "./mindCopies";
import type { ObjectRef } from "./objects";
import { selectedOn } from "./selection";
import { useAppStore } from "./store";

// "all" and "selected" never clash with a Folder's id, which is a UUID.
export type SheetSource = string | "all" | "selected";

/** A column the sheet makes: its Question, and the heading a table's column came with (#1839). */
export interface SheetQuestion {
  text: string;
  label?: string;
}

export interface CompareSheet {
  /** The Block the table goes after (where the cursor was); null: the Mind's end. */
  afterBlockId: string | null;
  source: SheetSource;
  selected: readonly string[];
  /** The Documents ticked, by id. */
  checked: readonly string[];
  questions: readonly SheetQuestion[];
  instruction: string;
  /** Asking the core: the button waits, and a second press does nothing. */
  making: boolean;
}

/** Why nothing was made or filled: the model can't be used yet, or the User didn't allow sending to it. */
export type StartProblem = Exclude<ComparisonResult, { started: true }>;

interface ComparisonsStore {
  /** The open start sheets, by Mind. */
  sheets: Readonly<Record<string, CompareSheet>>;
  /** The tables whose cells are being filled, by id. */
  filling: ReadonlySet<string>;
  /** The table filling the card, if any. */
  expanded: string | null;
  /** Why a sheet's table, or a table's cells, couldn't be started: by Mind, or by table. */
  problems: Readonly<Record<string, StartProblem>>;
}

export const useComparisons = create<ComparisonsStore>()(() => ({
  sheets: {},
  filling: new Set(),
  expanded: null,
  problems: {},
}));

const report = (error: unknown) => useAppStore.getState().reportError(error);

const setProblem = (key: string, problem: StartProblem | null) =>
  useComparisons.setState((state) => {
    const { [key]: _old, ...rest } = state.problems;
    return { problems: problem ? { ...rest, [key]: problem } : rest };
  });

/** A problem about what the model can do goes, once the User has set one up. */
export const clearCompareProblem = (mindId: string): void => setProblem(mindId, null);

/** Opens a Mind's start sheet, its Documents those of `source` ticked, or keeps the one open. */
export function openCompareSheet(
  mindId: string,
  {
    afterBlockId,
    source,
    selected,
    documentIds,
    questions,
  }: {
    afterBlockId: string | null;
    source: SheetSource;
    selected: readonly string[];
    documentIds: readonly string[];
    /** Columns another table's came with (#1839): the sheet starts with these instead of none. */
    questions?: readonly SheetQuestion[];
  },
): void {
  useComparisons.setState((state) => {
    const open = state.sheets[mindId];
    const sheet: CompareSheet = open
      ? {
          ...open,
          afterBlockId: afterBlockId ?? open.afterBlockId,
          ...(questions && { questions }),
        }
      : {
          afterBlockId,
          source,
          selected,
          checked: documentIds,
          questions: questions ?? [],
          instruction: "",
          making: false,
        };
    return { sheets: { ...state.sheets, [mindId]: sheet } };
  });
  setProblem(mindId, null);
}

/** The Documents a sheet offers: those of its Folder (or every one, or the Library's selection), less those checks leave out (#80) and those kept as own workings. */
export function sheetDocuments(source: SheetSource, selected: readonly string[] = []): Document[] {
  const { documents, library, settings } = useAppStore.getState();
  const folderOf = new Map(library?.assignments.map((each) => [each.documentId, each.groupId]));
  const chosen = new Set(selected);
  const inSource = (document: Document) =>
    source === "all" ||
    (source === "selected" ? chosen.has(document.id) : folderOf.get(document.id) === source);
  return documents.filter(
    (document) =>
      isListedDocument(document) &&
      inSource(document) &&
      !document.notCited &&
      !leftOutOfEvidence(document, settings, library),
  );
}

export const documentIdsIn = (refs: readonly ObjectRef[]): string[] =>
  refs.filter((ref) => ref.kind === "document").map((ref) => ref.id);

const librarySelection = () => documentIdsIn(selectedOn("library"));

// The Library's selection is the User's own choice, so it comes ticked whole; any other source starts with a few Documents or none.
function startingIds(source: SheetSource, offered: Document[]): string[] {
  const ticked = source === "selected" ? offered : startingChecks(offered);
  return ticked.slice(0, MAX_COMPARISON_DOCUMENTS).map((document) => document.id);
}

/**
 * Compare Documents… (⌘K, "/", the + menu): opens the sheet in `mindId`, or
 * in the Mind in front, or in a new Mind when none is, its table to go after
 * `afterBlockId`.
 */
export async function startCompareDocuments(
  mindId: string | null,
  afterBlockId: string | null,
  /** The columns another table's came with (#1839): the sheet starts with these. */
  questions?: readonly SheetQuestion[],
): Promise<void> {
  const store = useAppStore.getState();
  let target = mindId ?? currentMindIdOf(store.layout);
  if (!target) {
    await store.createMind();
    target = currentMindIdOf(useAppStore.getState().layout);
  }
  if (!target) return;
  const selected = librarySelection();
  const folderId = useAppStore.getState().minds.find((mind) => mind.id === target)?.folderId;
  const source: SheetSource =
    sheetDocuments("selected", selected).length > 0 ? "selected" : (folderId ?? "all");
  openCompareSheet(target, {
    afterBlockId,
    source,
    selected,
    documentIds: startingIds(source, sheetDocuments(source, selected)),
    ...(questions && { questions }),
  });
}

export function startCompareWithColumns(
  mindId: string,
  afterBlockId: string,
  attrs: Record<string, unknown>,
): Promise<void> {
  const questions = comparisonQuestionsOf(attrs).map((question) => ({
    text: question.text,
    ...(question.label && { label: question.label }),
  }));
  return startCompareDocuments(mindId, afterBlockId, questions);
}

export function chooseCompareSource(mindId: string, source: SheetSource): void {
  const open = useComparisons.getState().sheets[mindId];
  if (!open) return;
  const selected = source === "selected" ? librarySelection() : open.selected;
  updateCompareSheet(mindId, {
    source,
    selected,
    checked: startingIds(source, sheetDocuments(source, selected)),
  });
}

export function updateCompareSheet(mindId: string, change: Partial<CompareSheet>): void {
  useComparisons.setState((state) => {
    const open = state.sheets[mindId];
    return open ? { sheets: { ...state.sheets, [mindId]: { ...open, ...change } } } : {};
  });
}

export function closeCompareSheet(mindId: string): void {
  useComparisons.setState((state) => {
    const { [mindId]: _closed, ...sheets } = state.sheets;
    return { sheets };
  });
  setProblem(mindId, null);
}

/**
 * Makes the table the sheet describes, its rows `documentIds` in the order
 * the sheet lists them: it goes into the Mind as a change to accept and
 * starts filling, and the sheet closes. Resolves with the table's id, or null
 * when it wasn't made (the sheet then says why).
 */
export async function makeComparisonTable(
  mindId: string,
  documentIds: readonly string[],
  model: { providerId: string; modelId: string } | null,
): Promise<string | null> {
  const sheet = useComparisons.getState().sheets[mindId];
  if (!sheet || sheet.making) return null;
  updateCompareSheet(mindId, { making: true });
  setProblem(mindId, null);
  try {
    const result = await core.compareDocuments({
      mindId,
      documentIds: [...documentIds],
      questions: sheet.questions.flatMap((question) => {
        const text = question.text.trim();
        return text ? [{ text, ...(question.label && { label: question.label }) }] : [];
      }),
      instruction: sheet.instruction.trim() || null,
      model,
      afterBlockId: sheet.afterBlockId,
    });
    if (!result.started) {
      setProblem(mindId, result);
      return null;
    }
    closeCompareSheet(mindId);
    return result.tableId;
  } catch (error) {
    report(error);
    return null;
  } finally {
    updateCompareSheet(mindId, { making: false });
  }
}

/** Estimates the cells a Compare or Add Documents action will fill, using the table's model. */
export function estimateComparisonCells(
  cells: number,
  model: ChatModelChoice | null,
): Promise<RunEstimate | null> {
  return core.estimateRun({ items: cells, ...(model && { model }) }).catch((error: unknown) => {
    console.warn(`Couldn't estimate comparing ${cells} cells; it goes on without one.`, error);
    return null;
  });
}

/** Fills a table's cells that have no Answer: a column just added or reworded alone, or those a fill left. */
export async function fillComparisonTable(ref: ComparisonFillRequest): Promise<void> {
  setProblem(ref.tableId, null);
  try {
    const result = await core.fillComparisonTable(ref);
    if (!result.started) setProblem(ref.tableId, result);
  } catch (error) {
    report(error);
  }
}

export function stopComparisonTable(ref: ComparisonStopRequest): void {
  core.stopComparisonTable(ref).catch(report);
}

export const expandComparisonTable = (tableId: string | null) => {
  cancelCellCardOpen();
  useComparisons.setState({ expanded: tableId });
};

const setFilling = (tableId: string, filling: boolean) =>
  useComparisons.setState((state) => {
    const next = new Set(state.filling);
    if (filling) next.add(tableId);
    else next.delete(tableId);
    return { filling: next };
  });

core.on("comparison.filling", ({ tableId, filling }) => setFilling(tableId, filling));

// A column change is written by the core: every window holds the table's edits, flushes what it
// has for the Mind, and says so; the core writes only once every window has.
core.on("comparison.structure", ({ mindId, tableId, requestId, writing }) => {
  if (!writing) {
    useComparisonColumns.getState().release(tableId, requestId);
    return;
  }
  useComparisonColumns.getState().hold(tableId, requestId);
  const answered = () => void core.acknowledgeComparisonStructure({ requestId, clientId });
  flushMindUpdates(mindId).then(answered, answered);
});

let fillingAsked = false;

/** Once, when the window first draws a table: those a fill was already going on when it opened. */
export function loadFillingComparisons(): void {
  if (fillingAsked) return;
  fillingAsked = true;
  core
    .listFillingComparisons()
    .then((tables) => {
      for (const table of tables) setFilling(table.tableId, true);
    })
    .catch(report);
}
