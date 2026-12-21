import type { NoteAction, NoteActionOurTool } from "../api";
import { handedTitleOf } from "./handedFiles";

export interface OurToolTargetContext {
  currentMindId: string;
  titleOf(mindId: string): string;
  documentNameOf(documentId: string): string;
}

const fieldOf = (input: NoteAction["input"], name: string): string =>
  input?.find((entry) => entry.name === name)?.value.trim() ?? "";

/**
 * Resolves the target Note, Document, file, or query for an ask card targeting one of
 * IncarnaMind's own Tools (#4850). Actions without `ourTool` are returned unchanged.
 */
export function enrichOurToolAction(action: NoteAction, ctx: OurToolTargetContext): NoteAction {
  if (action.kind !== "tool" || !action.ourTool) return action;
  const { tool } = action.ourTool;
  const enriched = resolveOurTool(tool, action.input, ctx);
  return { ...action, ourTool: enriched };
}

function resolveOurTool(
  tool: NoteActionOurTool["tool"],
  input: NoteAction["input"],
  ctx: OurToolTargetContext,
): NoteActionOurTool {
  if (tool === "check_this_note") {
    const title = ctx.titleOf(ctx.currentMindId).trim();
    return {
      tool,
      mindId: ctx.currentMindId,
      thisNote: true,
      ...(title !== "" && { target: title }),
    };
  }
  if (
    tool === "read_mind" ||
    tool === "propose_changes" ||
    tool === "check_mind" ||
    tool === "check_mind_yourself"
  ) {
    const targetMindId = fieldOf(input, "mindId");
    if (targetMindId === "") return { tool };
    const title = ctx.titleOf(targetMindId).trim();
    if (targetMindId === ctx.currentMindId) {
      return {
        tool,
        mindId: targetMindId,
        thisNote: true,
        ...(title !== "" && { target: title }),
      };
    }
    return title !== "" ? { tool, mindId: targetMindId, target: title } : { tool };
  }
  if (tool === "create_mind") {
    const title = fieldOf(input, "title");
    return title !== "" ? { tool, target: title } : { tool };
  }
  if (tool === "read_passages" || tool === "read_deck" || tool === "propose_deck_changes") {
    const docId = fieldOf(input, "documentId");
    const name = docId !== "" ? ctx.documentNameOf(docId).trim() : "";
    return name !== "" ? { tool, target: name } : { tool };
  }
  if (tool === "search") {
    const query = fieldOf(input, "query");
    return query !== "" ? { tool, target: query } : { tool };
  }
  if (tool === "hand_over_file") {
    const path = fieldOf(input, "path");
    const name = path !== "" ? handedTitleOf(path) : "";
    return name !== "" ? { tool, target: name } : { tool };
  }
  if (tool === "save_as_word") {
    const title = fieldOf(input, "title");
    const targetMindId = fieldOf(input, "mindId");
    const name = title || (targetMindId !== "" ? ctx.titleOf(targetMindId).trim() : "");
    return name !== "" ? { tool, target: name } : { tool };
  }
  return { tool };
}
