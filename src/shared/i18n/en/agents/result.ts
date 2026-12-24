export const messages = {
  "agents.result.changeBox":
    "No change was kept for sentence {sentences}: its answer is the box that is ticked, which no other words change. If its explanation doesn’t say which box is right, report it again with the same verdict and one that does.",
  "agents.result.changeNotOneCell":
    "No change was kept for sentence {sentences}: it is a table row, and its words to replace aren’t those of one cell. To give one, report that row again with the same verdict and replace copied exactly from one cell, without its column heading: the whole cell where its words are short.",
  "agents.result.shortened": "Shortened {fields} to fit the result size limit. {where}",
  "agents.result.whereApp": "See the full item in IncarnaMind.",
  "agents.result.whereCanvas": "Read the full Canvas with read_canvas or see it in IncarnaMind.",
  "agents.result.whereDocument":
    "Read the full Document with read_passages or read_deck, or open it in IncarnaMind.",
  "agents.result.whereNote":
    "Read the full note with read_mind or see the full name in IncarnaMind.",
} as const satisfies Record<string, string>;
