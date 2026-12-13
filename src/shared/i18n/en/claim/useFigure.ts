export const messages = {
  "claim.useFigure": "Use {figure}",
  "claim.useFigure.command": "Use the calculated figure",
  "claim.useFigure.done": "Changed to {figure}",
  "claim.useFigure.moved":
    "Nothing was changed: the sentence isn’t where its check marked it. Check it again.",
} as const satisfies Record<string, string>;
