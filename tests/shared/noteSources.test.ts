import { describe, expect, test } from "vitest";
import { readNote } from "../../src/shared/noteSources";

const read = (text: string) => {
  const { asked, unread } = readNote(text);
  return { asked: asked.map(({ from, to }) => text.slice(from, to)), unread };
};

describe("what a check reads of a footnote", () => {
  // protects=a footnote that is a source from end to end is passed over (#4978); fails_when=a reference is asked or named as not read
  test.each([
    "Smith, 2021, p. 4",
    "Smith, J. (2021). The economics of ferries. Harbour Press.",
    "Smith, J. (2021). The economics of ferries. J. Transport 12(3), 45–60.",
    "Smith, J. The economics of ferries. Harbour Press, 2021, p. 4.",
    "Smith,J. The economics of ferries. Harbour Press, 2021, p. 4.",
    "Smith J., Jones K. et al. Ferries. J. Transp. 2021;12(3):45–60. doi:10.1000/ferries.",
    "Smith (2021), p. 4; Jones et al. (2022), pp. 6–8.",
    "Smith (2021) and Jones (2022).",
    "Smith (2021) at p. 4.",
    "Ibid.",
    "Ibid., p. 12.",
    "同上。",
    "同上，第4页。",
    "https://harbour.example/report",
    "See https://harbour.example/2026/annual-7.",
    "https://harbour.example/report. Accessed 3 May 2021.",
    "Harbour office, 2019, pp. 12–14.",
    "Report NE-2291 (2026), p. 4.",
    "港务处：《统计》[M]，2026。",
    "港务处，《年度统计》，https://harbour.example。",
    "资料来源：港务处（2021）。",
    "张三. 渡轮经济学[M]. 北京: 港务出版社, 2021.",
  ])("a source alone: %s", (text) => {
    expect(read(text)).toEqual({ asked: [], unread: null });
  });

  // protects=whatever a footnote says beside its source is asked, or named where it holds no figure or date (#4978); fails_when=a claim is passed over because its footnote names a source too
  test.each<[string, string[], string | null]>([
    [
      "Jones et al. show the levy was never paid.",
      ["Jones et al. show the levy was never paid."],
      null,
    ],
    [
      "Smith (2021) found that trips fell sharply.",
      ["Smith (2021) found that trips fell sharply."],
      null,
    ],
    [
      "Smith (2021), however, doubts the count.",
      ["Smith (2021), however, doubts the count."],
      null,
    ],
    ["Smith (2021) and Jones disagree.", ["Smith (2021) and Jones disagree."], null],
    ["资料来源：港务处（2021）。客流在2019年下降。", ["客流在2019年下降。"], null],
    ["资料来源：港务处（2021）。客流下降。", [], "客流下降。"],
    ["Source: harbour.pdf. The levy was never paid.", [], "The levy was never paid."],
    ["Ibid. The pier opened on 3 May 2019.", ["The pier opened on 3 May 2019."], null],
    ["同上。码头于2019年开放。", ["码头于2019年开放。"], null],
    ["同上，码头已关闭。", ["同上，码头已关闭。"], null],
    ["See https://harbour.example/report. Fares doubled.", [], "Fares doubled."],
    [
      "https://harbour.example/report Fares doubled.",
      ["https://harbour.example/report Fares doubled."],
      null,
    ],
    ["Harbour office, p. 4. Fares doubled.", [], "Fares doubled."],
    ["The council approved the works. See annex.pdf.", ["The council approved the works."], null],
    ["工程已获批准。见附件.pdf。", ["工程已获批准。"], null],
    ["The levy was never paid, see annex.pdf.", ["The levy was never paid, see annex.pdf."], null],
    ["Fares fell sharply, see annex.pdf.", ["Fares fell sharply, see annex.pdf."], null],
    [
      "Fares rose 7% in May, Harbour office, p. 4.",
      ["Fares rose 7% in May, Harbour office, p. 4."],
      null,
    ],
    ["工程费用为210万元，见附件.pdf。", ["工程费用为210万元，见附件.pdf。"], null],
    [
      "Works cost £2.1 million. See annex.pdf. The council agreed.",
      ["Works cost £2.1 million."],
      "The council agreed.",
    ],
    ["The count leaves out school trips.", ["The count leaves out school trips."], null],
  ])("a claim beside a source: %s", (text, asked, unread) => {
    expect(read(text)).toEqual({ asked, unread });
  });

  // protects=a footnote in capitals is read at once (#4978); fails_when=a long sentence in capitals beside a source hangs the check
  test("a sentence in capitals beside a source", () => {
    const claim = `${"THE COUNCIL APPROVED THE WORKS ON THE FERRY ".repeat(5)}in May.`;
    expect(read(`${claim} See annex.pdf.`)).toEqual({ asked: [claim], unread: null });
  }, 5_000);
});
