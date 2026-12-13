export const messages = {
  "claim.properties.author": "Author {author}",
  "claim.properties.computerOnly":
    "Only this computer’s date is known: {date}. Copying or downloading a file changes it.",
  "claim.properties.created": "Created {date} (the file’s own date)",
  "claim.properties.modified": "Modified {date} (the file’s own date)",
  "claim.properties.name": "File name “{name}”",
  "claim.properties.row": "Properties of “{document}”: {property}",
  "claim.properties.size": "Size {size}",
} as const satisfies Record<string, string>;
