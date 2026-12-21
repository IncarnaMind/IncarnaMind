import { useState } from "react";
import { formatDate, formatFullDateTime } from "../../../shared/dates";
import type {
  ObsidianPropertyScalar,
  ObsidianPropertyValue,
  ObsidianProperties as PropertiesData,
} from "../../../shared/obsidian";
import { ChevronDownLineIcon, ChevronRightLineIcon } from "../components/icons";
import { useLanguage, useT } from "../i18n";

function formatScalarDate(value: string, hasTime: boolean, language: "en" | "zh-CN"): string {
  if (!hasTime) {
    const formatted = formatDate(`${value}T12:00:00Z`, language, { timeZone: "UTC" });
    return formatted || value;
  }
  const formatted = formatFullDateTime(value, language);
  return formatted || value;
}

function ScalarValue({
  scalar,
  language,
}: {
  scalar: ObsidianPropertyScalar;
  language: "en" | "zh-CN";
}) {
  switch (scalar.kind) {
    case "boolean":
      return (
        <input
          type="checkbox"
          checked={scalar.value}
          disabled
          readOnly
          tabIndex={-1}
          className="obsidian-property-checkbox"
        />
      );
    case "number":
      return <span className="tabular-nums">{String(scalar.value)}</span>;
    case "date":
      return <span>{formatScalarDate(scalar.value, scalar.hasTime, language)}</span>;
    case "empty":
      return <span className="obsidian-property-empty">—</span>;
    case "text":
      return <span>{scalar.value}</span>;
  }
}

function PropertyValue({
  value,
  language,
}: {
  value: ObsidianPropertyValue;
  language: "en" | "zh-CN";
}) {
  if (value.kind !== "list") return <ScalarValue scalar={value} language={language} />;
  if (value.items.length === 0) return <span className="obsidian-property-empty">—</span>;
  return (
    <span className="obsidian-property-list">
      {value.items.map((item, idx) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list items come in fixed front matter order
        <span key={idx} className="obsidian-property-chip">
          <ScalarValue scalar={item} language={language} />
        </span>
      ))}
    </span>
  );
}

/**
 * Obsidian YAML front matter above a vault note: folded as one "Properties" (属性) row by default;
 * open, a plain two-column list of names and values. Broken YAML stays shown as written (#576).
 */
export function ObsidianProperties({ properties }: { properties: PropertiesData }) {
  const t = useT();
  const language = useLanguage();
  const [open, setOpen] = useState(false);

  if (properties.kind === "none") return null;
  if (properties.kind === "broken") {
    return (
      <pre
        className="document-front-matter obsidian-properties-broken"
        data-testid="obsidian-properties-broken"
        data-quote-skip=""
      >
        {properties.raw}
      </pre>
    );
  }

  return (
    <section className="obsidian-properties" data-testid="obsidian-properties" data-quote-skip="">
      <button
        type="button"
        className="obsidian-properties-toggle"
        data-testid="obsidian-properties-toggle"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
      >
        {open ? (
          <ChevronDownLineIcon className="size-3.5 shrink-0" />
        ) : (
          <ChevronRightLineIcon className="size-3.5 shrink-0" />
        )}
        <span>{t("viewer.obsidian.properties")}</span>
      </button>
      {open && (
        <dl className="obsidian-properties-grid" data-testid="obsidian-properties-list">
          {properties.entries.map((entry) => (
            <div key={entry.key} className="obsidian-properties-row">
              <dt className="obsidian-properties-key" title={entry.key}>
                {entry.key}
              </dt>
              <dd className="obsidian-properties-value">
                <PropertyValue value={entry.value} language={language} />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
