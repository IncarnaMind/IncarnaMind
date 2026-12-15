import { z } from "zod";
import { FILES_MODE_TOOL_TEXT } from "./conversationFilesPrompt";

/** MCP registration schema and metadata for `start_writing` (offered only in conversation-files mode, #4392). */
export const startWritingToolConfig = {
  title: "Start writing in a Note",
  description: FILES_MODE_TOOL_TEXT.startWriting,
  inputSchema: z.object({
    mindId: z.string(),
    paragraph: z.string().describe("Insertion place ending in +: ¶0+, ¶end+, ¶3+, or ¶+."),
    version: z
      .string()
      .optional()
      .describe(
        "From read_mind (named) or propose_changes; omit for the first write into an empty Note.",
      ),
  }),
  outputSchema: z.object({ message: z.string() }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  _meta: { "anthropic/alwaysLoad": true } as const,
};
