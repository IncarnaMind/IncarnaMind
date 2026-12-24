export const messages = {
  // What an old Answer's Tool calls did (#391).
  "steps.check.checkTheRest": "Check the rest",
  "steps.check.checkTheRest.cancel": "Cancel",
  "steps.check.checkTheRest.go": "Check",
  "steps.live.readDocument.around": "Reading around {passage} in “{document}”…",
  "steps.live.readDocument.opening": "Reading the opening of “{document}”…",
  "steps.live.readDocument.pages": "Reading pages {pages} of “{document}”…",
  "steps.readDocument.around": "Read around {passage} in “{document}”",
  "steps.readDocument.none": "No passages read from “{document}”",
  "steps.readDocument.opening": "Read the opening of “{document}”",
  "steps.readDocument.pages": "Read pages {pages} of “{document}”",
  "steps.scope.more": "{scope} +{count}",
} as const satisfies Record<string, string>;
