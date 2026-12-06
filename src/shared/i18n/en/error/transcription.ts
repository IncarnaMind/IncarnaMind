export const messages = {
  "error.transcription.keyMissing": "Paste the key first.",
  "error.transcription.keyRefused":
    "{service} didn’t accept this key. Copy it again and paste it here.",
  "error.transcription.localMode":
    "Meeting audio can’t go to a cloud service: “Keep everything on this computer” is on.",
  "error.transcription.noKey": "Add a {service} key first.",
  "error.transcription.noOwnKey":
    "That transcription service uses the key you set in Settings › AI.",
  "error.transcription.serverEncrypted":
    "Meeting audio goes to another computer only encrypted: use a wss:// or https:// address.",
  "error.transcription.serverScheme": "The server address must start with wss:// or https://.",
  "error.transcription.unknownService": "That isn’t a transcription service.",
  "error.transcription.unreachable":
    "Couldn’t reach {service}. Check the connection and try again.",
} as const satisfies Record<string, string>;
