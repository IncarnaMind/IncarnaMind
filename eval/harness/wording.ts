/**
 * What the outside harnesses are told about IncarnaMind (README.md): the MCP
 * server's own instructions and its Agent Skill, as the app ships them, with
 * what they say about the Tool the bake-off hides taken out: `show_citation` opens a
 * window the bake-off has none of.
 */
import { SERVER_INSTRUCTIONS } from "../../src/core/agents/mcp";
import { SKILL_MARKDOWN } from "../../src/core/agents/skill";
import type { AgentToolName } from "../../src/core/api";

/** The Tools every outside harness gets, from IncarnaMind's MCP server. */
export const HARNESS_TOOLS: readonly AgentToolName[] = [
  "search",
  "read_passages",
  "cite",
  "check_citations",
  "list_minds",
  "read_mind",
];

const HIDDEN: readonly AgentToolName[] = ["show_citation"];

const mentionsHidden = (text: string) => HIDDEN.some((tool) => text.includes(`\`${tool}\``));

/** The server's instructions, without its lines on the hidden Tool. */
export const HARNESS_INSTRUCTIONS = SERVER_INSTRUCTIONS.split("\n")
  .filter((line) => !mentionsHidden(line))
  .join("\n");

/**
 * The Agent Skill's text without its front matter, and without its sentences
 * on the hidden Tool: each harness is given it as instructions of its own,
 * since with its built-in Tools off it can't open a Skill's file.
 */
const skill = SKILL_MARKDOWN.replace(/^---\n[\s\S]*?\n---\n+/, "")
  .split("\n\n")
  .map((paragraph) =>
    paragraph
      .split(/(?<=\.) (?=`)/)
      .filter((sentence) => !mentionsHidden(sentence))
      .join(" "),
  )
  .filter((paragraph) => paragraph.trim() !== "")
  .join("\n\n")
  .trim();

export const HARNESS_SKILL = `${skill}\n\nYour final response is the draft IncarnaMind will check. Return that draft with the exact Citation tokens you checked.`;
