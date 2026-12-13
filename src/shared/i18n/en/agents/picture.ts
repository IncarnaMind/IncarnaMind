export const messages = {
  // A picture or chart an outside agent wrote that isn't in its note (#3413): the note's line
  // about it, and the reason, which the agent is told too.
  "agents.picture.notAdded": "Picture not added: {reason}.",
  "agents.picture.notAddedNamed": "Picture “{name}” not added: {reason}.",
  "agents.picture.refused.network":
    "a note loads nothing from the internet: give it as a file on this computer or as a data: URL",
  "agents.picture.refused.own-line": "a picture goes on a line of its own",
  "agents.picture.refused.svg": "its SVG couldn’t be drawn as a picture",
  "agents.picture.refused.too-large":
    "it is larger than {max} MB, the most a picture in a note may be",
  "agents.picture.refused.too-many": "one call adds at most {max} pictures",
  "agents.picture.refused.type": "it isn’t a PNG, JPEG, GIF, WebP or SVG picture",
  "agents.picture.refused.unreadable":
    "its file can’t be read (a file named by its full path, never a link, a folder or a device)",
  "agents.picture.refused.where": "give it by its full path on this computer, or as a data: URL",
} as const satisfies Record<string, string>;
