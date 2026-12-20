import { z } from "zod";

/** First 16 hex digits of the cited Document version's SHA-256 (`content_hash`) (#406). */
export const citationFingerprintSchema = z.string().nullable().optional();

/** Unit range as `src/shared/units.ts` counts Units, or null for a pre-Units text file (#406). */
export const citationUnitsSchema = z
  .object({ from: z.number(), to: z.number() })
  .nullable()
  .optional();

export const checkCitationsInputSchema = z.object({
  text: z.string().optional(),
  citations: z
    .array(
      z.object({
        cite: z.string().optional(),
        fingerprint: citationFingerprintSchema,
        units: citationUnitsSchema,
        quote: z.string(),
      }),
    )
    .optional(),
  written: z.string().optional(),
  from: z.number().optional(),
});

export const checkCitationOutExtension = {
  fingerprint: citationFingerprintSchema,
  units: citationUnitsSchema,
  quoteEdited: z.boolean().optional(),
  passageId: z.string().nullable().optional(),
} as const;

export const citeOutputSchema = (
  location: z.ZodType<string | null>,
  notRead: z.ZodType<string | undefined>,
) =>
  z.object({
    citations: z.array(
      z.object({
        passageId: z.string().nullable(),
        quote: z.string(),
        check: z.enum(["found", "not-found", "cant-check"]),
        cite: z.string().nullable(),
        document: z.string().nullable(),
        location,
        fingerprint: citationFingerprintSchema,
        units: citationUnitsSchema,
        text: z.string().nullable(),
        notRead,
      }),
    ),
    left: z.string().optional(),
  });
