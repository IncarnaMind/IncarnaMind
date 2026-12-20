import { z } from "zod";

export interface AgentReadMindInput {
  mindId: string;
  /** Where to go on reading, from an earlier result's `nextOffset`. */
  offset?: number;
  /** Each paragraph after its name (¶1, ¶2…), each Citation as its token, to propose changes. */
  named?: boolean;
  /** With `named`: paragraph name or exact unique Markdown heading to start from. */
  from?: string;
  /** With `named`: inclusive end, as a paragraph name or exact unique Markdown heading. */
  to?: string;
}

export interface AgentMindText {
  mindId: string;
  title: string;
  folder: string;
  /**
   * The Mind as Markdown, each Citation inline with its token and a mark to its source; or,
   * `named`, a paragraph to a line after its name, each Citation as its token.
   */
  markdown: string;
  offset: number;
  /** Where the next part starts; null when this is the end. */
  nextOffset: number | null;
  /** With `named`: the next paragraph name to pass as `from` when more follows (#4033). */
  nextFrom?: string;
  /** When there is more (#3941): how much, and the call that reads on. */
  left?: string;
  /** With `named`: the Note as read, which `propose_changes` names its changes against. */
  version?: string;
  /** In a Note this agent wrote: how many of its sentences hold no check result yet (#3432). */
  next?: string | null;
  /** Once, when a Block this agent's last write removed came back for the User's typing (#4632). */
  kept?: string;
}

export const readMindSchemas = {
  inputSchema: z.strictObject({
    mindId: z.string(),
    offset: z.number().optional(),
    named: z.boolean().optional().describe("Name paragraphs, to propose changes."),
    from: z.string().optional(),
    to: z.string().optional(),
  }),
  outputSchema: z.object({
    mindId: z.string(),
    title: z.string(),
    folder: z.string(),
    markdown: z.string(),
    offset: z.number(),
    nextOffset: z.number().nullable(),
    nextFrom: z.string().optional(),
    left: z.string().optional(),
    version: z.string().optional(),
    next: z.string().nullable(),
    kept: z.string().optional(),
  }),
};
