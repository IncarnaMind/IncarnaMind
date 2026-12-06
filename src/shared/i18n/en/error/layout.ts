export const messages = {
  "error.layout.area": "That area of a Document isn’t a rectangle inside its page.",
  "error.layout.conversation": "The assistant shows a conversation, or a New chat.",
  "error.layout.foldedBy": "The assistant can be folded only by you, or for your own AI.",
  "error.layout.quotes": "Those quotes to mark in a Document aren’t a short list of text.",
  "error.layout.sidebarWidth": "The sidebar’s width is a size in pixels.",
  "error.layout.transcriptCue": "Choose a valid time in the transcript.",
  "error.layout.units": "That place in a Document counts from 1.",
  "error.layout.wordPlace": "That place in the Word file isn’t one IncarnaMind can open.",
} as const satisfies Record<string, string>;
