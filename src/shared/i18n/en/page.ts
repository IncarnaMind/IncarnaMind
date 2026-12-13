export const messages = {
  "page.count.characters": "{count} characters",
  "page.count.characters.one": "1 character",
  "page.count.selected.characters": "{selected} of {count} characters",
  "page.count.selected.words": "{selected} of {count} words",
  "page.count.words": "{count} words",
  "page.count.words.one": "1 word",
  "page.countHidden.command": "Hide word count while writing",
  "page.countShown.command": "Show word count while writing",
  "page.countShown.keywords": "word count characters length target while writing page bottom",
} as const satisfies Record<string, string>;
