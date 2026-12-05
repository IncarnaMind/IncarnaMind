export const messages = {
  "suggestions.settings.allow": "Allow…",
  "suggestions.settings.paused.consent":
    "Paused until you allow sending your writing to {service}.",
  "suggestions.settings.paused.local-mode": "Paused: “Keep everything on this computer” is on.",
  "suggestions.settings.paused.no-model": "Paused until an AI model is set up, in Settings › AI.",
  "suggestions.settings.switch": "Suggest as I write, from my Documents",
  "suggestions.settings.tip":
    "Gray text suggests the next sentence, always with a Citation. Tab accepts.",
  "suggestions.settings.title": "Writing",
  "suggestions.settings.today": "Today: {shown} suggested, {accepted} accepted",
} as const satisfies Record<string, string>;
