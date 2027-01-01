import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, test } from "vitest";
import { extractText } from "../../src/core/documents/extract";
import { unifyIdeographs } from "../../src/core/exports/pdfUnicode";
import { chromiumLikePdf } from "../helpers/chromiumPdf";

const textOf = async (pdf: Uint8Array) => (await extractText("pdf", pdf)).units[0]?.text;

/** Raw PDF.js text layer without `pageTextContent`'s reader-side radical repair. */
const rawTextOf = async (pdf: Uint8Array): Promise<string> => {
  const task = getDocument({ data: pdf.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    return content.items.map((item) => ("str" in item ? item.str : "")).join("");
  } finally {
    await task.destroy();
  }
};

describe("Chinese text in a printed PDF", () => {
  test("a glyph mapped to a Kangxi radical copies as its ideograph, in single mappings and in ranges", async () => {
    // 大 and 月 drawn with radicals' code points (⼤ U+2F24, ⽉ U+2F49), as Chromium writes them;
    // 潮 and the comma as they are; a range from ⼈ (U+2F08) over two codes.
    const pdf = chromiumLikePdf(
      "4 beginbfchar\n<41> <2F24>\n<42> <6F6E>\n<43> <2F49>\n<44> <FF0C>\nendbfchar\n1 beginbfrange\n<45> <46> <2F08>\nendbfrange\n",
      "ABCDEF",
    );
    expect(await textOf(pdf)).toBe("⼤潮⽉，⼈⼉");

    const fixed = unifyIdeographs(pdf);

    expect(await textOf(fixed)).toBe("大潮月，人儿");
  });

  test("a glyph mapped to a radical from the supplement copies as its ideograph, as Noto CJK draws 页", async () => {
    // 第 1 页 with ⻚ (U+2EDA), 见 with ⻅ (U+2EC5), and 𠘨 (beyond the BMP) with ⺇ (U+2E87).
    const pdf = chromiumLikePdf(
      "4 beginbfchar\n<41> <7B2C>\n<42> <2EDA>\n<43> <2EC5>\n<44> <2E87>\nendbfchar\n",
      "ABCD",
    );
    expect(await textOf(pdf)).toBe("第⻚⻅⺇");

    expect(await textOf(unifyIdeographs(pdf))).toBe("第页见𠘨");
  });

  test("口 copies as 口 from macOS's Songti, which draws it for the radical of 又", async () => {
    const cmap = "3 beginbfchar\n<41> <6E2F>\n<42> <2F1C>\n<43> <53C8>\nendbfchar\n";
    const songti = chromiumLikePdf(cmap, "ABC", "AAAAAA+STSongti-SC-Regular");
    expect(await textOf(unifyIdeographs(songti))).toBe("港口又");
    const other = chromiumLikePdf(cmap, "ABC", "AAAAAA+PingFangSC-Regular");
    expect(await textOf(unifyIdeographs(other))).toBe("港又又");
  });

  test("口 is read as 口 from a PDF printed with Songti, and a radical in another font as it is", async () => {
    const cmap = "3 beginbfchar\n<41> <6E2F>\n<42> <2F1C>\n<43> <53C8>\nendbfchar\n";
    expect(await textOf(chromiumLikePdf(cmap, "ABC", "AAAAAA+STSongti-SC-Regular"))).toBe("港口又");
    expect(await textOf(chromiumLikePdf(cmap, "ABC", "AAAAAA+PingFangSC-Regular"))).toBe("港⼜又");
    const heiti = "2 beginbfchar\n<41> <2F32>\n<42> <4E1C>\nendbfchar\n";
    expect(await textOf(chromiumLikePdf(heiti, "AB", "BAAAAA+STHeitiSC-Light"))).toBe("广东");
  });

  test("户 copies as 户 from Noto CJK SC, including Type3 CFF fonts whose name lives on FontDescriptor", async () => {
    const cmap = "2 beginbfchar\n<41> <7528>\n<42> <2F3E>\nendbfchar\n";
    const sc = chromiumLikePdf(cmap, "AB", "AAAAAA+NotoSerifCJKsc-Regular");
    expect(await rawTextOf(sc)).toBe("用⼾");
    expect(await rawTextOf(unifyIdeographs(sc))).toBe("用户");
    const scSans = chromiumLikePdf(cmap, "AB", "AAAAAA+NotoSansCJKsc-Regular");
    expect(await rawTextOf(scSans)).toBe("用⼾");
    expect(await rawTextOf(unifyIdeographs(scSans))).toBe("用户");
    const tc = chromiumLikePdf(cmap, "AB", "AAAAAA+NotoSerifCJKtc-Regular");
    expect(await rawTextOf(unifyIdeographs(tc))).toBe("用戶");

    // Skia emits CFF OpenType fonts (such as Noto Serif CJK SC on Linux) as Type3 without
    // /BaseFont, putting /ToUnicode before /FontDescriptor and /FontName on the descriptor.
    const type3Pdf = (fontName: string, family: string): Uint8Array => {
      const base = Buffer.from(chromiumLikePdf(cmap, "AB", "Placeholder")).toString("latin1");
      const mapObj = base.slice(base.indexOf("6 0 obj"), base.indexOf("xref"));
      const contentObj = base.slice(base.indexOf("4 0 obj"), base.indexOf("5 0 obj"));
      const header = "%PDF-1.4\n";
      const objs = [
        "1 0 obj\n<</Type /Catalog /Pages 2 0 R>>\nendobj\n",
        "2 0 obj\n<</Type /Pages /Kids [3 0 R] /Count 1>>\nendobj\n",
        "3 0 obj\n<</Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>>\nendobj\n",
        contentObj,
        "5 0 obj\n<</Type /Font /Subtype /Type3 /FontMatrix [0.001 0 0 -0.001 0 0] /FirstChar 0 /LastChar 255 /FontBBox [0 0 1000 1000] /ToUnicode 6 0 R /FontDescriptor 7 0 R /Widths [1000] /Encoding <</Type /Encoding /Differences [65 /g41 /g42]>> /CharProcs <</g41 8 0 R /g42 8 0 R>>>>\nendobj\n",
        mapObj,
        `7 0 obj\n<</Type /FontDescriptor /FontFamily (${family}) /FontName /${fontName} /Flags 4>>\nendobj\n`,
        "8 0 obj\n<</Length 10>> stream\n1000 0 d0\nendstream\nendobj\n",
      ];
      let offset = header.length;
      const offsets: number[] = [];
      for (const obj of objs) {
        offsets.push(offset);
        offset += Buffer.byteLength(obj, "latin1");
      }
      const xref = [
        "xref",
        `0 ${objs.length + 1}`,
        "0000000000 65535 f\r",
        ...offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n\r`),
        "trailer",
        `<</Size ${objs.length + 1}\n/Root 1 0 R>>`,
        "startxref",
        String(offset),
        "%%EOF",
      ].join("\n");
      return new Uint8Array(Buffer.from(header + objs.join("") + xref, "latin1"));
    };

    const type3Sc = type3Pdf("AAAAAA+NotoSerifCJKsc-Regular", "Noto Serif CJK SC");
    expect(await rawTextOf(type3Sc)).toBe("用⼾");
    expect(await rawTextOf(unifyIdeographs(type3Sc))).toBe("用户");
    const type3Tc = type3Pdf("AAAAAA+NotoSerifCJKtc-Regular", "Noto Serif CJK TC");
    expect(await rawTextOf(unifyIdeographs(type3Tc))).toBe("用戶");
  });

  test("a PDF with no radicals, or one not laid out as expected, comes back as it was", async () => {
    const plain = chromiumLikePdf("1 beginbfchar\n<41> <6F6E>\nendbfchar\n", "A");
    expect(unifyIdeographs(plain)).toBe(plain);
    const notAPdf = new TextEncoder().encode("%PDF-1.4\nnot really");
    expect(unifyIdeographs(notAPdf)).toBe(notAPdf);
  });
});
