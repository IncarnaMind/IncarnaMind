import type { DocumentKind } from "../api";

/**
 * The version of this pipeline: text extraction, Passage building, text
 * normalisation and keyword indexing. Bump it whenever any of them changes the
 * Passages or the index: Documents processed by an older version are
 * processed again at startup, going through the usual statuses.
 * 1: #25 (400/200 Passages, trigram index). 2: ADR-0009 (500/200 Passages,
 * normalised text, segmented keyword index, embeddings). 3: #30 (running
 * headers, footers and page numbers removed; page text stored for the
 * Citation check). 4: #31 (Passages built from whole lines, as the retrieval
 * prototype built them). 5: ADR-0011 (text stored as Units: Markdown by
 * section, plain text by blocks of lines; Word, PowerPoint, Excel and CSV
 * read). 6: ADR-0009's amendment (the keyword index reads traditional
 * Chinese characters as simplified ones; see `HAN_CURRENT_SINCE`). 7: #76
 * (a Word file's comments are read into the section their mark is in). 8:
 * #435 (a workbook's rows Units keep the number of each cell whose shown
 * text isn't that number written plainly). 9: #397 (a PDF's scanned pages
 * are read from their pictures; see `SCAN_CURRENT_SINCE`). 10: #756 (a saved
 * web page's pictures are read, their text in its section; see
 * `PICTURES_CURRENT_SINCE`). 11: #901 (a PDF's pages keep the name they
 * print, from its page labels or its headers and footers). 12: #1819 (a
 * scanned page's quarter-turn is normalized before it is read). 13: #740 (a
 * workbook records the hidden sheets and rows past the limit it left out).
 * 14: #1818 (PDF form fields are included in the pages' text). 15:
 * #2042 (a Document's name is in a keyword index of its own, not in each
 * Passage's row; see `NAME_INDEX_CURRENT_SINCE`). 16: #2110 (a PDF line break
 * beside CJK text or full-width punctuation is joined). 17: #2219 (a line the
 * page ended itself, such as a heading, keeps its break). 18: #1709 (explicit
 * deposition layouts keep their printed page and line anchors). 19: #1001 (a
 * PDF's page keeps the scale its running header wrote). 20: #2347 (a
 * workbook's rows Units keep each cell's formula beside its saved value, and
 * its first Unit its defined names and what of it wasn't read). 21: #2365 (a
 * Word section's headers and footers, and more forms of a scale, are read for
 * it). 22: #762 (pictures are read as scanned pages are; RTF and HTML files
 * are read). 23: #448 (the tables of a PDF's pages, a Word file's sections and a
 * deck's slides are kept with their Units as rows and columns; a Word table's
 * merged cells keep their columns; raised digits stay raised). 24: #1979 (a
 * workbook's rows Units name the rows the file strikes through or hides). 25:
 * #2620 (a Word file's, a deck's and a workbook's parts are read where its
 * package's relationships say they are, not only at their usual names). 26:
 * #2474 (a PDF page's raised footnote digit after an amount stays apart from
 * the amount, written as Unicode's superscript digit). 27: #2365 (a scale
 * marker reads a bracket's currency with its tail's scale and a Chinese
 * bracket's currency and scale, and a heading that only looks like a scale
 * states none). 28: #2426 (a web page's merged cells fill every column they
 * span, and a sheet's rows keep their blank cells at the end up to its last
 * column, so a table's rows line up with its heading row). 29: #3289 (a PDF
 * page larger than A4 with its own text is no longer read from its picture).
 * 30: #3412 (a workbook's formula that saved no result keeps its cell's number
 * format). 31: #3657 (a Markdown, RTF or HTML file with no headings numbers its
 * paragraphs, so a quote's Location names them). 32: #3288 (a PDF line beside
 * CJK text that stops well short of where its block's lines end, such as a
 * title or a heading with no full stop, keeps its break; one that reaches it
 * is joined, whatever the line under it). 33: #3962 (a CSV past the row or
 * cell limit records its cut rows in `unread_parts`, as workbooks do). 34:
 * #4032 (a text file's encoding is told from its bytes' evidence, and one whose
 * characters may be wrong records that in `unread_parts`; a file that is plainly
 * another kind than its name says is refused as misnamed). 35: #3989 (each
 * Passage's non-overlapping words are also indexed in `passages_own_fts`, see
 * `OWN_INDEX_CURRENT_SINCE`; Passages and Units themselves are unchanged). 36:
 * #3963 (a workbook's rows Units name the rows a filter or a collapsed group hides, and a sheet
 * whose part is missing or broken is named in `unread_parts`). 37: #3963 (a
 * workbook's formula cells carry the value Excel saved or the one worked out
 * from its inputs, a sheet whose part ends inside a row is named damaged, and
 * a damaged sheet is cut after the last row read whole). 38: #4908 (a deck's
 * chart text writes its dates as dates, gives a line without its own categories
 * its columns' ones, and names what the outer level of its categories covers).
 * 39: #5023 (a PDF's running header is no longer read into the headings of a
 * table that goes on under it). 40: #5023 (a Word file's paragraph is read with the number Word
 * draws before it; a radical a Mac font draws as an ideograph is read as that one, and #3702 a PDF
 * line set apart from the next by more than from its other lines keeps its break). 41: #5038 (a
 * scanned page or a picture with red ink on it is read once more without it, and a PDF page whose
 * fonts don't say what they draw is read from its picture; see `SCAN_CURRENT_SINCE`).
 * 42: #5038 (a row of a Chinese PDF's table or contents list keeps a line of its own).
 * 43: #5099 (a deck's text boxes keep the equations in them, one holding an equation was left out
 * whole, and SmartArt's words and an embedded object's alt text are read).
 * 44: #5198 (every word and figure of a file read once, whole and in its place: a workbook's times
 * and durations as its cells show them, its headings and merged row labels with each part of their
 * own table, a chart's values in its format, a Word file's footnotes and changes where they stand,
 * a page's merged cells and the parts of it a reader can open, a PDF's running line kept once, and
 * the rows and tables of its pages stored on their side).
 * 45: #5198 (a Word file's hidden text is left out).
 * 46: #5198 (hidden runs inside a Word equation are left out too).
 * 47: every place in a file is read or said (worked formula values indexed in passages_fts;
 * Excel cell notes, sheet text boxes and readable chartsheets, PDF FreeText comments, Word
 * embedded charts and PowerPoint slide comments read; unread chartsheets, uncomputable formula
 * results, non-trivial Word headers and slide footers recorded in `unread_parts`).
 * 48: workbook date cells whose format omits the day read as year-month ("2025-01") and year-only
 * formats as year ("2025"), including Chinese built-in date formats, instead of inventing day 01.
 */
