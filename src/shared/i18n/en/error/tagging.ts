export const messages = {
  "error.tagging.cloudPaused": "Cloud tagging paused: “Keep everything on this computer” is on.",
  "error.tagging.decisionAccountMissing": "Enter your {provider} account details to sort with it.",
  "error.tagging.decisionKeyMissing": "Add your {provider} key to sort with it.",
  "error.tagging.installModel":
    "Install {model} in Ollama, then classify again, or select a model manually.",
  "error.tagging.jevKeyUnreadable": "The Jev key can’t be read on this device.",
  "error.tagging.jevNotSetUp": "Jev isn’t set up.",
  "error.tagging.needsMemory":
    "Clef-Flash needs more memory for this PDF. Close other models and retry.",
  "error.tagging.needsPageImages":
    "This scan needs Clef-Flash. Install it in Ollama, then try again.",
  "error.tagging.noModel": "Choose a classification model.",
  "error.tagging.place": "Choose where to tag with AI: a Folder, or Not in a Folder.",
  "error.tagging.startOllama": "Start Ollama to use automatic local classification.",
} as const satisfies Record<string, string>;
