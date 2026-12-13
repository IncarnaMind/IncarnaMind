export const messages = {
  "error.openAtLogin.notWritten":
    "Couldn’t change {path}, which opens IncarnaMind at login. Check its permissions or remove it.",
  "error.openAtLogin.unsupported": "This copy of IncarnaMind can’t open at login.",
} as const satisfies Record<string, string>;
