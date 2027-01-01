import { expect, type Locator } from "@playwright/test";

export interface DocFinding {
  page: string;
  lang: "en" | "zh-CN";
  docSays: string;
  appDoes: string;
  privacy?: boolean;
}

/**
 * Collects every mismatch found while walking a doc page from start to end on one data folder,
 * so one run reports every red finding instead of stopping at the first mismatch.
 */
export class DocAudit {
  readonly findings: DocFinding[] = [];

  record(finding: DocFinding): void {
    this.findings.push(finding);
  }

  check(
    page: string,
    lang: "en" | "zh-CN",
    docSays: string,
    ok: boolean,
    appDoes: string,
    privacy = false,
  ): void {
    if (!ok) this.findings.push({ page, lang, docSays, appDoes, privacy });
  }

  async checkText(
    page: string,
    lang: "en" | "zh-CN",
    docSays: string,
    locator: Locator,
    expected: string | RegExp,
    privacy = false,
  ): Promise<boolean> {
    const count = await locator.count();
    if (count === 0) {
      this.record({ page, lang, docSays, appDoes: "Element not present in DOM.", privacy });
      return false;
    }
    const visible = await locator
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) {
      this.record({ page, lang, docSays, appDoes: "Element exists but is not visible.", privacy });
      return false;
    }
    const actual = (
      (await locator
        .first()
        .innerText()
        .catch(() => "")) || ""
    ).trim();
    const ok = typeof expected === "string" ? actual.includes(expected) : expected.test(actual);
    if (!ok) {
      this.record({
        page,
        lang,
        docSays,
        appDoes: `Visible text was: ${JSON.stringify(actual.slice(0, 260))}`,
        privacy,
      });
    }
    return ok;
  }

  async checkVisible(
    page: string,
    lang: "en" | "zh-CN",
    docSays: string,
    locator: Locator,
    fallbackNote: string,
    privacy = false,
  ): Promise<boolean> {
    const visible = await locator
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) {
      this.record({ page, lang, docSays, appDoes: fallbackNote, privacy });
    }
    return visible;
  }

  formatReport(): string {
    if (this.findings.length === 0) return "ALL GREEN (0 mismatches).";
    return this.findings
      .map(
        (each, at) =>
          `${at + 1}. ${each.privacy ? "[PRIVACY] " : ""}[${each.page}] (${each.lang})\n   Doc says: ${each.docSays}\n   App does: ${each.appDoes}`,
      )
      .join("\n");
  }

  assertClean(): void {
    const report = this.formatReport();
    if (this.findings.length > 0) {
      console.error(`\n=== DOC AUDIT RED FINDINGS (${this.findings.length}) ===\n${report}\n`);
    }
    expect(this.findings, report).toEqual([]);
  }
}

export const modKey = (): "Meta" | "Control" =>
  process.platform === "darwin" ? "Meta" : "Control";
