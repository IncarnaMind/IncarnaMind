/**
 * Suggest as I write (#282), the window's side: what a pause asks the core
 * (`suggestNext`, with the Note's Search scope) and the words a suggestion shows.
 */
import type { Suggestion } from "../../core/api";
import { citedSpeakers, withShownName } from "../../shared/citations";
import { type MessageKey, type MessageParams, translate } from "../../shared/i18n";
import { citationLocation, formatLocation } from "../../shared/locations";
import { composerScope, useComposer } from "./composer";
import { core } from "./core";
import { useAppStore } from "./store";

const t = (key: MessageKey, params?: MessageParams) =>
  translate(useAppStore.getState().settings?.language ?? "en", key, params);

/** The words a suggestion shows: its label for screen readers, its marker's tooltip, its key. */
export function describeSuggestion(suggestion: Suggestion) {
  const { documents } = useAppStore.getState();
  const { documentName, quote } = withShownName(suggestion.citation, documents);
  const location = citationLocation(suggestion.citation);
  return {
    label: t("suggestion.label", { text: suggestion.text }),
    citation: location
      ? t("suggestion.citation", {
          document: documentName,
          location: formatLocation(location, t, {
            speakers: citedSpeakers(suggestion.citation, documents),
          }),
          quote,
        })
      : t("suggestion.citationNoLocation", { document: documentName, quote }),
    key: t("suggestion.key"),
  };
}

/** At a pause at the end of a paragraph in a Mind, with suggestions on: a suggestion, or null. */
export async function askForSuggestion(
  mindId: string,
  request: { requestId: string; paragraph: string; blockId?: string },
): Promise<Suggestion | null> {
  const { settings, minds } = useAppStore.getState();
  if (!settings?.user.suggestWhileWriting) return null;
  const folderId = minds.find((mind) => mind.id === mindId)?.folderId ?? null;
  const scope = composerScope(useComposer.getState().draft(mindId), folderId);
  const outcome = await core.suggestNext({ ...request, mindId, scope });
  return outcome.kind === "suggestion" ? outcome.suggestion : null;
}
