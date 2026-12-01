import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useNoteAsks } from "../../ownAiInNote";
import { QuestionCard } from "./OwnAsk";

let alone: { root: Root; box: HTMLElement } | null = null;

/**
 * For the smoke tests (#3988): draws the card of the question a conversation waits on a second time,
 * alone in a box of `size` fixed at the window's top left, with no Note around it, as another host
 * might. The box stays for the next call, scrolled as it was, as the box a question comes after
 * another in; null takes it away. The id of the question drawn, in place on return; null where none
 * waits.
 */
export function askCardAlone(size: { width: number; height: number } | null): string | null {
  if (!size) {
    alone?.root.unmount();
    alone?.box.remove();
    alone = null;
    return null;
  }
  const ask = Object.values(useNoteAsks.getState().byConversation).find(
    (each) => each.state === "working" && each.questions.length > 0,
  );
  const question = ask?.questions[0];
  if (!ask || !question) return null;
  if (!alone) {
    const box = document.createElement("div");
    box.dataset.testid = "ask-card-alone";
    box.className = "note-ask-panel-body";
    Object.assign(box.style, {
      position: "fixed",
      left: "16px",
      top: "16px",
      maxHeight: "none",
      zIndex: "1000",
      background: "var(--color-sheet)",
    });
    const host = document.createElement("div");
    box.append(host);
    document.body.append(box);
    alone = { root: createRoot(host), box };
  }
  const { root, box } = alone;
  box.style.width = `${size.width}px`;
  box.style.height = `${size.height}px`;
  // Drawn by the time it returns: else a test that looks at once finds the question before it.
  flushSync(() =>
    root.render(
      <QuestionCard
        key={question.id}
        question={question}
        agent={ask.agent || "Claude Code"}
        mindId={ask.mindId}
        conversationId={ask.conversationId}
      />,
    ),
  );
  return question.id;
}
