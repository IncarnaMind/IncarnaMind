import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { create } from "zustand";
import type { MessageKey } from "../../shared/i18n";

/** What the box can read next, as the suggestions word it. */
export type StartersRead =
  | { kind: "documents"; count: number }
  | { kind: "transcript"; writeNotesShown: boolean };

/** Nothing written below its title, if it has one: a Note made with its name is still empty. */
export function nothingWritten(doc: ProseMirrorNode): boolean {
  let written = false;
  doc.forEach((node, _offset, index) => {
    const title = index === 0 && node.type.name === "heading" && node.attrs.level === 1;
    if (!title && !(node.type.name === "paragraph" && node.content.size === 0)) written = true;
  });
  return written === false;
}

/** Over this many Documents, a first request over all of them would be too wide to suggest. */
const MANY_DOCUMENTS = 20;

/** The requests an empty Note offers for what its box can read: fixed words, never a model's. */
export function startersFor(read: StartersRead): readonly MessageKey[] {
  if (read.kind === "transcript") return read.writeNotesShown ? [] : ["noteAsk.starter.meeting"];
  if (read.count === 1)
    return ["noteAsk.starter.document.summary", "noteAsk.starter.document.figures"];
  if (read.count > MANY_DOCUMENTS) return ["noteAsk.starter.documents.about"];
  if (read.count > 1)
    return ["noteAsk.starter.documents.summary", "noteAsk.starter.documents.disagree"];
  return [];
}

/** The Notes whose suggestions went, on this computer: they don't come back after a restart. */
const GONE_KEY = "incarnamind.noteStarters.gone";

function saved(): Record<string, true> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(GONE_KEY) ?? "[]");
    return Array.isArray(ids)
      ? Object.fromEntries(ids.filter((id) => typeof id === "string").map((id) => [id, true]))
      : {};
  } catch {
    return {};
  }
}

export const useStartersGone = create<{ gone: Record<string, true> }>(() => ({ gone: saved() }));

export function rememberStartersGone(mindId: string): void {
  const { gone } = useStartersGone.getState();
  if (gone[mindId]) return;
  const next: Record<string, true> = { ...gone, [mindId]: true };
  useStartersGone.setState({ gone: next });
  try {
    localStorage.setItem(GONE_KEY, JSON.stringify(Object.keys(next)));
  } catch {
    // Storage unavailable: they stay gone until the window closes.
  }
}
