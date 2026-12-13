export const messages = {
  "unexpectedEnd.app":
    "IncarnaMind closed unexpectedly. Your last changes may not have been saved.",
  "unexpectedEnd.session":
    "Windows ended the session before {count} changes were saved. Everything else was kept.",
  "unexpectedEnd.session.note":
    "Windows ended the session before {count} changes to “{name}” were saved. The rest was kept.",
  "unexpectedEnd.session.note.one":
    "Windows ended the session before 1 change to “{name}” was saved. The rest was kept.",
  "unexpectedEnd.session.one":
    "Windows ended the session before 1 change was saved. Everything else was kept.",
  "unexpectedEnd.window":
    "This window stopped unexpectedly and reopened. Your last changes may not have been saved.",
  "unexpectedEnd.window.short": "This window stopped unexpectedly and reopened.",
} as const satisfies Record<string, string>;
