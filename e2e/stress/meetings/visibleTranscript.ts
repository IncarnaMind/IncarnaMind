export function visibleTranscriptLines(
  sheet: Element,
  viewport: { width: number; height: number },
): { count: number; latest: number } {
  const container = sheet.getBoundingClientRect();
  const intersects = (rect: DOMRect) =>
    rect.bottom > Math.max(0, container.top) &&
    rect.top < Math.min(viewport.height, container.bottom) &&
    rect.right > 0 &&
    rect.left < viewport.width;
  const visible = [...sheet.querySelectorAll("[data-turn-group]")]
    .filter((group) => intersects(group.getBoundingClientRect()))
    .flatMap((group) => [...group.querySelectorAll('[data-testid="transcript-line"]')])
    .filter((line) => intersects(line.getBoundingClientRect()));
  return {
    count: visible.length,
    latest: Math.max(0, ...visible.map((line) => Number(line.getAttribute("data-end")) || 0)),
  };
}
