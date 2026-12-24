/** A briefing whose sources are web pages, the made-up site they are on, and the files a browser saves them as. */
import { note, noteMark, paragraph, run, wordFile } from "./word";

export type SiteLanguage = "en" | "zh-CN";

export interface SitePage {
  title: string;
  published?: string;
  paragraphs: readonly string[];
  table?: readonly (readonly string[])[];
}

/** The words around an article: what a page's menu, its cookie notice, its related articles and its readers say. */
export const CHROME = {
  en: {
    menu: ["Home", "News", "Statistics", "Sign in"],
    cookies: "We use cookies to measure 100% of visits. Accept all or manage your choices.",
    related: [
      "Related articles",
      "Ferry use rose by 31% in Harwich",
      "Night buses carried 9,400 people in May",
    ],
    comments: [
      "Comments (2)",
      "Reader Sam: I heard the fare will go up to £9.90 next year.",
      "Reader Jo: nonsense, 77% of us walk.",
    ],
    footer: "Kestrel Bay Council. All rights reserved.",
  },
  "zh-CN": {
    menu: ["首页", "新闻", "统计数据", "登录"],
    cookies: "我们使用 Cookie 统计 100% 的访问。全部接受或管理您的选择。",
    related: ["相关文章", "哈里奇的渡轮乘客增加了31%", "五月夜间巴士运送了9,400人"],
    comments: [
      "评论（2）",
      "读者小王：听说明年票价要涨到9.90元。",
      "读者小周：胡说，我们有77%的人步行。",
    ],
    footer: "星港市人民政府 版权所有",
  },
} as const;

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

export function pageHtml(page: SitePage, language: SiteLanguage, plain = false): string {
  const chrome = CHROME[language];
  const article = [
    `<h1>${escaped(page.title)}</h1>`,
    ...page.paragraphs.map((text) => `<p>${escaped(text)}</p>`),
    ...(page.table
      ? [
          `<table>${page.table.map((row) => `<tr>${row.map((cell) => `<td>${escaped(cell)}</td>`).join("")}</tr>`).join("")}</table>`,
        ]
      : []),
  ].join("\n");
  const site = language === "en" ? "Kestrel Bay Council" : "星港市政府网";
  return `<!DOCTYPE html>
<html lang="${language}"><head><meta charset="utf-8"><title>${escaped(page.title)} - ${site}</title>
<meta property="og:site_name" content="${site}">
${page.published ? `<meta property="article:published_time" content="${page.published}">` : ""}
<style>body{font-family:serif}</style><script>window.a=1</script></head><body>
${
  plain
    ? `<main><article>${article}</article></main>`
    : `<div id="cookie-banner" class="cookie-consent" role="dialog"><p>${chrome.cookies}</p><button>OK</button></div>
<nav class="site-nav"><ul>${chrome.menu.map((each) => `<li><a href="/">${each}</a></li>`).join("")}</ul></nav>
<main><article>${article}</article>
<aside class="related"><h2>${chrome.related[0]}</h2><ul>${chrome.related
        .slice(1)
        .map((each) => `<li><a href="/x">${each}</a></li>`)
        .join("")}</ul></aside>
<section id="comments" class="comments"><h2>${chrome.comments[0]}</h2>${chrome.comments
        .slice(1)
        .map((each) => `<div class="comment"><p>${each}</p></div>`)
        .join("")}</section></main>
<footer><p>${chrome.footer}</p></footer>`
}
</body></html>`;
}

const PAD = {
  en: [
    "The council publishes this page for residents, visitors and the press, and keeps it up to date while the timetable changes. Questions about it go to the transport desk at the town hall, which answers on weekdays between nine and four.",
    "The figures come from the counters at the gates of both piers. Staff read them each evening and enter them in a register that the transport desk checks every month against the ticket machines.",
  ],
  "zh-CN": [
    "市政府为市民、游客和媒体发布本页，并在时刻表变动期间持续更新。如有疑问，请联系市政厅交通处，工作日上午九点至下午四点接受咨询，工作人员会尽快回复。",
    "数据来自两个码头闸口的计数器。工作人员每晚读取并登记，交通处每月与售票机的记录核对一次，核对结果保存三年，供公众查阅。",
  ],
} as const;

export const SITE_HOST = "www.kestrelbay.example";

type Cite = "footnote" | "words" | "list";
interface Line {
  /** The sentence of the briefing, `words` those its link is on. */
  text: string;
  words?: string;
  path: string;
  how: Cite;
}

