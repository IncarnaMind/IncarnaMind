/** A Citation's source and a citation style's text as the print page and the shared page write them. */
import type { StyledRun } from "../api";
import type { Block, Footnote, HeadingEntry } from "../mindText";
import { chartSourcesCaption } from "./chartCaption";
import { escapeHtml } from "./escapeHtml";
import type { ExportLabels } from "./labels";
import { latexToMathMl } from "./math";

export type LinkTest = (href: string | null | undefined) => href is string;

/** Only links a PDF reader can follow without running anything. */
export const safeLink: LinkTest = (href): href is string =>
  typeof href === "string" && /^(https?:|mailto:)/i.test(href);

export const webLink: LinkTest = (href): href is string =>
  typeof href === "string" && /^https?:/i.test(href);

/** A style's formatted runs: italics, bold, small capitals, underlining, raised text and links. */
export function runsHtml(runs: readonly StyledRun[], isLink: LinkTest): string {
  return runs
    .map((run) => {
      if (run.text === "") return "";
      let html = escapeHtml(run.text);
      if (run.script) html = `<${run.script}>${html}</${run.script}>`;
      if (run.smallCaps) html = `<span class="small-caps">${html}</span>`;
      if (run.underline) html = `<u>${html}</u>`;
      if (run.bold) html = `<b>${html}</b>`;
      if (run.italic) html = `<i>${html}</i>`;
      if (isLink(run.link)) html = `<a href="${escapeHtml(run.link)}">${html}</a>`;
      return html;
    })
    .join("");
}

/** The words of an unverified Citation's marker, after its source. */
export const unverifiedHtml = (labels: ExportLabels) =>
  ` <span class="unverified">${escapeHtml(labels.unverified)}</span>`;

export const checkedHtml = (lines: readonly string[] | undefined): string =>
  (lines ?? []).map((line) => `<br><span class="checked-by">${escapeHtml(line)}</span>`).join("");

/** A Citation's source, as its footnote says it; a web page's address is a link. */
export function sourceHtml(
  footnote: Footnote,
  labels: ExportLabels,
  isLink: LinkTest = safeLink,
): string {
  const link = footnote.link;
  let html = escapeHtml(footnote.source);
  if (isLink(link) && footnote.source.includes(link)) {
    const at = footnote.source.lastIndexOf(link);
    html =
      escapeHtml(footnote.source.slice(0, at)) +
      `<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>` +
      escapeHtml(footnote.source.slice(at + link.length));
  }
  return footnote.unverified ? html + unverifiedHtml(labels) : html;
}

/**
 * What a Chart's caption says under its title: its sources by name, each through `named`, and the
 * values it calculated, left uncited or cut; "" when it says nothing.
 */
export function chartSourcesLine(
  block: Extract<Block, { kind: "chart" }>,
  labels: ExportLabels,
  isLink: LinkTest,
  named: (footnote: Footnote, name: string) => string,
): string {
  const said: string[] = [];
  const cited = chartSourcesCaption(
    block.sources,
    labels,
    (each) =>
      each.kind === "citation"
        ? named(each.footnote, sourceHtml(each.footnote, labels, isLink))
        : runsHtml(each.runs, isLink) + (each.unverified ? unverifiedHtml(labels) : ""),
    escapeHtml,
  );
  if (cited) said.push(cited);
  if (block.calculated > 0) said.push(escapeHtml(labels.chartCalculated(block.calculated)));
  if (block.uncited > 0) said.push(escapeHtml(labels.chartUncited(block.uncited)));
  const { rows, cutFrom } = block.chart.data;
  if (cutFrom !== null) said.push(escapeHtml(labels.chartCut(rows.length, cutFrom)));
  return said.join(" ");
}

/** A table of contents as the page draws it: its heading, then the Note's headings indented. */
export function tocHtml(entries: readonly HeadingEntry[], labels: ExportLabels): string {
  if (entries.length === 0) return "";
  const lowest = Math.min(...entries.map((entry) => entry.level));
  const items = entries
    .map(
      (entry) =>
        `<li class="toc-entry toc-level-${entry.level}" style="padding-left:${(entry.level - lowest) * 16}px">${escapeHtml(entry.text)}</li>`,
    )
    .join("");
  return `<nav class="toc"><p class="toc-title">${escapeHtml(labels.contents)}</p><ul>${items}</ul></nav>`;
}

export function imageHtml(src: string, alt: string): string {
  // Only pictures held in the Mind: the print page fetches nothing.
  if (src.startsWith("data:image/"))
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`;
  return alt ? `<span class="image-missing">[${escapeHtml(alt)}]</span>` : "";
}

export function mathHtml(latex: string, display: boolean): string {
  const mathml = latexToMathMl(latex, display);
  if (mathml) return display ? `<div class="math-display">${mathml}</div>` : mathml;
  const source = display ? latex : `$${latex}$`;
  return display
    ? `<pre class="math-source">${escapeHtml(source)}</pre>`
    : `<code class="math-source">${escapeHtml(source)}</code>`;
}
