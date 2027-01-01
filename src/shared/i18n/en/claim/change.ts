export const messages = {
  "claim.change.dropDown": "This answer is a drop-down. Choose it in Word.",
  "claim.change.offList": "This cell takes only the values in its list.",
  "claim.change.inside":
    "This would remove a Citation or a worked-out figure. Ask your AI to fix the sentence.",
  "claim.change.title": "Suggested change",
  "claim.change.underReview":
    "A change waiting for you covers these words. Accept or reject it first.",
} as const satisfies Record<string, string>;
