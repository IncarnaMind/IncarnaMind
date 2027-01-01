import { describe, expect, test } from "vitest";
import { extractText } from "../../src/core/documents/extract";
import { unifyIdeographs } from "../../src/core/exports/pdfUnicode";
import { chromiumLikePdf } from "../helpers/chromiumPdf";

const textOf = async (pdf: Uint8Array) => (await extractText("pdf", pdf)).units[0]?.text;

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

  test("户 copies as 户 from Noto CJK SC, which draws it for radical ⼾ instead of 戶", async () => {
    const cmap = "2 beginbfchar\n<41> <7528>\n<42> <2F3E>\nendbfchar\n";
    const sc = chromiumLikePdf(cmap, "AB", "AAAAAA+NotoSerifCJKsc-Regular");
    expect(await textOf(unifyIdeographs(sc))).toBe("用户");
    const scSans = chromiumLikePdf(cmap, "AB", "AAAAAA+NotoSansCJKsc-Regular");
    expect(await textOf(unifyIdeographs(scSans))).toBe("用户");
    const tc = chromiumLikePdf(cmap, "AB", "AAAAAA+NotoSerifCJKtc-Regular");
    expect(await textOf(unifyIdeographs(tc))).toBe("用戶");
  });

  test("a PDF with no radicals, or one not laid out as expected, comes back as it was", async () => {
    const plain = chromiumLikePdf("1 beginbfchar\n<41> <6F6E>\nendbfchar\n", "A");
    expect(unifyIdeographs(plain)).toBe(plain);
    const notAPdf = new TextEncoder().encode("%PDF-1.4\nnot really");
    expect(unifyIdeographs(notAPdf)).toBe(notAPdf);
  });
});
