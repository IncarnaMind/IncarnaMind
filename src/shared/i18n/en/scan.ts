export const messages = {
  "scan.images.allow": "Allow page images",
  "scan.model.downloading": "Downloading text recognition: {downloaded} of {total} MB",
  "scan.model.failed":
    "Couldn’t download text recognition: {reason}. Scans can’t be read until then.",
  "scan.model.loadFailed": "The text recognition model couldn’t start on this computer.",
} as const satisfies Record<string, string>;
