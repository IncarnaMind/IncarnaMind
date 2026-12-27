import type * as Y from "yjs";
import type { LiveDocument } from "../../shared/citations";
import { translate } from "../../shared/i18n";
import { missingNumberWords } from "../../shared/missingNumbers";
import type { MindFocus } from "../api";
import { wallWording } from "../checkRecord/wallWording";
import { withheldDocumentLabel } from "../checkRecord/withheldLabel";
import type { Language } from "../language";
import { type OutsideWallGate, outsideWallOmit } from "./checks/outsideWall";
import { readMind } from "./context";
import type { ContextCitations } from "./contextCitations";

export function readMindForModel(
  blocks: Y.XmlFragment,
  input: {
    name: string;
    focus: MindFocus | null;
    documents: readonly LiveDocument[];
    ids: ContextCitations;
    readsPictures: boolean;
    gate: OutsideWallGate | null;
    language: Language;
  },
) {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(input.language, key, params);
  const wall = input.gate ? { gate: input.gate, ...wallWording(t) } : undefined;
  const withheld = outsideWallOmit(blocks, input.gate);
  const transcriptNameForModel = withheld ? withheldDocumentLabel(t) : undefined;
  const reading = readMind(
    blocks,
    transcriptNameForModel ?? input.name,
    withheld ? null : input.focus,
    input.documents,
    input.ids,
    input.readsPictures,
    undefined,
    missingNumberWords(input.language),
    wall,
  );
  return { reading, ...(transcriptNameForModel && { transcriptNameForModel }) };
}