export const PROCESSING_VERSION = 48;

/**
 * Per kind, the oldest version whose Passages and Units are still what this
 * version would build: a Document processed by an older one is processed
 * again at startup. Version 5 changed nothing for PDFs, whose Passages
 * (and embeddings) stay as they are; version 6 changed no Passage or Unit;
 * version 7 changed only Word files', which gain their comments; version 8
 * only Excel workbooks', whose rows Units gain their cells' numbers; version 9
 * only PDFs' scanned pages, which `SCAN_CURRENT_SINCE` reads again; version
 * 10 only web pages with saved pictures, which `PICTURES_CURRENT_SINCE` reads;
 * version 11 only PDFs', whose pages gain their printed names and whose
 * Passages come out as they were; version 12 only PDFs' scanned pages, whose
 * orientation `SCAN_CURRENT_SINCE` reads again; version 13 only workbooks',
 * which record the hidden sheets and rows past the limit they left out, their
 * Units as they were; version 14 only PDFs', whose pages include form fields.
 * Version 15 changed no Passage or Unit, only the keyword index (see
 * `NAME_INDEX_CURRENT_SINCE`). Version 16 only PDFs', whose wrapped CJK lines
 * are joined while other text and embeddings stay as they are. Version 17 only
 * PDFs', whose breaks the page ended itself (a heading's, say) stay. Version 18
 * only PDFs' too: a deposition's explicit "Page N" layout over numbered lines
 * gains printed page and line anchors and keeps its "Page N" lines, which
 * cleanup took for running headers; other PDFs' pages come out as they were.
 * Version 19 only PDFs' as well: a page keeps the scale its running header
 * wrote ("(£'000)", "All figures in thousands") for a calculated figure (#1001).
 * Version 20 only workbooks', whose Units gain their formulas; their text,
 * Passages and embeddings come out as they were. Version 21 Word files' and
 * PDFs': a Word section keeps the scale its header or footer writes, and a
 * PDF's running header the forms the reader now knows ("(000 omitted)",
 * "金额（万）"), each as the Unit's scale marker; their text, Passages and
 * embeddings come out as they were (#2365). Version 22 adds the kinds of
 * Document from #762: a picture's one page read from it, and RTF and HTML
 * files read as text with their headings. No other kind's Passage or Unit
 * changes. Version 23 PDFs', Word files' and decks': their Units keep their
 * tables' rows and columns, and a PDF's text comes out as it was. A Word
 * table's row keeps a tab for each of its grid's columns, also the empty ones
 * a merged cell leaves, a merged cell's text repeats down the rows it
 * continues, and digits a Word file or a deck sets raised or lowered are
 * superscript or subscript digits, not plain ones (#448). Version 24 only
 * workbooks', whose rows Units name the rows the file strikes through or
 * hides; their text, Passages and embeddings come out as they were (#1979).
 * Version 25 Word files', decks' and workbooks': one whose main part, styles,
 * comments or notes have names other than the usual ones is read, where it
 * failed or lost its headings before; one with the usual names comes out as
 * it was, its Passages and embeddings too (#2620). Version 26 only PDFs': a
 * page's raised footnote digit after an amount keeps apart from it, so its
 * Passages come out as they are now (#2474). Version 27 PDFs', Word files',
 * decks' and workbooks': their scale markers read the forms #2365 adds; their
 * text, Passages and embeddings come out as they were. Version 28 only web
 * pages', workbooks' and CSVs', whose table rows keep their blank and merged
 * cells; a Word file's come out as they were, its reader having kept them
 * since version 23 (#2426). Version 29 only PDFs' pages larger than A4 that
 * were read from their pictures although they had their own text, which
 * `SCAN_CURRENT_SINCE` reads again (#3289). Version 30 only workbooks', whose
 * formulas that saved no result keep their cells' number formats; a workbook
 * read before keeps showing them plainly until it is next read, so none is
 * read again for it (#3412). Version 31 Markdown, RTF and HTML files': one
 * with no headings numbers its paragraphs in its Units' anchors, so a new
 * Citation of it names its paragraph; its text and Passages come out as they
 * were, and a Citation made before keeps the whole file as its Location (#3657).
 * Version 32 only PDFs', whose breaks beside CJK text are judged by where each
 * line ends against its block's lines: a title or a heading keeps its break,
 * and a wrapped line cut before is joined (#3288). Version 34 text, Markdown, CSV
 * and HTML files': one in Big5, Shift-JIS, EUC-JP, EUC-KR, Windows-1252 or UTF-16
 * without its mark reads as written, a PDF or Office file under such a name is
 * refused, and one whose characters may be wrong says so; a UTF-8, GBK or marked
 * UTF-16 file's text and Passages come out as they were, so it keeps its
 * embeddings (#4032). Version 36 only workbooks': their rows Units name the rows a filter or a
 * collapsed group hides, and a sheet whose part is missing or broken is named as not read whole,
 * where it was left out without a word; one whose part won't inflate keeps the workbook's other
 * sheets, where the whole workbook failed. Their text, Passages and embeddings come out as they
 * were, so a Citation made before still finds its quote (#3963). Version 37 only workbooks': a
 * formula cell that saved no value carries the one worked out from its inputs, a sheet whose part
 * ends inside a row is named as not read whole, and a damaged sheet keeps every row read whole
 * before the damage, formulas with no saved value among them (#3963). Version 38 only decks', whose
 * charts' text changes (#4908); a deck without charts comes out as it was, embeddings too.
 * Version 39 only PDFs' whose table goes on under a running header set over its columns (#5023).
 * Version 40 Word files' with numbered paragraphs, which gain the numbers, their Units and the
 * quotes in them where they were, and PDFs' whose Mac font writes a radical for an ideograph or
 * whose lines are set apart (#3702); the others' text, Passages and embeddings come out as they were (#5023).
 * Version 42 only PDFs' with rows beside CJK text, which keep their breaks (#5038).
 * Version 43 only decks', which gain the lines of their equations and SmartArt; one with neither
 * comes out as it was, embeddings too (#5099).
 * Version 44 every kind but plain text, RTF, pictures and Transcripts, and not the PDFs scanned
 * whole (`keepScannedPdfs`). What reads as it did keeps its Passages, ids and vectors, and a
 * quote follows its place (see ./restate), so only a Passage that reads otherwise is embedded (#5198).
 * Version 45 only Word files' that hide text, which the metadata fill finds and has read again (#5198).
 * Version 46 only Word files' that hide text (including in equations), read again via metadata fill.
 * Version 47 PDFs', Word files', PowerPoint decks' and Excel workbooks': FreeText PDF comments,
 * Word charts, PowerPoint comments, Excel cell notes, sheet text boxes and readable chartsheets
 * are read, and unread chartsheets, unworked formulas, non-trivial Word headers and slide footers
 * are recorded in `unread_parts`. What reads as it did keeps its Passages, ids and vectors, and
 * worked formula values are indexed into `passages_fts` / `passages_own_fts` without changing
 * stored Unit or Passage text.
 * Version 48 only workbooks': date cells whose format shows no day read as year-month ("2025-01")
 * or year ("2025") rather than a full day, and Chinese built-in date/time formats are recognised.
 */
export const CURRENT_SINCE: Readonly<Record<DocumentKind, number>> = {
  pdf: 47,
  text: 34,
  markdown: 44,
  docx: 47,
  pptx: 47,
  xlsx: 48,
  csv: 44,
  image: 22,
  rtf: 31,
  html: 44,
  web: 44,
  transcript: 7,
};
