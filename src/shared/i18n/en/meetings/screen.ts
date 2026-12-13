export const messages = {
  "meetings.screen.askExternal": "Your connected AI uses the transcript in Call Help.",
  "meetings.screen.askModel":
    "Read a shared screen? When you ask, your AI model gets its text, or a picture if needed.",
  "meetings.screen.askProvider":
    "Read a shared screen? When you ask, {provider} gets its text, or a picture if needed.",
  "meetings.screen.choose": "Choose window…",
  "meetings.screen.choosing": "Starting to read the window…",
  "meetings.screen.closed": "The shared window was closed.",
  "meetings.screen.continue": "Continue",
  "meetings.screen.decline": "Not this time",
  "meetings.screen.denied":
    "IncarnaMind isn’t allowed to record the screen, so the shared screen isn’t read.",
  "meetings.screen.downloading":
    "Reading the “{window}” window · getting text recognition ready, {percent}% of {size}",
  "meetings.screen.downloadingShared":
    "Reading the shared window · getting text recognition ready, {percent}% of {size}",
  "meetings.screen.explain":
    "macOS asks for screen recording. Only the window you choose is read, and nothing is kept.",
  "meetings.screen.failed": "The shared screen couldn’t be read.",
  "meetings.screen.look": "Look at the screen",
  "meetings.screen.offer": "Read the shared screen…",
  "meetings.screen.picker.body":
    "Choose the meeting app or browser window. When you ask, its text and, for a visual question, one picture can go to your selected model. IncarnaMind discards the frames and screen text at Stop.",
  "meetings.screen.picker.cancel": "Cancel",
  "meetings.screen.picker.loading": "Finding windows…",
  "meetings.screen.picker.none": "No windows to read. Open the meeting, then try again.",
  "meetings.screen.picker.read": "Read this window",
  "meetings.screen.picker.title": "Choose the window to read",
  "meetings.screen.reading": "Reading the “{window}” window",
  "meetings.screen.readingShared": "Reading the shared window",
  "meetings.screen.retry": "Try again",
  "meetings.screen.stop": "Stop",
  "meetings.screen.use.budget":
    "Used the screen text. Sending a picture would exceed the spending cap.",
  "meetings.screen.use.limit": "Used the screen text. This meeting reached its picture limit.",
  "meetings.screen.use.no-vision": "Used the screen text. Your model cannot read pictures.",
  "meetings.screen.use.picture": "Looked at the shared screen",
  "meetings.screen.use.text": "Read the text on the shared screen",
  "meetings.screen.wholeScreen":
    "Only a window can be read, not a whole screen: choose the meeting’s window.",
} as const satisfies Record<string, string>;
