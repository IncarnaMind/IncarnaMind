export const messages = {
  "error.library.autoNotLocal": "Automatic classification must run on this computer.",
  "error.library.cantPropose":
    "The model Organize uses can’t name Folders. Make a Folder first, or connect your AI.",
  "error.library.classifierModel": "Choose a connected provider and a model.",
  "error.library.flow": "That isn’t a Tagging, Organize or page-image flow.",
  "error.library.localModelMissing": "Enter the local server and decision model.",
  "error.library.noClassifier": "Choose a classification model first.",
  "error.library.noFolders": "Create or choose Folders first.",
  "error.library.ollamaNotLocal": "The Ollama decision model must run on this computer.",
  "error.library.projectUndo":
    "Couldn’t undo: their earlier Folders aren’t known. Move them back yourself.",
  "error.library.scanImagesOff":
    "No text in this scan, and its page images aren’t sent to {service}. Allow them to sort it.",
} as const satisfies Record<string, string>;
