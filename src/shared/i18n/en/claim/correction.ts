export const messages = {
  "claim.correction": "Change to {wording}",
  "claim.correction.badge": "Correct {count} from the Documents",
  "claim.correction.command": "Change to the Document’s wording",
  "claim.correction.conflict":
    "The newer {newerDocument} says {newerWording}; the {olderDocument} says {olderWording}.",
  "claim.correction.doneMany": "Corrected {count} from the Documents",
} as const satisfies Record<string, string>;
