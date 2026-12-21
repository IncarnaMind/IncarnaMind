export const messages = {
  "embeddingProviders.confirm.cancel": "Cancel",
  "embeddingProviders.confirm.cloud":
    "{service} will receive the full text of all your Documents, each passage with its Document’s name, and every search you make.",
  "embeddingProviders.confirm.embed":
    "Reads all {count} Documents; search matches words until then.",
  "embeddingProviders.confirm.local": "Everything stays on this computer.",
  "embeddingProviders.confirm.off": "Search matches words again. What it read is kept.",
  "embeddingProviders.confirm.offTitle": "Turn off search by meaning?",
  "embeddingProviders.confirm.onTitle": "Turn on {provider}?",
  "embeddingProviders.confirm.reprocess":
    "Reads every Document ({count}) again; search keeps using your current model until it’s ready.",
  "embeddingProviders.confirm.switch": "Switch and process again",
  "embeddingProviders.confirm.title": "Switch to {provider}?",
  "embeddingProviders.confirm.turnOff": "Turn off",
  "embeddingProviders.confirm.turnOn": "Turn on",
  "embeddingProviders.error.notice": "Search can’t use {provider}. {reason}",
  "embeddingProviders.form.localOnly":
    "Cloud models unavailable: “Keep everything on this computer” is on.",
  "embeddingProviders.form.localOnlyServer":
    "Local server only: “Keep everything on this computer” is on.",
  "embeddingProviders.form.model": "Model name",
  "embeddingProviders.form.ollamaHint": "Pull the model first, e.g. ollama pull bge-m3.",
  "embeddingProviders.form.ollamaUrl": "Ollama URL (optional)",
  "embeddingProviders.form.server": "Server",
  "embeddingProviders.form.switch": "Switch…",
  "embeddingProviders.form.tradeOff": "Finds passages worded differently, but reads slower.",
  "embeddingProviders.form.turnOn": "Turn on…",
  "embeddingProviders.kind.built-in": "Built-in model",
  "embeddingProviders.kind.google": "Google",
  "embeddingProviders.kind.off": "Off",
  "embeddingProviders.kind.ollama": "Ollama",
  "embeddingProviders.kind.openai": "OpenAI",
  "embeddingProviders.kind.openai-compatible": "OpenAI-compatible server",
  "embeddingProviders.localOnly.body": "Only local models answer, and your own AI is paused.",
  "embeddingProviders.localOnly.body.details":
    "Search by meaning uses the built-in model or Ollama, search results aren’t sent anywhere to be ordered, Questions are asked only of a model on this computer, your own AI can’t reach your Documents, and no usage data is sent. Turning it on switches a cloud search model back to the built-in one, and reads your Documents again.",
  "embeddingProviders.localOnly.cloudChat":
    "Questions aren’t sent to {service}. Choose a local model.",
  "embeddingProviders.localOnly.label": "Keep everything on this computer",
  "embeddingProviders.rebuild.keyRemoved": "Uses the built-in model now: its key was removed.",
  "embeddingProviders.rebuild.localMode":
    "Search uses the built-in model: “Keep everything on this computer” is on.",
  "embeddingProviders.rebuild.note":
    "Search finds passages by their words until each Document is done.",
  "embeddingProviders.rebuild.revert": "Keep {provider}",
  "embeddingProviders.rebuild.title": "Reading Documents for search: {done} of {total}",
  "embeddingProviders.rebuild.using": "Still searching with {provider} until then.",
  "embeddingProviders.settings.builtIn": "Built-in model",
  "embeddingProviders.settings.error":
    "Search can’t use this model, so Documents wait for it. {reason}",
  "embeddingProviders.settings.kindAt": "{kind} ({server})",
  "embeddingProviders.settings.off": "Off",
  "embeddingProviders.settings.retry": "Try again",

  "embeddingProviders.settings.stateSent": "Sent to {service}",
  "embeddingProviders.settings.turnOn": "Turn on…",
  "embeddingProviders.test.ok": "Connected: the model made a vector of {dimensions} numbers.",
} as const satisfies Record<string, string>;
