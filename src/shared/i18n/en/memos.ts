export const messages = {
  "memos.audio.expired":
    "Restored “{name}” with its transcript; its audio was deleted 24 hours after recording.",
  "memos.audio.expiredAlone":
    "Restored “{name}”. Its audio was deleted 24 hours after it was recorded.",
  "memos.bar.label": "Voice memo recording",
  "memos.bar.recording": "Voice memo",
  "memos.fill.again": "Write it again",
  "memos.fill.asIs": "Transcript written in as it is: {reason}",
  "memos.fill.failed": "Your memo wasn’t written: {reason}",
  "memos.fill.failed.provider": "Your memo wasn’t written. {problem}",
  "memos.fill.filled": "Memo written",
  "memos.fill.filling": "Tidying your memo…",
  "memos.fill.fillingLocal": "Tidying your memo on this computer…",
  "memos.fill.notify": "Memo written: {memo}",
  "memos.fill.problem.added": "the tidied note had words you didn’t say",
  "memos.fill.problem.notAllowed": "you haven’t allowed sending to {service} yet",
  "memos.fill.question": "Tidy my voice memo into a note.",
  "memos.fill.undoName": "Write memo",
  "memos.fill.undone": "Memo undone",
  "memos.fill.waiting": "Your note is written once the transcript is saved…",
  "memos.hint": "Speak, then Stop: your note is written here.",
  "memos.notesAgent.ready": "Your voice memo transcript is ready.",
  "memos.record": "Record a voice memo",
  "memos.record.keywords":
    "voice memo dictate dictation speak think out loud record note transcribe audio",
  "memos.record.menu": "Voice memo",
  "memos.title": "Voice memo, {date}",
} as const satisfies Record<string, string>;
