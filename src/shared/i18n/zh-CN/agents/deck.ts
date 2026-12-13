import type { messages as english } from "../../en/agents/deck";

export const messages = {
  "agents.deck.fromShape": "fromShape 必须是非负整数。",
  "agents.deck.left.one":
    "这不是整份幻灯片：共 {total} 张，还剩 1 张（第 {first} 张）。请调用 read_deck，slides 设为 [{first}]。",
  "agents.deck.left.other":
    "这不是整份幻灯片：共 {total} 张，还剩 {count} 张（第 {first}–{last} 张）。请调用 read_deck，把 slides 设为 nextSlides 中的后续页码。",
  "agents.deck.notADeck": "这篇文档不是 PowerPoint 演示文稿。",
  "agents.deck.notAvailable": "这里无法编辑演示文稿。",
  "agents.deck.proposeLeft.one":
    "为免结果过长，还有 1 条提醒没有列出（{overflow} 处超出文本框、{unfound} 个未找到的引用）：请在 IncarnaMind 中查看待确认的幻灯片修改，或减少单次修改的页数。",
  "agents.deck.proposeLeft.other":
    "为免结果过长，还有 {count} 条提醒没有列出（{overflow} 处超出文本框、{unfound} 个未找到的引用）：请在 IncarnaMind 中查看待确认的幻灯片修改，或减少单次修改的页数。",
  "agents.deck.shapeClipped":
    "第 {slide} 张幻灯片的某个形状或演讲者备注已截断以控制长度：调用 read_passages 可读取全文。",
  "agents.deck.shapesLeft.one":
    "第 {slide} 张幻灯片还有 1 个形状放不下：请调用 read_deck，slides 设为 [{slide}]，fromShape 设为 {fromShape}。",
  "agents.deck.shapesLeft.other":
    "第 {slide} 张幻灯片还有 {count} 个形状放不下：请调用 read_deck，slides 设为 [{slide}]，fromShape 设为 {fromShape}。",
  "agents.deck.unavailable": "暂时无法读取这份演示文稿。",
} satisfies Record<keyof typeof english, string>;
