export const messages = {
  "export.rewritten.added": "Added {count} check comments to “{name}”",
  "export.rewritten.added.one": "Added 1 check comment to “{name}”",
  "export.rewritten.copy":
    "Added {count} check comments to a copy, “{name}”: “{changed}” changed after saving",
  "export.rewritten.copy.one":
    "Added 1 check comment to a copy, “{name}”: “{changed}” changed after saving",
  "export.rewritten.removed": "Removed the check comments from “{name}”",
} as const satisfies Record<string, string>;
