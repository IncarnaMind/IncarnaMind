export const messages = {
  "error.question.analyseChoice": "Whether a Question may analyse data must be true or false.",
  "error.question.answer": "That isn’t an answer this question takes.",
  "error.question.empty": "Write the Question before asking it.",
  "error.question.folderInFront": "The Folder in front must be a Folder’s id, or null for none.",
  "error.question.model": "That model can’t be used. Choose another model.",
  "error.question.notInMind": "That Question isn’t in this note.",
  "error.question.onScreen": "IncarnaMind couldn’t tell which Documents are open. Ask again.",
  "error.question.quotes":
    "IncarnaMind couldn’t read the words you selected to ask about. Select them again.",
  "error.question.quotes.tooMany":
    "A Question can be about {count} selections at most. Remove some, then ask again.",
} as const satisfies Record<string, string>;
