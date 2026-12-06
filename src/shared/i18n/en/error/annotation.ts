export const messages = {
  "error.annotation.collect": "Choose a Document, a Folder or a color to collect.",
  "error.annotation.colour": "That isn’t one of the highlight colors.",
  "error.annotation.edit": "A note or a color is needed.",
  "error.annotation.needed": "Choose a highlight.",
  "error.annotation.notFound": "That highlight is gone.",
  "error.annotation.notSaved": "The highlight couldn’t be saved.",
  "error.annotation.note.text": "A note is text.",
  "error.annotation.note.tooLong": "A note holds at most {count} characters.",
  "error.annotation.refused":
    "That text can’t be highlighted: the Document doesn’t have it where it was selected.",
  "error.annotation.refused.noText":
    "That text can’t be highlighted: the Document has no text there to check.",
  "error.annotation.refused.pages":
    "That text can’t be highlighted: a highlight covers two pages at most.",
  "error.annotation.refused.places":
    "That text can’t be highlighted: it is in several places in the Document.",
  "error.annotation.search": "A search needs words.",
} as const satisfies Record<string, string>;
