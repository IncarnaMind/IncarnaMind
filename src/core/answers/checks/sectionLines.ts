export interface SplitSection {
  readonly own: boolean;
  readonly scope?: string;
  readonly lines: readonly string[];
}

function clipTail(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return max <= 1 ? "…" : `…${flat.slice(-(max - 1)).trimStart()}`;
}

function clipAboveLines(parts: readonly string[], max: number): string | undefined {
  const cleaned = parts.map((each) => each.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (cleaned.length === 0) return undefined;
  const kept: string[] = [];
  let len = 0;
  for (let i = cleaned.length - 1; i >= 0; i--) {
    const part = cleaned[i] ?? "";
    const sep = kept.length > 0 ? 1 : 0;
    if (len + sep + part.length <= max) {
      kept.unshift(part);
      len += sep + part.length;
    } else {
      const room = max - len - sep;
      if (room >= 4) kept.unshift(clipTail(part, room));
      break;
    }
  }
  return kept.length > 0 ? kept.join("\n") : undefined;
}

/**
 * Splits `sectionsAbove` lines into opening lines (top/outer) and lead-in lines (own section + nested
 * lists, #4873). `merged` is both cut together at `max`, as results stored before #4873 were tied.
 */
export function splitSectionLines(
  sections: readonly SplitSection[],
  nestedLeads: readonly string[],
  max: number,
): { opening?: string; above?: string; merged?: string; openingScopes?: readonly string[] } {
  const openingLines: string[] = [];
  const openingScopeSet = new Set<string>();
  const leadLines: string[] = [];
  for (let i = sections.length - 1; i >= 0; i--) {
    const section = sections[i];
    if (!section) continue;
    let added = false;
    for (let j = section.lines.length - 1; j >= 0; j--) {
      const line = section.lines[j];
      if (!line) continue;
      if (section.own) leadLines.push(line);
      else {
        openingLines.push(line);
        added = true;
      }
    }
    if (added && section.scope) openingScopeSet.add(section.scope);
  }
  for (const lead of nestedLeads) if (lead) leadLines.push(lead);
  const opening = clipAboveLines(openingLines, max);
  const above = clipAboveLines(leadLines, max);
  const merged = clipAboveLines([...openingLines, ...leadLines], max);
  const openingScopes = opening && openingScopeSet.size > 0 ? [...openingScopeSet] : undefined;
  return {
    ...(opening && { opening }),
    ...(above && { above }),
    ...(merged && { merged }),
    ...(openingScopes && { openingScopes }),
  };
}
