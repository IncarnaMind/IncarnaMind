export const messages = {
  "export.rewritten.added": "Added {count} check comments to “{name}”",
  "export.rewritten.added.one": "Added 1 check comment to “{name}”",
  "export.rewritten.copy":
    "Added {count} check comments to a copy, “{name}”: “{changed}” changed after saving",
  "export.rewritten.copy.one":
    "Added 1 check comment to a copy, “{name}”: “{changed}” changed after saving",
  "export.rewritten.removed": "Removed the check comments from “{name}”",
  "export.rewritten.tracked": "“{name}” shows your edits as tracked changes",
  "export.rewritten.untracked": "“{name}” shows your edits as plain text",
} as const satisfies Record<string, string>;
