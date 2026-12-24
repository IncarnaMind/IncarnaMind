import { useState } from "react";
import type { ReferenceCheck, ReferenceService } from "../../../core/api";
import { formatNames } from "../../../shared/references";
import { ChevronRightLineIcon } from "../components/icons";
import { useLanguage, useT } from "../i18n";
import type { Translate } from "../objects";

/** Each service by its name, which no language translates. */
export const SERVICE_NAMES: Readonly<Record<ReferenceService, string>> = {
  crossref: "Crossref",
  openalex: "OpenAlex",
  arxiv: "arXiv",
};

/** A checked reference, with the Block it is in. */
export type ListedCheck = ReferenceCheck & { blockId: string };

/** The order the list shows marks in: surest sign of an invented reference first. */
const ORDER: readonly ReferenceCheck["mark"][] = [
  "not-found",
  "not-listed",
  "mismatch",
  "not-checked",
  "found",
];

/** The marks that need a look: listed first, and opening the list at once. */
export const NEEDS_A_LOOK: ReadonlySet<ReferenceCheck["mark"]> = new Set(
  ORDER.filter((mark) => mark !== "found"),
);

/** How many of a found work's authors its record line names before "et al.". */
const AUTHORS_SHOWN = 3;

/** The dot each mark shows, in DESIGN.md's status colours; red is kept for a contradicted claim (#648). */
const MARK_DOT: Record<ReferenceCheck["mark"], string> = {
  found: "bg-success",
  mismatch: "bg-attention",
  "not-listed": "bg-attention",
  "not-found": "bg-attention",
  "not-checked": "bg-ink-placeholder",
};

/**
 * The record a checked reference matched, under it: for one found, its
 * title, authors and year; for any, its DOI, which opens the work.
 */
