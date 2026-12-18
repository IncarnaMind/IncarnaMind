export const messages = {
  "tagging.automatic": "Automatic",
  "tagging.automatic.switch": "Tag and sort new Documents automatically",
  "tagging.cost.estimate": "{cost} per 100 Documents",
  "tagging.decision.auto": "Tev1 and Clef-Flash, picked per Document",
  "tagging.model": "Model for tagging",
  "tagging.problem.cut-short":
    "Couldn’t tag: the AI model’s reply reached its length limit and was cut short.",
  "tagging.problem.data-retention":
    "Couldn’t tag: your organization turned off the data retention this AI model needs. Choose another in Settings.",
} as const satisfies Record<string, string>;
