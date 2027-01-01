/** A page that shows only its cookie notice isn't saved as an article (#5152). */
import { expect, test } from "vitest";
import { snapshotOf } from "../../src/core/documents/web/snapshot";
import { pageHtml, type SiteLanguage, siteAnswer } from "../helpers/linkedBriefing";

const ADDRESS = "https://www.kestrelbay.example/paper";
const refusal = (html: string, address = ADDRESS): string | null => {
  try {
    snapshotOf(html, address, address);
    return null;
  } catch (error) {
    return (error as { reason?: string }).reason ?? String(error);
  }
};
const BANNER = {
  en: "We and our 1,240 partners store cookies on your device. Accept all, or manage your choices. You can change your preferences at any time in the settings.",
  "zh-CN":
    "我们和1,240家合作伙伴会在您的设备上存储 Cookie。您可以接受全部，也可以管理您的选择。您可以随时在设置中更改偏好。",
};
const bannered = (language: SiteLanguage, title: string, paragraphs: string[]) =>
  `<!DOCTYPE html><html lang="${language}"><head><title>${title}</title></head><body><div><p>${BANNER[language]}</p><h1>${title}</h1>${paragraphs.map((each) => `<p>${each}</p>`).join("")}</div></body></html>`;

// protects=a page that shows nothing but its cookie notice is refused with that reason, never kept as the article the sentence cites; fails_when=the notice is saved as a Document, or is said to be a page with too little text
test.each(["en", "zh-CN"] as const)("a cookie wall is refused as one (%s)", (language) => {
  const wall = siteAnswer(language, "/paper", new Uint8Array());
  if (wall === "never") throw new Error("No page.");
  expect(refusal(String(wall.body))).toBe("cookie-notice");
});

// protects=a page about cookies, and a short news item under a cookie banner, are still added; fails_when=naming cookies is enough to refuse a page
test.each([
  [
    "en",
    "Cookie policy",
    [
      "We use cookies to remember your choices and to count visits to our pages.",
      "You can refuse them in your browser. Our partners set cookies only with your consent.",
      "We keep each cookie for up to 12 months, after which your browser removes it.",
    ],
  ],
  [
    "zh-CN",
    "Cookie 政策",
    [
      "我们使用 Cookie 记住您的选择，并统计我们网站的访问量。",
      "您可以在浏览器中拒绝。我们的合作伙伴只有在您同意后才会设置 Cookie。",
      "我们保存每个 Cookie 最长12个月，之后您的浏览器会将其删除。",
    ],
  ],
  [
    "en",
    "Ferry returns on Monday",
    [
      "The Harwich ferry sails again on Monday after four days of repairs to its engine, the harbour office said on Friday evening.",
      "The first boat leaves at 6.10 and the timetable is the one printed in March, with a late boat on Saturdays.",
      "Some 3,100 passengers had used the replacement bus instead, which stops running on Sunday night.",
    ],
  ],
  [
    "zh-CN",
    "渡轮周一恢复",
    [
      "哈里奇渡轮经过四天维修，将于周一恢复航行。",
      "首班船六点十分开出，时刻表与三月相同。",
      "港务处表示，停航期间有3,100名乘客改乘巴士，巴士加开了十二班。",
    ],
  ],
] as const)("%s: “%s” is added", (language, title, paragraphs) => {
  expect(refusal(bannered(language, title, [...paragraphs]))).toBeNull();
});

test.each([
  [
    "en",
    "Regulator fines three sites over cookies",
    "The data regulator fined three news sites on Tuesday for storing cookies before readers had agreed. The largest fine, of 90,000 pounds, went to a site that hid its refuse button. The sites have two months to appeal, and the regulator says it will look at 40 more this year, starting with sites that children read and those that sell tickets for buses and trains.",
  ],
  [
    "zh-CN",
    "监管机构因 Cookie 处罚三家网站",
    "数据监管机构周二对三家新闻网站处以罚款，原因是它们在读者同意之前就存储了 Cookie。最高一笔罚款为9万元，涉事网站隐藏了拒绝按钮。三家网站可在两个月内提出申诉，监管机构表示今年还将检查另外40家网站，首先是面向儿童的网站以及销售车票的网站，检查结果将在明年春季公布。",
  ],
] as const)("%s: news about cookies is added", (language, title, text) => {
  expect(refusal(pageHtml({ title, paragraphs: [text] }, language))).toBeNull();
});

test("advice on a browser's cookies is not a notice", () => {
  const advice = [
    "Cookies are off by default in some browsers, so check your settings first.",
    "Open the menu, choose your privacy settings, and turn cookies on for the site you need.",
    "Close every window and open your browser again, or the cookies stay blocked on your device.",
    "Some browsers keep your cookies apart for each profile, so change each profile you use on your device.",
    "To remove old cookies, choose the time range you want and clear your browsing data.",
  ];
  const html = `<html lang="en"><head><title>Turn on cookies</title></head><body><article><h1>Turn on cookies</h1>${advice.map((each) => `<p>${each}</p>`).join("")}</article></body></html>`;
  expect(refusal(html)).toBeNull();
});
