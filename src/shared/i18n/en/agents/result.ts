export const messages = {
  "agents.result.shortened": "Shortened {fields} to fit the result size limit. {where}",
  "agents.result.whereApp": "See the full item in IncarnaMind.",
  "agents.result.whereCanvas": "Read the full Canvas with read_canvas or see it in IncarnaMind.",
  "agents.result.whereDocument":
    "Read the full Document with read_passages or read_deck, or open it in IncarnaMind.",
  "agents.result.whereNote":
    "Read the full note with read_mind or see the full name in IncarnaMind.",
} as const satisfies Record<string, string>;
