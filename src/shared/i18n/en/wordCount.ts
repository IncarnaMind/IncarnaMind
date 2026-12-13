export const messages = {
  "wordCount.basis.characters": "Characters, with spaces",
  "wordCount.basis.charactersNoSpaces": "Characters, no spaces",
  "wordCount.basis.words": "Words (Chinese by character)",
  "wordCount.menu": "Word count",
  "wordCount.progress": "{percent}% of the target",
  "wordCount.rule":
    "Counts English words and Chinese and Japanese characters, not Citation markers or Questions.",
  "wordCount.scope": "Counts the selection while text is selected, otherwise the whole note.",
  "wordCount.selected": "{selected} of {total} {unit}",
  "wordCount.target": "{count} / {target} {unit}",
  "wordCount.target.invalid": "Enter a number, like 8,000 or 3万.",
  "wordCount.target.label": "Target",
  "wordCount.target.placeholder": "e.g. 8,000",
  "wordCount.target.remove": "Remove target",
  "wordCount.target.set": "Set",
  "wordCount.total": "{count} {unit}",
  "wordCount.unit.characters": "characters",
  "wordCount.unit.characters.one": "character",

  "wordCount.unit.words": "words",
  "wordCount.unit.words.one": "word",
} as const satisfies Record<string, string>;
