# PDF life: coverage before the walk

The references below name assertions, not only fixtures. A partial reference is labelled as such.

| Requirement | Existing assertion before the walk |
| --- | --- |
| One column | `verifyChinesePdf.test.ts`, Chinese PDF check, line 72 (exact page text). |
| Two columns | `pdfTableRows.test.ts`, “two columns of text are each joined”, line 179 (Chinese text); `pdfCheckPlaces.spec.ts`, “a PDF's results stand where its sentences are”, lines 203–209 (Check mark placement). |
| Table over two pages, repeated header | None. `pdfTableRows.test.ts`, “a table with %s keeps a line for each row”, line 89, covers only one page. |
| Running headers, footers and page numbers | `pdfReading.test.ts`, “each sentence is asked whole, and nothing that is the page's own”, line 142 (Check requests). |
| Footnotes | `pdfReading.test.ts`, same test, line 142 (Check requests and their order). |
| Hyphen at line end | None for a generated PDF read and Citation together. |
| fi and fl ligatures | None. |
| Rotated pages | `pdfTableRows.test.ts`, “a table on a page stored on its side reads as on an upright one”, lines 73–75 (text and table). |
| Landscape pages | None for the text read in a generated landscape PDF. `pdfFitWidePages.spec.ts`, “Fit width draws a wider page smaller so it fits, and the rest keep the first page's size”, line 176 checks the viewer. |
| Pages of different sizes | None for all extracted text. The preceding viewer test checks widths at lines 165–176. |
| Chinese | `verifyChinesePdf.test.ts`, Chinese PDF check, lines 72 and 77–78 (page and Check text). |
| Chinese mixed with English and figures | `pdfTableRows.test.ts`, “running text that ends at one edge stays joined”, line 161 checks only the line count; exact contents are not asserted. |
| Minus, brackets, currency, per cent, separators and superscripts | None for the full set in PDF text and Passages. `pdfReading.test.ts`, “each sentence is asked whole, and nothing that is the page's own”, line 142 covers per cent and thousands separators in Check. |
| Textless page among text; empty page | `pdfReading.test.ts`, “a page without text is named, and a picture in other words”, lines 172–175 names an image-only page. An empty page among text is not separately asserted. |
| 1, 30 and 300 pages | None for every page's text. `pdfFitWidePages.spec.ts`, “a 300-page file with one wide page opens and scrolls to its end”, line 308 checks the viewer. |
| Every sentence and figure once, whole, in order and on its page | None across generated PDF shapes. `verifyChinesePdf.test.ts`, line 72 asserts a single Chinese page; `pdfTableRows.test.ts`, lines 73 and 89 assert single-page examples. |
| Headers and numbers do not join sentences or figures | `pdfReading.test.ts`, “each sentence is asked whole, and nothing that is the page's own”, line 142, in the Check request. |
| A page that could not be read is named | `pdfReading.test.ts`, “a page without text is named, and a picture in other words”, lines 172–175. |
| Quote a sentence; across a line, column, or page end, mark exactly its words | `songtiPdfQuotes.spec.ts`, “a PDF in a Mac's Songti is quoted, marked and copied with 口”, lines 41 and 49 (single-page quote). `pdfCheckPlaces.spec.ts`, “a PDF's results stand where its sentences are”, lines 216–217 (cross-page Check marks). No generated walk covers every requested boundary. |
| Add a page in front, remove a page; kept and missing Citations | `annotations.test.ts`, “a User highlight follows added, removed, and moved pages, updates its anchor, and leaves citeSelection strict”, lines 1137–1167; “a cross-page highlight moves with both pages and is not found if either half is gone”, lines 1277–1300. These are highlights, not the whole requested Citation life. |
| Correct a figure and Check a Note and Word report before and after | None for both kinds against the same changed PDF. |

The nightly “Files read whole” job generates Excel, CSV, Word, PowerPoint, HTML, Markdown and text; one in ten generated Word files and workbooks are printed to PDF. It compares figures and selected locations in those printed files, with known exclusions for row labels and some Chinese lines. It does not walk a generated PDF through changes and both checks.
