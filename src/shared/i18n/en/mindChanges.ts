export const messages = {
  "mindChanges.count.paragraphs": "{count} paragraphs",
  "mindChanges.count.paragraphs.one": "1 paragraph",
  "mindChanges.count.tables": "{count} tables",
  "mindChanges.count.tables.one": "a table",
  "mindChanges.missingNumberRefused.one":
    "· 1 change wasn’t made: it left out [number missing] without calculating the figure",
} as const satisfies Record<string, string>;
