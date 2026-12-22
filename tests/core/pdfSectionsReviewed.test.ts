import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { extractText } from "../../src/core/documents/extract";
import { indexPdfSections, pdfSectionAt } from "../../src/shared/pdfSections";

interface JudgedLine {
  page: number;
  offset: number;
  line: string;
  /** What a reviewer said of the name the finder gave; "page alone" is no name, which is never wrong. */
  judged: "right" | "wrong" | "page alone";
  named?: string;
  /** The heading the page prints above a line named wrongly, where it has one. */
  printed?: string;
}

/**
 * The 81 PDFs a reviewer ran the finder over, none in `pdfSectionsCorpus.json`, and 210 lines
 * drawn from 14 of them and judged against the page (#1381). A builder who has seen these files
 * can fit the rules to them: the last check needs PDFs its builder has not seen, drawn by someone else.
 */
const reviewed: { files: string[]; judged: Record<string, JudgedLine[]> } = JSON.parse(
  readFileSync(resolve(__dirname, "../fixtures/pdfSectionsReviewed.json"), "utf8"),
);

const root = resolve(__dirname, "../..");

const POLICY = `财产综合保险条款
第一条 总则
本保险合同由保险条款、投保单、保险单和批单组成，凡涉及本保险合同的约定均应采用书面形式。
第二条 保险标的
存放于保险单载明地址内的房屋、机器设备和存货，可作为本保险合同的保险标的。
第三条 保险责任
在保险期间内，由于火灾、爆炸、雷击造成保险标的直接损失的，保险人按照本保险合同的约定负责赔偿。
第四条 除外责任
因地震、海啸及其次生灾害造成的损失、费用和责任，保险人不负责赔偿。
第五条 保险金额
保险标的的保险金额由投保人参照账面余额自行确定，并在保险单中载明。
第六条 适用法律
本保险合同的订立、履行和争议的解决，均以中华人民共和国法律为依据。
第七条 争议处理
因履行本保险合同发生的争议，由当事人协商解决，协商不成的，提交仲裁委员会仲裁。
第八条 其他事项
本保险合同未尽事宜，由双方另行书面商定，并作为本合同的附件。`;

const AGREEMENT = `CONSULTING AGREEMENT
1. Services. The Consultant shall provide the services set out in Schedule A.
2. Term. This Agreement starts on 1 May 2026 and runs for two years.
3. The Consultant shall not be an employee of the Company for any purpose, and shall pay its own taxes.
4. Fees. The Company shall pay the Consultant 4,000 pounds each month within thirty days of invoice.
5. All work product made under this Agreement belongs to the Company from the moment it is made.
6. Confidentiality. Neither party may disclose the other's information to anyone else.
7. Either party may end this Agreement at any time on thirty days' written notice to the other.
8. Governing Law. The laws of England apply to this Agreement.
9. Notices. Notices must be in writing and sent to the addresses above.`;

function nameAt(text: string, quote: string): string | null {
  const offset = text.indexOf(quote);
  expect(offset, quote).toBeGreaterThan(-1);
  return pdfSectionAt(indexPdfSections([{ page: 1, text }]), 1, offset);
}

async function namesIn(file: string): Promise<{ line: JudgedLine; name: string | null }[]> {
  const { units } = await extractText("pdf", new Uint8Array(readFileSync(resolve(root, file))));
  const index = indexPdfSections(units);
  return (reviewed.judged[file] ?? []).map((line) => {
    const text = units.find((unit) => unit.page === line.page)?.text ?? "";
    expect(text.slice(line.offset).trimStart().startsWith(line.line), line.line).toBe(true);
    return { line, name: pdfSectionAt(index, line.page, line.offset) };
  });
}

describe("PDF clause names on files the finder's builder had not seen (#1381)", () => {
  test("the fixture names 81 PDFs in the repository and 210 judged lines", () => {
    expect(reviewed.files).toHaveLength(81);
    expect(reviewed.files.filter((file) => !existsSync(resolve(root, file)))).toEqual([]);
    expect(Object.values(reviewed.judged).flat()).toHaveLength(210);
  });

  for (const file of Object.keys(reviewed.judged)) {
    const wrong = reviewed.judged[file]?.filter((line) => line.judged === "wrong") ?? [];

    test(`keeps the names judged right in ${file}`, async () => {
      for (const { line, name } of await namesIn(file)) {
        if (line.judged === "right") expect(name, line.line).toBe(line.named);
      }
    }, 30_000);

    if (wrong.length > 0) {
      test.fails(`gives none of the ${wrong.length} names judged wrong in ${file}`, async () => {
        const still = (await namesIn(file)).filter(
          ({ line, name }) => line.judged === "wrong" && name === line.named,
        );
        expect(still).toEqual([]);
      }, 30_000);
    }
  }

  test("names the policy's cover and the agreement's titled clauses", () => {
    expect(nameAt(POLICY, "由于火灾、爆炸")).toBe("第三条 保险责任");
    expect(nameAt(AGREEMENT, "Neither party may disclose")).toBe("6. Confidentiality");
  });

  test.fails("never names a policy's exclusion as the clause on what it covers", () => {
    expect(nameAt(POLICY, "因地震、海啸")).not.toBe("第三条 保险责任");
  });

  test.fails("never names a policy's governing law as its insured amount", () => {
    expect(nameAt(POLICY, "均以中华人民共和国法律为依据")).not.toBe("第五条 保险金额");
  });

  for (const [quote, before] of [
    ["shall not be an employee", "2. Term"],
    ["All work product", "4. Fees"],
    ["Either party may end", "6. Confidentiality"],
  ] as const) {
    test.fails(`never names an untitled clause ("${quote}") as the titled one before it`, () => {
      expect(nameAt(AGREEMENT, quote)).not.toBe(before);
    });
  }
});