export const LINES: Record<SiteLanguage, readonly Line[]> = {
  en: [
    {
      text: "Ferry use in Harwich fell by 14% after the fare rose.",
      path: "/ferry-use",
      how: "footnote",
    },
    {
      text: "The single fare is £4.20 since April.",
      words: "single fare",
      path: "/fares",
      how: "words",
    },
    {
      text: "The harbour office answered 1,240 letters in 2025.",
      path: "/letters",
      how: "footnote",
    },
    {
      text: "Repairs to the north pier cost £3.1 million.",
      words: "north pier",
      path: "/pier-old",
      how: "words",
    },
    {
      text: "The night service carries 86 passengers on an average evening.",
      path: "/night",
      how: "footnote",
    },
    { text: "Members paid £25 a year in 2025.", words: "Members", path: "/members", how: "words" },
    {
      text: "The council held 12 public meetings on the timetable.",
      path: "/meetings",
      how: "footnote",
    },
    {
      text: "Live departures show an average delay of 6 minutes.",
      words: "Live departures",
      path: "/live",
      how: "words",
    },
    {
      text: "The annual report counts 48 trained volunteers.",
      path: "/report.pdf",
      how: "footnote",
    },
    {
      text: "The sister port in Xinggang moved 5,200 tonnes of fish in 2025.",
      words: "sister port",
      path: "/xinggang",
      how: "words",
    },
    {
      text: "The regional paper reports that 640 people signed the petition.",
      path: "/paper",
      how: "footnote",
    },
    {
      text: "The harbour archive lists 212 shipwrecks.",
      words: "harbour archive",
      path: "/archive",
      how: "words",
    },
    { text: "Ferry staff grew to 57 people.", path: "/staff", how: "list" },
    { text: "The weather station closed the pier on 9 days.", path: "/weather", how: "list" },
    { text: "Cyclists make up 18% of passengers.", path: "/cyclists", how: "list" },
  ],
  "zh-CN": [
    { text: "票价上涨后，哈里奇的渡轮乘客减少了14%。", path: "/ferry-use", how: "footnote" },
    { text: "四月起单程票价为4.20元。", words: "单程票价", path: "/fares", how: "words" },
    { text: "港务处2025年回复了1,240封来信。", path: "/letters", how: "footnote" },
    { text: "北码头的维修费用为310万元。", words: "北码头", path: "/pier-old", how: "words" },
    { text: "夜间航班平均每晚运送86名乘客。", path: "/night", how: "footnote" },
    { text: "2025年会员年费为25元。", words: "会员", path: "/members", how: "words" },
    { text: "市政府就时刻表召开了12次公开会议。", path: "/meetings", how: "footnote" },
    { text: "实时班次显示平均晚点6分钟。", words: "实时班次", path: "/live", how: "words" },
    { text: "年度报告统计有48名受训志愿者。", path: "/report.pdf", how: "footnote" },
    { text: "姊妹港2025年的渔获量为5,200吨。", words: "姊妹港", path: "/xinggang", how: "words" },
    { text: "据地区报纸报道，640人在请愿书上签名。", path: "/paper", how: "footnote" },
    { text: "港口档案馆记录了212处沉船。", words: "港口档案馆", path: "/archive", how: "words" },
    { text: "渡轮员工增加到57人。", path: "/staff", how: "list" },
    { text: "气象站在9天里关闭了码头。", path: "/weather", how: "list" },
    { text: "骑自行车的乘客占18%。", path: "/cyclists", how: "list" },
  ],
};

const TITLES: Record<SiteLanguage, Record<string, string>> = {
  en: {
    "/ferry-use": "Ferry use after the new fare",
    "/fares": "Fares from April",
    "/letters": "Letters to the harbour office",
    "/pier": "Repairs to the north pier",
    "/night": "The night service",
    "/members": "Members",
    "/meetings": "Public meetings",
    "/xinggang": "Xinggang port in figures",
    "/paper": "Petition reaches the town hall",
    "/archive": "The harbour archive",
    "/staff": "Ferry staff",
    "/weather": "Weather closures",
    "/cyclists": "Who takes the ferry",
  },
  "zh-CN": {
    "/ferry-use": "新票价之后的渡轮客流",
    "/fares": "四月起的票价",
    "/letters": "致港务处的来信",
    "/pier": "北码头维修",
    "/night": "夜间航班",
    "/members": "会员",
    "/meetings": "公开会议",
    "/xinggang": "Xinggang port in figures",
    "/paper": "请愿书送达市政厅",
    "/archive": "港口档案馆",
    "/staff": "渡轮员工",
    "/weather": "天气停航",
    "/cyclists": "谁在乘坐渡轮",
  },
};

export interface Answer {
  status: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}

