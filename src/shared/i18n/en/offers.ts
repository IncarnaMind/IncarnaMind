export const messages = {
  "offers.calendar.label": "Calendar meeting · {title}",
  "offers.calendar.title": "{title} starts in 1 minute",
  "offers.call.body": "{app} is using the microphone",
  "offers.call.title": "Are you in a call right now?",
  "offers.dontAsk": "Don’t ask for {app}",
  "offers.end.body": "Stopping in {seconds} seconds",
  "offers.end.keep": "Keep recording",
  "offers.end.line": "Did your meeting end? Stopping in {seconds} seconds",
  "offers.end.stopNow": "Stop now",
  "offers.end.title": "Did your meeting end?",
  "offers.kind.call": "Call detected · {app}",
  "offers.kind.huddle": "Huddle detected · {app}",
  "offers.kind.meeting": "Meeting detected · {app}",
  "offers.notNow": "Not now",
  "offers.take": "Take notes",
  "offers.turnOn": "Turn on",
  "offers.turnOn.line":
    "Open at login in the menu bar, and offer to take notes when a call starts.",
  "offers.turnOn.line.other":
    "Open at login in the tray, and offer to take notes when a call starts.",
} as const satisfies Record<string, string>;
