/** A Citation's source and a citation style's text as Markdown writes them. */
import { escapeMarkdownText } from "../../shared/markdownText";
import type { StyledRun } from "../api";
import type { Footnote, Inline } from "../mindText";
import { chartSourcesCaption } from "./chartCaption";
import type { ExportLabels } from "./labels";

/** Whether each parenthesis of an address is closed, as Markdown takes them in a link. */
const PAIRED = /^[^()]*(?:\([^()]*(?:\([^()]*\)[^()]*)*\)[^()]*)*$/;

/** A link or image destination: spaces, and parentheses that aren't in pairs, would end it early. */
export const destination = (url: string) =>
  url.replace(
    PAIRED.test(url) ? /[ <>]/g : /[ ()<>]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );

/**
 * Text a citation style formatted: italics, bold and links as Markdown has them, raised and
 * lowered text as HTML (`<sup>`), which CommonMark keeps; small capitals and underlining have
 * no Markdown and are left as text.
 */
export function runsMarkdown(runs: readonly StyledRun[], table: boolean): string {
  return runs
    .map((run) => {
      if (run.text === "") return "";
      let text = escapeMarkdownText(run.text, table);
      if (run.script) text = `<${run.script}>${text}</${run.script}>`;
      if (run.bold) text = `**${text}**`;
      if (run.italic) text = `*${text}*`;
      if (run.link && /^(https?:|mailto:)/i.test(run.link)) {
        text = `[${text}](${destination(run.link)})`;
      }
      return text;
    })
    .join("");
}

/** A Citation's source, as its footnote says it, e.g. "Tides, p. 2 [unverified]". */
export function citationSource(footnote: Footnote, labels: ExportLabels, withCite = true): string {
  const marker = footnote.unverified ? ` ${labels.unverified}` : "";
  const cite = withCite && footnote.agentCite ? `${footnote.agentCite} ` : "";
  return `${cite}${escapeMarkdownText(footnote.source, false)}${marker}`;
}

/** A Chart's sources named in its caption, taking no number (#2412). */
export const chartCaptionMarkdown = (sources: readonly Inline[], labels: ExportLabels): string =>
  chartSourcesCaption(
    sources,
    labels,
    (each) =>
      each.kind === "citation"
        ? citationSource(each.footnote, labels, false)
        : runsMarkdown(each.runs, false) +
          (each.unverified ? ` ${escapeMarkdownText(labels.unverified, false)}` : ""),
    (words) => escapeMarkdownText(words, false),
  );