function RecordLine({
  record,
  found,
}: {
  record: NonNullable<ReferenceCheck["record"]>;
  found: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  const names = formatNames(record.authors.slice(0, AUTHORS_SHOWN), language);
  const parts = found
    ? [
        record.title,
        record.authors.length > AUTHORS_SHOWN ? t("references.record.etAl", { names }) : names,
        record.year === null ? "" : String(record.year),
      ].filter(Boolean)
    : [];
  if (parts.length === 0 && !record.doi) return null;
  return (
    <p data-testid="reference-record" className="mind-reference-record">
      {parts.join(" · ")}
      {parts.length > 0 && record.doi && " · "}
      {record.doi && (
        <a
          href={`https://doi.org/${record.doi}`}
          target="_blank"
          rel="noreferrer"
          data-testid="reference-doi"
          className="mind-reference-link"
        >
          {record.doi}
        </a>
      )}
    </p>
  );
}

/** What a reference's mark says under it: how it differs, or what a miss can mean. */
function details(reference: ListedCheck, t: Translate): { text: string; title?: string }[] {
  if (reference.mark === "not-listed") {
    return [{ text: t("references.notListed.detail"), title: t("references.notListed.why") }];
  }
  const service = reference.service ? SERVICE_NAMES[reference.service] : "";
  return reference.differences.map((difference) => ({
    text:
      difference.field === "year"
        ? t("references.difference.year.cited", {
            cited: difference.cited ?? "",
            found: difference.found,
            service,
          })
        : t(
            difference.field === "title"
              ? "references.difference.title"
              : "references.difference.authors",
            { found: difference.found, service },
          ),
  }));
}

/** The mark as its line says it: which service found it, or why it wasn't checked. */
function markText(reference: ListedCheck, t: Translate): string {
  const service = reference.service ? SERVICE_NAMES[reference.service] : "";
  return reference.mark === "not-checked" && reference.reason
    ? t(`references.reason.${reference.reason}`, { service })
    : t(`references.mark.${reference.mark}`, { service });
}

function ReferenceRow({
  reference,
  onShow,
  t,
}: {
  reference: ListedCheck;
  onShow(reference: ListedCheck): void;
  t: Translate;
}) {
  return (
    <li>
      <button
        type="button"
        data-testid="reference-check"
        data-mark={reference.mark}
        className="mind-reference"
        onClick={() => onShow(reference)}
      >
        <span className="mind-reference-text" title={reference.reference}>
          {reference.reference}
        </span>
        <span className="mind-reference-reason">{markText(reference, t)}</span>
        {details(reference, t).map((detail) => (
          <span key={detail.text} title={detail.title} className="mind-reference-detail">
            {detail.text}
          </span>
        ))}
      </button>
      {reference.record && (
        <RecordLine record={reference.record} found={reference.mark === "found"} />
      )}
    </li>
  );
}

/**
 * A checked reference list's entries, grouped by result: not found first, then mismatches, then
 * unchecked, with found entries folded into a single expandable row. Each row leads with the
 * reference itself on one line so the list can be scanned, with its reason underneath.
 */
export function ReferenceCheckList({
  references,
  onShow,
}: {
  references: readonly ListedCheck[];
  onShow(reference: ListedCheck): void;
}) {
  const t = useT();
  const language = useLanguage();
  const [foundOpen, setFoundOpen] = useState(false);
  const format = (value: number) => new Intl.NumberFormat(language).format(value);

  const notFound = references.filter((reference) => reference.mark === "not-found");
  const notListed = references.filter((reference) => reference.mark === "not-listed");
  const mismatch = references.filter((reference) => reference.mark === "mismatch");
  const notChecked = references.filter((reference) => reference.mark === "not-checked");
  const found = references.filter((reference) => reference.mark === "found");

  const groups: {
    key: string;
    label: string;
    dot: string;
    items: readonly ListedCheck[];
  }[] = [
    ...(notFound.length > 0
      ? [
          {
            key: "not-found",
            label: t(notFound.length === 1 ? "references.notFound.one" : "references.notFound", {
              count: format(notFound.length),
            }),
            dot: MARK_DOT["not-found"],
            items: notFound,
          },
        ]
      : []),
    ...(notListed.length > 0
      ? [
          {
            key: "not-listed",
            label: t(notListed.length === 1 ? "references.notListed.one" : "references.notListed", {
              count: format(notListed.length),
            }),
            dot: MARK_DOT["not-listed"],
            items: notListed,
          },
        ]
      : []),
    ...(mismatch.length > 0
      ? [
          {
            key: "mismatch",
            label: t(mismatch.length === 1 ? "references.mismatch.one" : "references.mismatch", {
              count: format(mismatch.length),
            }),
            dot: MARK_DOT.mismatch,
            items: mismatch,
          },
        ]
      : []),
    ...(notChecked.length > 0
      ? [
          {
            key: "not-checked",
            label: t(
              notChecked.length === 1 ? "references.notChecked.one" : "references.notChecked",
              { count: format(notChecked.length) },
            ),
            dot: MARK_DOT["not-checked"],
            items: notChecked,
          },
        ]
      : []),
  ];

  return (
    <section
      data-testid="references-list"
      aria-label={t("references.listLabel")}
      className="mind-references"
    >
      {groups.map((group) => (
        <div
          key={group.key}
          className="mind-reference-group"
          data-testid={`references-group-${group.key}`}
        >
          <div className="mind-reference-group-head">
            <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${group.dot}`} />
            <span>{group.label}</span>
          </div>
          <ul className="mind-reference-group-list">
            {group.items.map((reference) => (
              <ReferenceRow
                key={`${reference.blockId}\n${reference.reference}`}
                reference={reference}
                onShow={onShow}
                t={t}
              />
            ))}
          </ul>
        </div>
      ))}
      {found.length > 0 && (
        <div className="mind-reference-group" data-testid="references-group-found">
          <button
            type="button"
            data-testid="references-found-toggle"
            aria-expanded={foundOpen}
            className="mind-reference-found-toggle"
            onClick={() => setFoundOpen((was) => !was)}
          >
            <ChevronRightLineIcon
              className={`size-3.5 shrink-0 text-ink-meta${foundOpen ? " rotate-90" : ""}`}
            />
            <span>
              {t(found.length === 1 ? "references.found.one" : "references.found", {
                count: format(found.length),
              })}
            </span>
          </button>
          {foundOpen && (
            <ul className="mind-reference-group-list">
              {found.map((reference) => (
                <ReferenceRow
                  key={`${reference.blockId}\n${reference.reference}`}
                  reference={reference}
                  onShow={onShow}
                  t={t}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
