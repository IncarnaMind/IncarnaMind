export const messages = {
  "agents.check.scaleSlip.again":
    "{said} in the sentence is {saidValue}; {stated} in its quote, or in your explanation, is {statedValue}. Read both again, with any scale a table’s heading states, and report this sentence again.",
  "agents.check.scaleSlip.ended": "Sentence {n} is not checked: its quote gives another amount.",
  "agents.check.scaleSlip.stays":
    "{said} in the sentence is still {saidValue}, and {stated} in its quote {statedValue}, so the quote can’t support it. Report what the quote says of it, cite words that do give {said}, or give the working it is worked out by.",
} as const satisfies Record<string, string>;
