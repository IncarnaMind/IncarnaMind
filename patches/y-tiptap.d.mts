export interface Parts {
  format: string;
  attributesToMarks: string;
  marksToAttributes: string;
  recoverSelectionEndpoint: string;
  isMisresolvedAfterStructuralChange: string;
  hasDeletedYjsAncestor: string;
}
export const VERSION: string;
export const LIBRARY_ATTRIBUTES_TO_MARKS: string;
export const LIBRARY_UNDO_APPLY: string;
export const PATCHED_UNDO_APPLY: string;
export const LIBRARY_UNDO_VIEW: string;
export const PATCHED_UNDO_VIEW: string;
export function libraryRestoreSelection(y: string): string;
export function patchedRestoreSelection(y: string, sel: string): string;
export function libraryCreateSafeNodeSelection(ns: string, ts: string): string;
export function patchedCreateSafeNodeSelection(ns: string, ts: string): string;
export const LIBRARY_RECOVER_SELECTION_ENDPOINT: string;
export const LIBRARY_IS_MISRESOLVED_AFTER_STRUCTURAL_CHANGE: string;
export const LIBRARY_REBUILD: string;
export const PATCHED_REBUILD: string;
export const LIBRARY_FORCE_RERENDER: string;
export const PATCHED_FORCE_RERENDER: string;
export function libraryUpdateYText(diff: string): string;
export function patchedUpdateYText(diff: string, helpers: string): string;
export function libraryMarksToAttributes(map: string): string;
export function libraryIsMisresolvedTextPosition(y: string): string;
export function patchedIsMisresolvedTextPosition(y: string, helper: string): string;
export function helpersOf(source: string): string;
export function partsOf(formatSource: string, marksSource: string, selectionSource: string): Parts;
export function replacementsOf(
  parts: Parts,
): { name: string; issue: string; variants: { library: string; ours: string }[] }[];
export function patchBuild(
  text: string,
  parts: Parts,
): { status: "already" | "patched"; text: string };
