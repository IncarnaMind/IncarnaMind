export const messages = {
  "rerank.form.model": "Model (optional)",
  "rerank.kind.built-in": "On this computer (built-in model)",
  "rerank.kind.cohere": "Cohere",
  "rerank.kind.voyage": "Voyage AI",
  "rerank.settings.body": "Puts the most relevant passages first",
  "rerank.settings.downloading": "Downloading: {downloaded} of {total} MB.",
  "rerank.settings.failed":
    "The model that orders search results couldn’t be downloaded: {reason}.",
  "rerank.settings.keyMissing":
    "No key for {service} on this device, so results aren’t reordered. Enter it again.",
  "rerank.settings.loadFailed":
    "The model that orders search results couldn’t start on this computer.",
  "rerank.settings.notDownloaded": "Downloads once ({total} MB) when there are Documents.",
  "rerank.settings.paused": "Paused: “Keep everything on this computer” is on.",
  "rerank.settings.retry": "Try again",
  "rerank.settings.runsOn": "On this computer · {device}",
  "rerank.settings.sends":
    "Each search and the passages it found, each with its Document’s name, are sent to {service}.",
  "rerank.settings.sentTo": "Sent to {service}",

  "rerank.settings.title": "Best results first",
} as const satisfies Record<string, string>;
