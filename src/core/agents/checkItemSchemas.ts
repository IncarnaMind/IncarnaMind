/** What each sentence a check gives an AI to judge comes with, and what its page holds beside them, as its Tool says it. */
import { z } from "zod";

/** Deduplicated structural frame shared by sentences in a check response (#3973). */
export const checkFrame = z.object({
  id: z.number(),
  heading: z.string().optional().describe("Enclosing Note heading(s) above these sentences."),
  opening: z
    .string()
    .optional()
    .describe("Opening lines from the Note's top or outer sections above these sentences."),
  above: z.string().optional().describe("Lead-in lines framing a list or table."),
  table: z.string().optional().describe("Non-heading caption of the table."),
  headers: z.string().optional().describe("Table column header row."),
  firstRow: z.string().optional().describe("Table first row, which may be its header row."),
  rowLine: z.string().optional().describe("Full table row containing the cell."),
  sectionOpening: z
    .string()
    .optional()
    .describe("Opening paragraph of this section when the section continues from an earlier list."),
  tableNote: z.string().optional().describe("Note directly under the table."),
  notes: z.string().optional().describe("Footnote or marker note attached to this sentence."),
  slide: z.number().optional().describe("Slide number in `slides`."),
});

/** A sentence for a check to judge, and in a check IncarnaMind started, its Passages (#3946). */
export const checkSentence = z.object({
  n: z.number(),
  text: z.string(),
  before: z
    .string()
    .optional()
    .describe("Sentence directly before the first item of this list (context, never a source)."),
  grouped: z
    .string()
    .optional()
    .describe("Same number as text, with thousands commas; copy change.replace from text."),
  takesOnly: z.array(z.string()).optional().describe("The only values its cell can be given."),
  frame: z.number().optional().describe("Id of this sentence's entry in `frames`."),
  cell: z.string().optional().describe("A workbook table cell's address, e.g. Actual!B2."),
  row: z.string().optional().describe("A table cell's row label."),
  column: z.string().optional().describe("A table cell's column heading."),
  rowText: z
    .string()
    .optional()
    .describe("The cell's own row with its column headings and values."),
  sums: z
    .array(
      z.object({
        id: z.number(),
        column: z.string().optional(),
        total: z.string(),
        rows: z.array(z.string()),
        addsTo: z.string(),
      }),
    )
    .optional()
    .describe("Totals it states, the rows above each and what those add to."),
  workings: z
    .array(
      z.object({
        id: z.number(),
        figure: z.string(),
        working: z.string(),
        comesTo: z.string(),
        agrees: z.boolean(),
      }),
    )
    .optional()
    .describe("Figures it states and what others of its file come to."),
  clauses: z
    .array(z.string())
    .optional()
    .describe("What stands in the text at each clause it names: context, no source."),
  links: z
    .array(z.object({ on: z.string(), document: z.string() }))
    .optional()
    .describe("The Document each of its links leads to, by name, and the words the link is on."),
  passages: z.array(z.string()).optional().describe("The ref of each Passage given for it."),
  cited: z
    .array(z.string())
    .optional()
    .describe("The [cite:…] of each quote it cites, to give in report_check's cites as it is."),
});

export const referenceBlocks = z
  .array(z.object({ b: z.number(), text: z.string() }))
  .optional()
  .describe(
    "Paragraphs of the file's reference list, one that holds several entries one entry at a time, to say which are entries of, in report_check.",
  );

export const citedNumbers = z
  .array(z.object({ number: z.number(), entry: z.string() }))
  .optional()
  .describe(
    "The entry of the text's own list each number its sentences cite stands for: no source.",
  );
