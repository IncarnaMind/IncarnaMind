export const messages = {
  "error.calendar.accountGone": "That calendar account isn’t connected anymore.",
  "error.calendar.askUnanswered":
    "macOS didn’t get an answer about your calendar in time. Connect it again.",
  "error.calendar.badRequest":
    "IncarnaMind asked for a calendar in a way it can’t read. Try again.",
  "error.calendar.calendarGone": "That calendar isn’t there anymore.",
  "error.calendar.eventGone": "That meeting isn’t on your calendar anymore.",
  "error.calendar.localMode": "Can’t connect {service}: “Keep everything on this computer” is on.",
  "error.calendar.notOffered": "This copy of IncarnaMind can’t connect {service}.",
  "error.calendar.signIn": "Couldn’t connect {service}. Try again.",
} as const satisfies Record<string, string>;
