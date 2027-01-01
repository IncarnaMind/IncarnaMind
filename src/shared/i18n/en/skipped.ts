export const messages = {
  "skipped.convert": "Convert with LibreOffice",
  "skipped.convert.failed":
    "LibreOffice couldn’t convert it. Save it with the app that made it, then add it.",
  "skipped.converting": "Converting…",
  "skipped.count.one": "Skipped 1 file",
  "skipped.count.other": "Skipped {count} files",
  "skipped.file.reason": ": {reason}",
  "skipped.next.brokenLink": "It’s a link to a file that’s gone: add the file itself",
  "skipped.next.caj": "Print it to PDF in CAJViewer, then add it",
  "skipped.next.convert": "Convert a copy to {ext} with LibreOffice, then add it",
  "skipped.next.docx": "Save it as .docx in Word, then add it",
  "skipped.next.extensionSpaces": "Its name has spaces after {ext}: remove them, then add it",
  "skipped.next.inUse":
    "Another app is using it. Close it there or wait a moment, then add it again.",
  "skipped.next.keynote": "Export it as PDF from Keynote, then add it",
  "skipped.next.mail":
    "Mail isn’t read yet: save it as PDF and add that, or paste its text into a note",
  "skipped.next.noExtension": "Its name has no extension, such as .pdf: rename it, then add it",
  "skipped.next.numbers": "Export it as PDF from Numbers, then add it",
  "skipped.next.other":
    "IncarnaMind reads PDF, Word, Excel, PowerPoint, CSV, Markdown, pictures, RTF, HTML and text files",
  "skipped.next.pages": "Export it as PDF from Pages, then add it",
  "skipped.next.pptx": "Save it as .pptx in PowerPoint, then add it",
  "skipped.next.recording": "Recordings can’t be added yet. A transcript (.vtt) can.",
  "skipped.next.savedPage": "Open it in your browser and save it as PDF, then add it",
  "skipped.next.unreadable": "It couldn’t be opened: check that it opens, then add it again.",
  "skipped.next.wps.docx": "Save it as .docx in WPS Office, then add it",
  "skipped.next.wps.pptx": "Save it as .pptx in WPS Office, then add it",
  "skipped.next.wps.xlsx": "Save it as .xlsx in WPS Office, then add it",
  "skipped.next.xlsx": "Save it as .xlsx in Excel, then add it",
} as const satisfies Record<string, string>;
