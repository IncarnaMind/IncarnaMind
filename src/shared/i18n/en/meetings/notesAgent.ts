export const messages = {
  "meetings.notesAgent.default": "IncarnaMind model when available",
  "meetings.notesAgent.detail":
    "With your own AI, you open the request after the meeting and send it there.",
  "meetings.notesAgent.disconnected": "Disconnected AI",
  "meetings.notesAgent.disconnectedNamed": "{ai} (not connected)",
  "meetings.notesAgent.needsAccess":
    "{agent} needs access to the folders holding both the meeting note and its transcript.",
  "meetings.notesAgent.open": "Prepare notes with {agent}",
  "meetings.notesAgent.ready": "Your meeting transcript is ready.",
  "meetings.notesAgent.setting": "AI for meeting notes",
  "meetings.notesAgent.settings": "Settings › AI",
  "meetings.notesAgent.unavailable": "Reconnect your AI or resume its access in Settings.",
  "meetings.notesAgent.unshared":
    "To use {agent}, move this meeting note to a folder shared with it.",
} as const satisfies Record<string, string>;
