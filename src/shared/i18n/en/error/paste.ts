export const messages = {
  "error.paste.conversationGone":
    "The pasted text wasn’t saved: this conversation has been deleted.",
  "error.paste.noteGone": "The pasted text wasn’t saved: this note has been deleted.",
} as const satisfies Record<string, string>;
