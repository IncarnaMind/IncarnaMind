export const messages = {
  "error.transcript.speakerNameIsLabel":
    "“{name}” is the Transcript’s label: type the person’s name, or choose them above.",
  "error.transcript.speakersOfTranscript": "Only a Transcript’s speakers can be named.",
  "error.transcript.speakersUnheld":
    "Who speaks couldn’t be kept: a name is 1 to 60 characters, and “Me” is always you.",
  "error.transcript.tagWithNote": "Tag the meeting’s note instead.",
  "error.transcript.withNote":
    "A meeting’s Transcript goes with its note. Move or delete the note instead.",
} as const satisfies Record<string, string>;
