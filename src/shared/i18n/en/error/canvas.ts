export const messages = {
  "error.canvas.exportFailed": "This page couldn’t be exported right now. Try again.",
  "error.canvas.exportNotReady": "This page isn’t open yet. Try again in a moment.",
  "error.canvas.exportTimeout": "This page didn’t answer in 30 seconds. Try again.",
  "error.canvas.notFound": "That Canvas doesn’t exist or has been deleted.",
  "error.canvas.versionNotFound": "That version of the Canvas isn’t there.",
} as const satisfies Record<string, string>;
