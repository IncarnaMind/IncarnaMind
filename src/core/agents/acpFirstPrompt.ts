/**
 * Delivers multi-line Note instructions in the first JSON-RPC prompt rather than on argv: the
 * request as an ACP program is first sent it, which a bound on its size counts (#4341).
 */
export function formatAcpFirstPrompt(instructions: string, prompt: string): string {
  const trimmed = instructions.trim();
  if (trimmed === "") return prompt;
  return `<instructions>\n${trimmed}\n</instructions>\n\n${prompt}`;
}
