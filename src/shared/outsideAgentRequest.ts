import type { OutsideAgentRequest } from "../core/api";

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** An outside agent's request as a Mind records it, or null for anything malformed. */
export function outsideAgentRequestOf(record: Record<string, unknown>): OutsideAgentRequest | null {
  const { agent, pairingId, modelId, createdAt } = record;
  if (!isText(agent) || !isText(pairingId) || !isText(createdAt)) return null;
  return {
    source: "outside-agent",
    agent,
    pairingId,
    ...(isText(modelId) && { modelId }),
    createdAt,
    ...(record.requested === "edit" && { requested: "edit" as const }),
    ...(record.requested === "edit" &&
      isText(record.instruction) && { instruction: record.instruction }),
    ...(record.held === true && { held: true as const }),
    ...(record.pastSentence === true && { pastSentence: true as const }),
    ...(record.staging === true && { staging: true as const }),
    ...(record.fixAsk === true && { fixAsk: true as const }),
  };
}
