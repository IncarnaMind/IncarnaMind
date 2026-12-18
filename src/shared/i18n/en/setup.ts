export const messages = {
  "setup.key.check": "Check the key",
  "setup.key.checking": "Checking your key\u2026",
  "setup.key.placeholder": "Paste an API key",
  "setup.services.failed": "Couldn’t read the transcription services",
  "setup.sorting.chat": "Tags and Folders use {model}",
  "setup.sorting.chatHere": "Tags and Folders use {model} on this computer \u00b7 nothing leaves",
  "setup.sorting.here":
    "Tags, Folders and meeting hints run on this computer \u00b7 free \u00b7 nothing leaves",
  "setup.sorting.sendsWhenOn":
    "When automatic tagging is on, new Documents get Suggestions for you to review, including files from Linked folders. {service} receives the name, file type, page count and opening text (up to about 6,000 English characters or 1,500 Chinese characters), plus slide titles or sheet names where present. It also receives the Document kinds and the names and descriptions of your Tags and Folders. An AI model that isn’t just for sorting also receives your interface language. You can request Suggestions for existing Documents yourself.",
  "setup.step.useThis": "Use this",
} as const satisfies Record<string, string>;
