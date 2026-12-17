const COMMA_SEPARATOR = /^[^\S\r\n]*[,，、][^\S\r\n]*$/u;
const FOLLOWING_CLAUSE = /^[^\S\r\n]*(?![.,，、;；:：!?。！？…)\]】）」』”’]|$)\S/u;
const SPACE = /[^\S\r\n]/u;

export function citationSeparatorChanges(
  text: string,
  positions: readonly number[],
  dropped: ReadonlySet<number>,
  from: number,
  to: number,
): { remove: number[]; preserve: number[] } {
  const remove: number[] = [];
  const preserve: number[] = [];
  if (dropped.size === 0) return { remove, preserve };
  for (let start = 0; start < positions.length; ) {
    let end = start;
    while (end + 1 < positions.length) {
      const left = positions[end];
      const right = positions[end + 1];
      if (
        left === undefined ||
        right === undefined ||
        !COMMA_SEPARATOR.test(text.slice(left + 1, right))
      )
        break;
      end++;
    }
    const first = positions[start];
    const last = positions[end];
    if (end > start && first !== undefined && last !== undefined) {
      const keep = new Set<number>();
      let previous = -1;
      for (let i = start; i <= end; i++) {
        const at = positions[i];
        if (at === undefined || dropped.has(at)) continue;
        if (previous >= 0) keep.add(i - 1);
        previous = i;
      }
      // A separator can also be the comma before a following clause.
      if (previous < end && FOLLOWING_CLAUSE.test(text.slice(last + 1, to))) {
        keep.add(previous < 0 ? end - 1 : previous);
      }
      for (let i = start; i < end; i++) {
        if (keep.has(i)) continue;
        const left = positions[i];
        const right = positions[i + 1];
        if (left === undefined || right === undefined) continue;
        for (let at = left + 1; at < right; at++) remove.push(at);
      }
      if (dropped.has(first) && previous >= 0) {
        for (let at = first - 1; at >= from && SPACE.test(text.charAt(at)); at--) preserve.push(at);
      }
    }
    start = end + 1;
  }
  return { remove, preserve };
}
