export const messages = {
  "jev.form.advanced": "Server, model and threshold",
  "jev.form.apiKey": "Jev API key",
  "jev.form.endpoint": "Server URL (optional)",
  "jev.form.endpointHint": "Leave empty for TypeSafe’s Jev, or enter a compatible server.",
  "jev.form.model": "Model (optional)",
  "jev.form.save": "Use Jev for tagging",
  "jev.form.sends": "Sends Document text to Jev for tagging.",
  "jev.form.suggestFrom": "Suggest from (%)",
  "jev.form.suggestHint": "A Tag Jev gives less than this isn’t suggested.",
  "jev.settings.title": "TypeSafe Jev",

  "jev.waiting.notice": "Tags come once Organize and Tags has a model it can use.",
  "jev.waiting.permission": "Tags wait until you allow Document text to go to {service}.",
} as const satisfies Record<string, string>;
