export const messages = {
  "status.alreadyAdded.one": "1 already added",
  "status.alreadyAdded.other": "{count} already added",
  "status.choose": "Choose…",
  "status.downloadFailed": "Search model download failed",
  "status.downloadFailed.everySource": "Couldn’t download the search model from any source",
  "status.downloading": "Search model",
  "status.modelFailed": "Search model couldn’t start",
  "status.more": "+{count}",
  "status.more.label": "{count} more",
  "status.planLimit": "Your {plan} plan’s limit is reached",
  "status.planLimit.full":
    "{line}. Tagging and Organize wait for it to reset, then go on by themselves.",
  "status.planLimit.unnamed": "Your plan’s limit is reached",
  "status.planLimit.unnamed.until": "Your plan’s limit is reached until {time}",
  "status.planLimit.until": "Your {plan} plan’s limit is reached until {time}",

  "status.processing.one": "Processing 1 Document…",
  "status.processing.other": "Processing {count} Documents…",
  "status.rateLimited": "Rate limit reached · resumes at {time}",
  "status.readingPaused": "Reading paused while recording",
  "status.readingPaused.full": "Paused while recording: Documents are read after the meeting.",
  "status.rebuilding": "Rebuilding search",
  "status.rerankDownloadFailed": "Couldn’t get search ready",
  "status.rerankDownloading": "Getting search ready",
  "status.rerankDownloading.full":
    "Getting search ready: {downloaded} of {total} MB. Until then, search keeps its own order.",
  "status.rerankModelFailed": "Couldn’t get search ready",
  "status.retry": "Retry",
  "status.savedOutside.one": "1 page saved outside its Folder",
  "status.savedOutside.other": "{count} pages saved outside their Folder",
  "status.scanModelDownloadFailed": "Text recognition model download failed",
  "status.scanModelDownloading": "Text recognition",
  "status.scanModelFailed": "Text recognition model couldn’t start",
  "status.scans.one": "Reading 1 scan…",
  "status.scans.other": "Reading {count} scans…",
  "status.scansWaiting.one": "Reading 1 scan, {waiting} waiting",
  "status.scansWaiting.other": "Reading {count} scans, {waiting} waiting",
  "status.searchError": "Search can’t use {provider}",
  "status.sends":
    "The kinds of Document, the names and descriptions of your own Tags, and each Document’s name, type and the start of its text go to {service}, with your interface language unless the model is just for sorting.",
  "status.sends.onThisComputer":
    "The kinds of Document, the names and descriptions of your own Tags, and each Document’s name, type and the start of its text stay on this computer, with your interface language unless the model is just for sorting.",
  "status.sends.organize":
    "The names and descriptions of your Folders and your own Tags, the kinds of Document, and each Document’s name, outline and short excerpts, go to {service}.",
  "status.sends.organize.onThisComputer":
    "The names and descriptions of your Folders and your own Tags, the kinds of Document, and each Document’s name, outline and short excerpts, stay on this computer.",
  "status.sends.organize.onThisComputer.scans":
    "The names and descriptions of your Folders and your own Tags, the kinds of Document, and each Document’s name, outline and short excerpts, stay on this computer. Page images of scans are included.",
  "status.sends.organize.scans":
    "The names and descriptions of your Folders and your own Tags, the kinds of Document, and each Document’s name, outline and short excerpts, go to {service}. Page images of scans are included.",
  "status.sends.organize.text":
    "For text Documents, the names and descriptions of your Folders and your own Tags, the kinds of Document, and each Document’s name, outline and short excerpts, go to {service}.",
  "status.sends.organize.text.onThisComputer":
    "For text Documents, the names and descriptions of your Folders and your own Tags, the kinds of Document, and each Document’s name, outline and short excerpts, stay on this computer.",
  "status.sends.scans":
    "For scans, page images, the Document’s name and type, the kinds of Document, and the names and descriptions of your Folders and your own Tags go to {service}.",
  "status.sends.scans.onThisComputer":
    "For scans, page images, the Document’s name and type, the kinds of Document, and the names and descriptions of your Folders and your own Tags stay on this computer.",
  "status.sends.withScans": "{text} {scans}",
  "status.tagging.one": "Tagging 1 Document…",
  "status.tagging.other": "Tagging {count} Documents…",
  "status.taggingFailed.full": "The AI model couldn’t tag them. Retry to try again.",
  "status.taggingFailed.offline": "Can’t reach the AI model. Tagging resumes when you’re online.",
  "status.taggingFailed.one": "1 Document couldn’t be tagged",
  "status.taggingFailed.other": "{count} Documents couldn’t be tagged",
  "status.taggingKeyRefused": "The key was refused",
  "status.taggingKeyRefused.full":
    "The key was refused: Tagging and Organize wait until you save a key that works.",
  "status.taggingPermission": "Tags need your OK",
  "status.taggingRateLimited.full": "Rate limit reached: tagging resumes at {time}.",
  "status.taggingStopped": "Tagging stopped",
  "status.taggingWaiting": "Tags need an AI model",
  "status.taggingWith.one": "Tagging 1 Document with {service}…",
  "status.taggingWith.other": "Tagging {count} Documents with {service}…",
} as const satisfies Record<string, string>;
