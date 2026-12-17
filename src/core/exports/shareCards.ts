/** A Citation's card on a web page to share: the dialog its marker opens. */
import type { Translate } from "../../shared/locations";
import type { CardContent, CardRun, CitationCard } from "./citationCards";
import { escapeHtml, webLink } from "./printHtml";

export const MARKS: Readonly<Record<CitationCard["check"], string>> = {
  found: "✓",
  "not-found": "!",
  unsupported: "!",
  contradicted: "≠",
  "cant-check": "–",
  "not-checked": "–",
  checking: "–",
};

/** A date never breaks across lines, in Chinese least of all, where any character can end one. */
export const withDate = (text: string, date: string) =>
  escapeHtml(text).replace(escapeHtml(date), `<span class="date">${escapeHtml(date)}</span>`);

/** The card `id`, as its marker's `data-card` names it; `label` is what a screen reader calls both. */
export function cardHtml(
  id: string,
  label: string,
  card: CitationCard,
  date: string,
  t: Translate,
): string {
  const checked = card.dated ? ` · ${withDate(t("share.card.checked", { date }), date)}` : "";
  const close = t("share.card.close");
  const { check } = card;
  return [
    `<section class="card check-${check}" id="card-${id}" role="dialog" aria-label="${escapeHtml(label)}" tabindex="-1" hidden>`,
    '<div class="card-top"><div class="card-grab"></div>',
    '<div class="card-head">',
    `<span class="mark" aria-hidden="true">${MARKS[check]}</span>`,
    `<span class="card-heading">${escapeHtml(card.heading)}</span>`,
    `<button type="button" class="card-close" aria-label="${escapeHtml(close)}" title="${escapeHtml(close)}">×</button>`,
    "</div>",
    `<p class="card-source">${escapeHtml(card.source)}${checked}</p>`,
    card.verdict ? `<p class="card-verdict">${escapeHtml(card.verdict)}</p>` : "",
    card.changedAfterCited
      ? `<p class="card-verdict">${escapeHtml(t("citation.changedAfterCited"))}</p>`
      : "",
    "</div>",
    contentHtml(card.content, card.spoken, t),
    `<p class="card-swipe">${escapeHtml(t("share.card.swipe"))}</p>`,
    "</section>",
  ].join("");
}

const runsHtml = (runs: readonly CardRun[]) =>
  runs
    .map((run) =>
      run.quote ? `<mark class="quote">${escapeHtml(run.text)}</mark>` : escapeHtml(run.text),
    )
    .join("");

const small = (text: string) => `<p class="card-small">${escapeHtml(text)}</p>`;

function contentHtml(content: CardContent, spoken: string, t: Translate): string {
  const part = small(t("share.card.part"));
  switch (content.kind) {
    case "passage": {
      const { address } = content;
      const shown = address
        ? `<p class="card-address">${webLink(address) ? `<a href="${escapeHtml(address)}" rel="noreferrer">${escapeHtml(address)}</a>` : escapeHtml(address)}</p>`
        : "";
      return `<div class="card-body"><p class="card-passage">${runsHtml(content.runs)}</p></div>${shown}${part}`;
    }
    case "cells": {
      const head = content.columns.map((column) => `<th scope="col">${escapeHtml(column)}</th>`);
      const rows = content.rows.map(
        (row) =>
          `<tr><th scope="row">${escapeHtml(row.label)}</th>${row.cells
            .map((cell) =>
              cell.quote
                ? `<td class="quote">${escapeHtml(cell.text)}</td>`
                : `<td>${escapeHtml(cell.text)}</td>`,
            )
            .join("")}</tr>`,
      );
      return `<div class="card-body"><table class="card-cells"><thead><tr><td></td>${head.join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>${part}`;
    }
    case "lines": {
      const lines = content.lines.map(
        (line) =>
          `<li><span class="card-time">${escapeHtml(line.time)}</span>${line.speaker ? `<span class="card-speaker">${escapeHtml(line.speaker)}</span>` : ""}${runsHtml(line.runs)}</li>`,
      );
      return `<div class="card-body"><ul class="card-lines">${lines.join("")}</ul></div>${part}`;
    }
    case "quote":
      if (!content.text) return "";
      return `<div class="card-body"><p class="card-passage">“${escapeHtml(content.text)}”</p></div>${content.from === "scan" ? small(t("citation.scan")) : content.from === "picture" ? small(t("citation.picture")) : ""}`;
    case "picture": {
      const alt = t("share.card.pictureAlt", { source: spoken });
      const note = t(content.slide ? "share.card.slidePicture" : "share.card.pagePicture");
      return `<div class="card-picture"><svg viewBox="0 0 ${content.width} ${content.height}" role="img" aria-label="${escapeHtml(alt)}"><use href="#picture-${content.picture}"></use></svg></div>${small(note)}${content.scan ? small(t("citation.scan")) : ""}`;
    }
    case "missing":
      return `${content.quote ? `<div class="card-body"><p class="card-passage">“${escapeHtml(content.quote)}”</p></div>` : ""}${small(t("share.card.missing"))}`;
  }
}
