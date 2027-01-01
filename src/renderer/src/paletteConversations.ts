import type { ConversationMatch, Mind, NoteConversationMatch } from "../../core/api";
import { mindName } from "../../shared/naming";
import { conversationRows } from "./conversationRows";
import { conversationLabel } from "./conversations";
import { core } from "./core";
import type { Translate } from "./objects";
import type { PaletteGroup, PaletteItem } from "./palette";

/** What the core finds in the conversations: Notes' own, then the assistant's from earlier versions. */
export async function searchSaid(
  text: string,
): Promise<(NoteConversationMatch | ConversationMatch)[]> {
  const [inNotes, earlier] = await Promise.all([
    core.searchNoteConversations(text),
    core.searchConversations(text),
  ]);
  return [...inNotes, ...earlier];
}

function inNoteItem(
  match: NoteConversationMatch,
  minds: readonly Mind[],
  t: Translate,
): PaletteItem[] {
  const [row] = conversationRows([match.conversation], minds, t("noteColumn.title"));
  if (!row) return [];
  const mind = minds.find((each) => each.id === row.mindId);
  const note = mind ? mindName(mind).trim() : "";
  return [
    {
      kind: "said",
      key: `said:${row.conversation.id}`,
      conversationId: row.conversation.id,
      answerId: null,
      inNote: { mindId: row.mindId, conversation: row.conversation, turnId: match.turnId },
      name: row.name,
      meta: note === row.name ? "" : note,
      excerpt: match.excerpt,
      highlights: match.highlights,
    },
  ];
}

/** "In your conversations": the conversations whose words hold those typed, with the place that does. */
export function conversationTextGroup(
  found: readonly (NoteConversationMatch | ConversationMatch)[],
  minds: readonly Mind[],
  t: Translate,
): PaletteGroup[] {
  const items = found.flatMap((match): PaletteItem[] => {
    if (!("messages" in match)) return inNoteItem(match, minds, t);
    const { conversation, messages } = match;
    const [message] = messages;
    if (!message) return [];
    return [
      {
        kind: "said",
        key: `said:${conversation.id}`,
        conversationId: conversation.id,
        answerId: message.kind === "answer" ? message.messageId : null,
        name: conversationLabel(conversation),
        meta: "",
        excerpt: message.excerpt,
        highlights: message.highlights,
      },
    ];
  });
  return items.length > 0 ? [{ id: "conversationText", items }] : [];
}
