/** What a check's page holds beside its sentences, as its Tools say it. */
import { z } from "zod";

export const referenceBlocks = z
  .array(z.object({ b: z.number(), text: z.string() }))
  .optional()
  .describe(
    "Paragraphs of the file's reference list to say which are entries of, in report_check.",
  );

export const citedNumbers = z
  .array(z.object({ number: z.number(), entry: z.string() }))
  .optional()
  .describe(
    "The entry of the text's own list each number its sentences cite stands for: no source.",
  );
