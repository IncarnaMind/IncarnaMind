import type { ClosestMatch, Mind } from "../../core/api";
import type { Translate } from "./objects";
import {
  documentTextGroup,
  type Findings,
  meetingTextItems,
  type NamedDocument,
  noteGroup,
  type PaletteGroup,
  type PaletteItem,
} from "./palette";
import { refKey } from "./selectionModel";

const SHOWN = 5;

/** Whether nothing the User keeps holds every word typed; an action that does is no such thing. */
export const nothingHolds = (groups: readonly PaletteGroup[]): boolean =>
  groups.every((group) => group.id === "actions");

/** "Closest matches": the Documents, meetings and Notes that hold the most of the words typed. */
export function closestGroup(
  found: readonly ClosestMatch[],
  minds: readonly Mind[],
  documents: readonly NamedDocument[],
  objects: Findings,
  t: Translate,
  folders: ReadonlyMap<string, string>,
): PaletteGroup[] {
  const byName = new Map(
    objects.kinds.flatMap((kind) => kind.objects.map((object) => [refKey(object.ref), object])),
  );
  const named = (kind: "document" | "mind", id: string): PaletteItem[] => {
    const key = refKey({ kind, id });
    const object = byName.get(key);
    return object ? [{ ...object, kind: "object", key, ranges: [] }] : [];
  };
  const items = found.flatMap((match): PaletteItem[] => {
    if (match.kind === "note") {
      if (!match.found) return named("mind", match.mindId);
      return noteGroup([match.found], minds, t).flatMap((group) => group.items);
    }
    if (!match.found) return named("document", match.documentId);
    const said = meetingTextItems([match.found], documents, minds, t);
    if (said.length > 0) return said;
    return documentTextGroup([match.found], documents, t, folders).flatMap((group) => group.items);
  });
  return items.length > 0 ? [{ id: "closest", items: items.slice(0, SHOWN) }] : [];
}
