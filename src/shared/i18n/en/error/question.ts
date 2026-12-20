export const messages = {
  "error.question.analyseChoice": "Whether a Question may analyse data must be true or false.",
  "error.question.empty": "Write the Question before asking it.",
  "error.question.folderInFront": "The Folder in front must be a Folder’s id, or null for none.",
  "error.question.model": "That model can’t be used. Choose another model.",
} as const satisfies Record<string, string>;
