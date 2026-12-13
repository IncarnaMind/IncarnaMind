export const messages = {
  "embedding.model.downloading": "Downloading the search model: {downloaded} of {total} MB",
  "embedding.model.failed": "The search model couldn’t be downloaded: {reason}.",
  "embedding.model.failure.integrity": "the downloaded file was damaged",
  "embedding.model.failure.network": "check your internet connection",
  "embedding.model.failure.storage": "it couldn’t be saved to the data folder",
  "embedding.model.loadFailed": "The search model couldn’t start on this computer.",
  "embedding.model.note":
    "Downloaded once. Documents are searched on this computer: nothing of yours is sent.",
  "embedding.status.embedding": "Embedding… {percent}%",

  "embedding.status.waiting": "Waiting for the model",
} as const satisfies Record<string, string>;
