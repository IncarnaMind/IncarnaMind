export const messages = {
  "export.pack.caption":
    "The pages this note cites. Each quote is highlighted and numbered as its Citation is in the note.",
  "export.pack.column.citation": "Citation",
  "export.pack.column.page": "Page",
  "export.pack.column.source": "Document and Location",
  "export.pack.empty": "No Citations yet, so no cited pages to export.",
  "export.pack.fileName": "{name} - source pack",
  "export.pack.noPage": "This page wasn’t saved when it was cited, so only the quotes are shown.",
  "export.pack.notFound": "{number} · Quote not found on this page: “{quote}”",
  "export.pack.picture": "Cited page: {source}",
} as const satisfies Record<string, string>;
