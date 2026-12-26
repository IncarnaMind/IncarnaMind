import type { AgentCheckFrame, AgentCheckSentence } from "./checkTypes";

/** Put each table's heading beside its first item when a page mixes tables. */
export function tablePageHeadings(
  sentences: readonly AgentCheckSentence[],
  frames: readonly AgentCheckFrame[] | undefined,
): AgentCheckSentence[] {
  const byId = new Map((frames ?? []).map((frame) => [frame.id, frame]));
  const headingOf = (sentence: AgentCheckSentence) => {
    const frame = sentence.frame === undefined ? undefined : byId.get(sentence.frame);
    if (!frame || !(frame.headers || frame.firstRow || frame.rowLine)) return "";
    return [
      ...new Set([frame.heading, frame.table, frame.headers ?? frame.firstRow].filter(Boolean)),
    ].join("\n");
  };
  const headings = sentences.map(headingOf);
  if (new Set(headings.filter(Boolean)).size < 2) return [...sentences];
  let previous = "";
  return sentences.map((sentence, index) => {
    const heading = headings[index];
    if (!heading) {
      previous = "";
      return sentence;
    }
    if (heading === previous) return sentence;
    previous = heading;
    const { n, ...rest } = sentence;
    return { n, tableHeading: heading, ...rest };
  });
}