/** What the made-up site answers at each path. */
export function siteAnswer(
  language: SiteLanguage,
  path: string,
  pdf: Uint8Array,
): Answer | "never" {
  const said = LINES[language].find((line) => line.path === path)?.text ?? "";
  const page = (
    paragraphs: readonly string[],
    title = TITLES[language][path] ?? path,
    published = "2025-03-04T09:00:00Z",
  ): Answer => ({
    status: 200,
    body: pageHtml({ title, published, paragraphs }, language),
  });
  switch (path) {
    case "/ferry-use":
      return page([PAD[language][0], said, PAD[language][1]]);
    case "/fares":
      // Changed since the briefing was written.
      return page([
        PAD[language][0],
        language === "en" ? "The single fare is £4.60 since October." : "十月起单程票价为4.60元。",
        PAD[language][1],
      ]);
    case "/letters":
      return page([
        PAD[language][0],
        language === "en"
          ? "The harbour office answered 1,420 letters in 2025."
          : "港务处2025年回复了1,420封来信。",
        PAD[language][1],
      ]);
    case "/pier-old":
      return { status: 301, headers: { Location: "/pier" } };
    case "/pier":
      return page([PAD[language][0], LINES[language][3]?.text ?? "", PAD[language][1]]);
    case "/members":
      return {
        status: 200,
        body: `<!DOCTYPE html><html><head><title>${TITLES[language]["/members"]}</title></head><body><form><input name="user"><input type="password" name="pass"><button>Sign in</button></form></body></html>`,
      };
    case "/meetings":
      return { status: 404, body: "<h1>Not found</h1>" };
    case "/live":
      return {
        status: 200,
        body: `<!DOCTYPE html><html><head><title>Live</title><script src="/app.js"></script></head><body><div id="root"></div></body></html>`,
      };
    case "/report.pdf":
      return { status: 200, headers: { "Content-Type": "application/pdf" }, body: pdf };
    case "/xinggang":
      return language === "en"
        ? {
            status: 200,
            body: pageHtml(
              {
                title: "星港渔港统计",
                paragraphs: [PAD["zh-CN"][0], "2025年星港渔获量为5,200吨。", PAD["zh-CN"][1]],
              },
              "zh-CN",
            ),
          }
        : {
            status: 200,
            body: pageHtml(
              {
                title: "Xinggang port in figures",
                paragraphs: [PAD.en[0], "The port moved 5,200 tonnes of fish in 2025.", PAD.en[1]],
              },
              "en",
            ),
          };
    case "/paper":
      return {
        status: 200,
        body: `<!DOCTYPE html><html><head><title>Coast Daily</title></head><body><div role="dialog" class="cookie-wall"><h1>${language === "en" ? "Your privacy" : "您的隐私"}</h1><p>${language === "en" ? "We and our 1,240 partners store cookies on your device. Accept to read Coast Daily, or subscribe for an edition without tracking. You can change your mind at any time in the settings of your account, where every partner is listed with its purposes." : "我们和1,240家合作伙伴会在您的设备上存储 Cookie。接受后即可阅读，或订阅无跟踪版本。您可以随时在账户设置中更改选择，其中列出了每个合作伙伴及其用途。未经同意，您无法继续阅读本站的内容，也无法查看过往的文章。订阅者可以随时取消，退订后仍可阅读至当月月底。"}</p><button>Accept</button></div></body></html>`,
      };
    case "/archive":
      return page(
        Array.from({ length: 1500 }, (_, at) =>
          at === 1200
            ? said
            : `${language === "en" ? `Entry ${at + 1}. ` : `条目${at + 1}。`}${PAD[language][at % 2]}`,
        ),
      );
    case "/weather":
      return "never";
    default:
      return said
        ? page([PAD[language][0], said, PAD[language][1]])
        : { status: 404, body: "Not found" };
  }
}

const HYPERLINK = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";

/** The briefing in Word, its links at `site`: six in footnotes, six on words, three in its list of sources. */
export function briefing(language: SiteLanguage, site: string): Buffer {
  const lines = LINES[language];
  const rels: string[] = [];
  const notes: string[] = [];
  const link = (path: string, words: string) => {
    const id = `rIdLink${rels.length + 1}`;
    rels.push(
      `<Relationship Id="${id}" Type="${HYPERLINK}" Target="${site}${path}" TargetMode="External"/>`,
    );
    return `<w:hyperlink r:id="${id}">${run(words, { u: true })}</w:hyperlink>`;
  };
  const body = lines.map(({ text, words, path, how }) => {
    if (how === "footnote") {
      notes.push(note("footnote", notes.length + 1, [`${site}${path}`]));
      return paragraph(`${run(text)}${noteMark("footnote", notes.length)}`);
    }
    if (how === "words" && words) {
      const [before = "", after = ""] = text.split(words);
      return paragraph(`${before ? run(before) : ""}${link(path, words)}${run(after)}`);
    }
    return paragraph(text);
  });
  const sources = lines.filter(({ how }) => how === "list");
  return wordFile({
    body: [
      paragraph(language === "en" ? "Briefing: the Kestrel Bay ferry" : "简报：星港渡轮", {
        style: "Title",
      }),
      ...body,
      paragraph(language === "en" ? "Sources" : "资料来源", { style: "Heading1" }),
      ...sources.map(({ path }) =>
        paragraph(`${run(`${TITLES[language][path]}. `)}${link(path, `${site}${path}`)}`),
      ),
    ].join(""),
    footnotes: notes.join(""),
    rels: rels.join(""),
  });
}
