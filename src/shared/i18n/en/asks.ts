export const messages = {
  "asks.call.chose": "You chose: {choice}",
  "asks.call.separator": ", ",
  "asks.call.skipped": "Skipped; went with {choice}",
  "asks.call.skippedNone": "Skipped",
  "asks.call.waiting": "Waiting for your answer below",
  "asks.call.wrote": "“{words}”",
} as const satisfies Record<string, string>;
