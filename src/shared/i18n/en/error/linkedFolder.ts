export const messages = {
  "error.linkedFolder.inData":
    "That’s one of IncarnaMind’s own folders, or inside one. Choose a folder of your own.",
  "error.linkedFolder.keep": "IncarnaMind couldn’t tell which Documents to keep.",
  "error.linkedFolder.notFound": "That Linked folder doesn’t exist or has been removed.",
  "error.linkedFolder.notThis":
    "That folder doesn’t hold “{name}”’s files. Choose the folder that does.",
  "error.linkedFolder.overlaps":
    "That folder overlaps a Linked folder. Choose the one “{name}” is in now.",
  "error.linkedFolder.taken":
    "“{file}” is already in IncarnaMind. Delete it, then locate the folder again.",
} as const satisfies Record<string, string>;
