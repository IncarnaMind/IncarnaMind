import type { AgentCheckFrame, AgentCheckSentence } from "./checkTypes";

/** Put table headings beside their first items without adding to the page. */
export function tablePageHeadings(
  sentences: readonly AgentCheckSentence[],
  frames: readonly AgentCheckFrame[] | undefined,
): { frames?: AgentCheckFrame[]; sentences: AgentCheckSentence[] } {
  const byId = new Map((frames ?? []).map((frame) => [frame.id, frame]));
  const fieldsOf = (frame: AgentCheckFrame | undefined) => {
    if (!frame || !(frame.headers || frame.firstRow || frame.rowLine)) return undefined;
    const { heading, table, headers, firstRow } = frame;
    return {
      ...(heading !== undefined && { heading }),
      ...(table !== undefined && { table }),
      ...(headers !== undefined && { headers }),
      ...(firstRow !== undefined && { firstRow }),
    };
  };
  const fields = sentences.map((sentence) => fieldsOf(byId.get(sentence.frame ?? -1)));
  const keys = fields.map((value) => (value ? JSON.stringify(value) : ""));
  if (new Set(keys.filter(Boolean)).size < 2)
    return {
      ...(frames && frames.length > 0 && { frames: [...frames] }),
      sentences: [...sentences],
    };
  const moved = new Set<number>();
  const shown = sentences.map((sentence, index) => {
    const frame = sentence.frame;
    if (!keys[index] || frame === undefined || moved.has(frame)) return sentence;
    moved.add(frame);
    const { n, ...rest } = sentence;
    return { n, ...fields[index], ...rest };
  });
  const remaining = frames?.map((frame) => {
    if (!moved.has(frame.id)) return frame;
    const { heading, table, headers, firstRow, ...rest } = frame;
    return rest;
  });
  return { ...(remaining && remaining.length > 0 && { frames: remaining }), sentences: shown };
}
