export const messages = {
  "canvas.written": "Written by {agent}.",
  "canvas.check.charts": "Figures inside its charts aren’t checked yet.",
  "canvas.check.unread": "This page didn’t give its text. Show it again, then check it.",
  "canvas.cite.label": "Citation {n}: {document}, {location}",
  "canvas.cite.notFound": "citation not found",
  "canvas.deleted": "This Canvas was deleted.",
  "canvas.frame": "Canvas “{title}” by {agent}",
  "canvas.link": "This Canvas links to {site}.",
  "canvas.link.dismiss": "Dismiss",
  "canvas.link.open": "Open in Browser",
  "canvas.more": "More for {title}",
  "canvas.stopped.again": "Show Again",
  "canvas.stopped.crashed": "This Canvas stopped working.",
  "canvas.stopped.memory": "This Canvas stopped: it used more memory than a Canvas may.",
  "canvas.unchecked": "Written by {agent}. Not checked against your files.",
  // A Canvas an outside agent wrote, shown in a tab (#3406). The interface's word for it is Canvas.
  "canvas.untitled": "Canvas",
} as const satisfies Record<string, string>;
