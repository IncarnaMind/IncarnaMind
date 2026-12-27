import * as Y from "yjs";
import { translate } from "../../shared/i18n";
import { outsideWallOmit } from "../answers/checks/outsideWall";
import { GENERATED_MARK } from "../api";
import { withheldDocumentLabel } from "../checkRecord/withheldLabel";
import type { MeetingFillOptions } from "./fill";

export function readLine(element: Y.XmlElement): { text: string; generated: boolean } {
  let text = "";
  let generated = true;
  for (const child of element.toArray()) {
    if (!(child instanceof Y.XmlText)) continue;
    for (const part of child.toDelta() as {
      insert: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      if (typeof part.insert !== "string" || part.insert.trim() === "") {
        text += typeof part.insert === "string" ? part.insert : "";
        continue;
      }
      text += part.insert;
      if (!part.attributes?.[GENERATED_MARK]) generated = false;
    }
  }
  return { text: text.trim(), generated };
}

export function createFillWall<L extends { text: string }>(
  options: Pick<MeetingFillOptions, "content" | "wallGateFor" | "language">,
  findLine: (blocks: Y.XmlFragment, line: L) => Y.XmlElement | null,
) {
  const { content } = options;
  const givenLines = (mindId: string, lines: readonly L[]): readonly L[] => {
    const gate = options.wallGateFor?.(mindId) ?? null;
    if (!gate) return lines;
    return content.read(mindId, (blocks) => {
      const omit = outsideWallOmit(blocks, gate);
      return lines.map((line) => {
        const element = findLine(blocks, line);
        if (element && !omit?.elements.has(element)) return line;
        return {
          ...line,
          text: withheldDocumentLabel((key, params) => translate(options.language(), key, params)),
        };
      });
    });
  };
  const writableLines = (
    mindId: string,
    blocks: Y.XmlFragment,
    lines: readonly L[],
  ): readonly L[] => {
    const gate = options.wallGateFor?.(mindId) ?? null;
    if (!gate) return lines;
    const omit = outsideWallOmit(blocks, gate);
    return lines.filter((line) => {
      const element = findLine(blocks, line);
      return element !== null && !omit?.elements.has(element);
    });
  };
  return { givenLines, writableLines };
}
