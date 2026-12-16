import type { NoteActionLibrary } from "../../../../core/api";
import type { MessageKey, MessageParams } from "../../../../shared/i18n";
import { visible } from "../../visibleText";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** Plain Library wording for an in-folder search or listing step (#4392), never showing paths. */
export function libraryLookText(
  library: NoteActionLibrary,
  tense: "did" | "doing" | "didnt",
  t: Translate,
): string {
  if (tense === "didnt") {
    return t(
      library.kind === "folder" || library.kind === "library"
        ? "ownAsk.didnt.list.any"
        : "ownAsk.didnt.find.any",
    );
  }
  const verb = tense === "doing" ? "doing" : "did";
  if (library.kind === "library") return t(`noteAsk.${verb}.list_sorting`);
  if (library.kind === "folder") {
    return t(`noteAsk.${verb}.list_folder`, { folder: visible(library.name) });
  }
  if (library.kind === "document") {
    const name = visible(library.name);
    const query = library.query ? visible(library.query) : "";
    return query !== ""
      ? t(`noteAsk.${verb}.search.document`, { name, query })
      : t(`noteAsk.${verb}.search.document.any`, { name });
  }
  const query = library.query ? visible(library.query) : "";
  return query !== ""
    ? t(`noteAsk.${verb}.search`, { summary: query })
    : t(`noteAsk.${verb}.search.any`);
}
