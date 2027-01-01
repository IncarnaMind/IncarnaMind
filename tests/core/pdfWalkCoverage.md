# PDF life: coverage

The references name the test and its assertion. The first column's shapes are made in the test. In
Passages, adjacent windows deliberately overlap, so the walk checks that every page's original text
is present once on the page and findable in a Passage, rather than counting overlapping windows as
extra words. A blank page is different from an unread scan: the latter is named as unread.

| Requirement | Assertion |
| --- | --- |
| One column | `verifyChinesePdf.test.ts`, Chinese PDF check, line 72; `pdfWalk.test.ts`, “every page of a short or long PDF is read on its own page”, lines 312 and 322. |
| Two columns | `pdfTableRows.test.ts`, “two columns of text are each joined”, line 179; `pdfWalk.test.ts`, “the sentences in two columns read in their printed order”, line 97. |
| A two-page table with its header repeated | `pdfWalk.test.ts`, “a table continued on the next page keeps each row and its heading”, line 175. |
| Running headers, footers and page numbers | `pdfReading.test.ts`, “each sentence is asked whole, and nothing that is the page's own”, line 142; `pdfWalk.test.ts`, “running lines, footnotes and figures do not join a page's sentences”, line 433. |
| Footnotes | The two tests in the preceding row assert the Check requests and the page's own text. |
| A word broken by a hyphen at the line end | `pdfWalk.test.ts`, “words broken at a line end are read whole”, line 63, including a search and Citation. The stored text keeps the printed line break for quote placement; comparisons normalize it. |
| fi and fl ligatures | `pdfWalk.test.ts`, “mixed language, figures and ligatures stay whole”, line 132. |
| Rotated pages | `pdfTableRows.test.ts`, “a table on a page stored on its side reads as on an upright one”, lines 73–75; `pdfWalk.test.ts`, “a changed PDF keeps the right words and says when a highlight is gone”, lines 255–262. |
| Landscape pages and different page sizes | `pdfWalk.test.ts`, “a changed PDF keeps the right words and says when a highlight is gone”, lines 228 and 255; `pdfFitWidePages.spec.ts`, “Fit width draws a wider page smaller so it fits, and the rest keep the first page's size”, lines 165–176 checks the viewer. |
| Chinese and Chinese mixed with English and figures | `verifyChinesePdf.test.ts`, Chinese PDF check, lines 72 and 77–78; `pdfWalk.test.ts`, “mixed language, figures and ligatures stay whole”, line 132. |
| Minus, brackets, currency, per cent, separators and superscripts | `pdfWalk.test.ts`, “running lines, footnotes and figures do not join a page's sentences”, line 433; “mixed language, figures and ligatures stay whole”, line 132; “a raised footnote digit stays apart from its figure”, lines 528–532, asserts a separately raised glyph and the figure it qualifies. |
| Textless page among text | `pdfReading.test.ts`, “a page without text is named, and a picture in other words”, lines 172–175, names the unread image page. |
| An empty page | `pdfWalk.test.ts`, “an empty page between text pages does not move their words”, lines 490 and 499. |
| 1, 30 and 300 pages | `pdfWalk.test.ts`, “every page of a short or long PDF is read on its own page”, lines 312 and 322; `pdfFitWidePages.spec.ts`, “a 300-page file with one wide page opens and scrolls to its end”, line 308. |
| Every sentence and figure once, whole, in order and on its page | `pdfWalk.test.ts`, “every page of a short or long PDF is read on its own page”, lines 312 and 322; “the sentences in two columns read in their printed order”, line 97; “a table continued on the next page keeps each row and its heading”, line 175. These generated cases do not establish this for every PDF layout. |
| A header or page number never joins a sentence or figure | `pdfWalk.test.ts`, “running lines, footnotes and figures do not join a page's sentences”, line 433; `pdfReading.test.ts`, “each sentence is asked whole, and nothing that is the page's own”, line 142. |
| A page that could not be read is named | `pdfReading.test.ts`, “a page without text is named, and a picture in other words”, lines 172–175. |
| Cite a sentence, across a line, column or page end, on the correct page and exact words | `pdfWalk.test.ts`, “selections across lines, columns and pages keep their own words and pages”, lines 375 and 379; `pdfWalkCitations.spec.ts`, “PDF Citations mark the quoted words over lines, columns and pages”, lines 82–102. |
| Add a page in front, remove a page, and correct a figure | `pdfWalk.test.ts`, “a changed PDF keeps the right words and says when a highlight is gone”, lines 228–286. |
| Kept words open on their new page | `openCurrentVersion.test.ts`, “opens a moved PDF quote at its new page without marking the old Citation found”, lines 107–114; `pdfWalkCitations.spec.ts`, “opening the current PDF follows a Citation to its new page”, lines 151–163. |
| Missing or ambiguous words never mark other words | `pdfWalk.test.ts`, “a Citation does not guess between repeated words in a new PDF”, line 456; `openCurrentVersion.test.ts`, “does not guess a new page when the quote is repeated or gone”, line 128. |
| Check a Note and Word report before and after the figure changes | `pdfWalkChecks.test.ts`, “a changed PDF makes a Note's and a Word report's results need a new check”, lines 49–78. The scripted Check case uses the first seed of each shard. |

The nightly “Files read whole” job also generates Excel, CSV, Word, PowerPoint, HTML, Markdown and
text; one in ten generated Word files and workbooks are printed to PDF. It compares figures and
selected locations in those printed files, with known exclusions for row labels and some Chinese
lines. The PDF walk makes its own PDFs and checks changed versions separately.

The moved-Citation fault came from the action that opens the current version: it did not ask the
core to find the quote elsewhere. The original Citation remains not found at its old place; the
current-version action uses the core's unique location when one exists. The renderer test above and
the window case guard that fault without reading stored PDFs again.

The walk first treated every four-digit fee as a figure; seeds 101 and 202 generated bare numbers
that the figure reader deliberately treats as possible years. The fixture now prints the currency
and thousands separator a monetary amount has, so the test checks the raised digit rather than
requiring a bare year to be a figure.
