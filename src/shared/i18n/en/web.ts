export const messages = {
  "web.call.notSaved": "Couldn’t save {address}: {reason}",
  "web.call.open": "Open",
  "web.call.pages": "{count} pages",
  "web.call.pages.one": "1 page",
  "web.call.reading": "Reading {address}…",
  "web.call.saved": "Saved “{name}”",
  "web.call.searchFailed": "Couldn’t search the web for “{query}”",
  "web.call.searched": "Searched the web for “{query}”",
  "web.call.searching": "Searching the web for “{query}”…",
  "web.settings.keepLook": "Keep pages as they look",
  "web.settings.localMode": "Unavailable: “Keep everything on this computer” is on.",
  "web.settings.pages.title": "Saved web pages",
} as const satisfies Record<string, string>;
