import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { quotedName } from "../../shared/naming";
import type { AgentAsk } from "../api";
import { NotFoundError } from "../errors";
import type { RequestNamed } from "./requests";

type Say = (key: MessageKey, params?: MessageParams) => string;

/** Builds the handed-over line and stored request for a deck slide edit (#4170). */
export function buildDeckEditRequest(
  edit: Extract<AgentAsk, { kind: "deck-edit" }>,
  nameOf: (kind: "folder" | "document", id: string) => string | null,
  say: Say,
): {
  line: string;
  request: string;
  named: RequestNamed;
  sentences: { sentence: string; checkId: string | null }[];
} {
  const name = nameOf("document", edit.documentId);
  if (!name) throw new NotFoundError({ key: "error.document.notFound" });
  const target = edit.shapeId
    ? edit.shapeName
      ? say("agents.ask.deckEdit.targetNamed", {
          slide: edit.slide,
          shapeId: edit.shapeId,
          shape: edit.shapeName,
        })
      : say("agents.ask.deckEdit.targetShape", {
          slide: edit.slide,
          shapeId: edit.shapeId,
        })
    : say("agents.ask.deckEdit.targetSlide", { slide: edit.slide });
  const line = say("agents.ask.line.deckEdit", {
    title: quotedName(name),
    slide: edit.slide,
    instruction: edit.instruction,
  });
  const rules = [
    say("agents.ask.deckEdit.deck", { name, id: edit.documentId }),
    say("agents.ask.deckEdit.target", { target }),
    say("agents.ask.deckEdit.rule"),
  ].join("\n\n");
  const instruction = say("agents.ask.deckEdit.request", { instruction: edit.instruction });
  const current = edit.text ? say("agents.ask.deckEdit.currentText", { text: edit.text }) : "";
  const withInstruction = `${rules}\n\n${instruction}`;
  const fullText = current ? `${withInstruction}\n\n${current}` : withInstruction;
  return {
    line,
    request: fullText,
    named: {
      open: [edit.documentId],
      documents: [edit.documentId],
      folders: [],
      instructionStart: rules.length + 2,
      ...(current !== "" && { selectionStart: withInstruction.length + 2 }),
    },
    sentences: [],
  };
}
