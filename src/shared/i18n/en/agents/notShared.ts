export const messages = {
  // Told with a result that can read as "nothing is there" (#3544): it names nothing outside.
  "agents.notShared":
    "The User has more in IncarnaMind than is shared with you. If what they asked about isn’t here, tell them they can share more with you in Settings → AI.",
} as const satisfies Record<string, string>;
